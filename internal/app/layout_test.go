package app

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"rumsdlc/internal/fsutil"
	"strings"
	"testing"
)

func layoutGit(t *testing.T, path string, args ...string) string {
	t.Helper()
	raw, err := exec.Command("git", append([]string{"-C", path}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, raw)
	}
	return string(raw)
}
func migrate(t *testing.T, d *Device, id any, p Object) Object {
	t.Helper()
	p["project_id"] = id
	p["dry_run"] = true
	plan := call(t, d, "workspace-migrate", p)
	delete(p, "dry_run")
	p["expect_revision"] = plan["revision"]
	return call(t, d, "workspace-migrate", p)
}
func TestWorkspaceLayoutsPreserveDirtyRepositories(t *testing.T) {
	a, _, _, base := setupDevices(t)
	record := call(t, a, "workspace-init", Object{"parent": base, "name": "demo", "date": "2026-11-06"})
	id, root := record["id"], str(record["workspace"])
	if root != record["path"] {
		t.Fatal("meta-root must be the default")
	}
	code := filepath.Join(root, "code")
	layoutGit(t, code, "init", "-q", "--initial-branch=main")
	file := filepath.Join(code, "work.txt")
	must(os.WriteFile(file, []byte("initial"), 0600))
	layoutGit(t, code, "add", "work.txt")
	layoutGit(t, code, "commit", "-qm", "initial")
	layoutGit(t, code, "switch", "-qc", "feature")
	must(os.WriteFile(file, []byte("staged"), 0600))
	layoutGit(t, code, "add", "work.txt")
	must(os.WriteFile(file, []byte("dirty"), 0600))
	must(os.WriteFile(filepath.Join(code, "extra"), []byte("local"), 0600))
	must(os.WriteFile(excludePath(code), []byte("/mine\n"), 0600))
	status := layoutGit(t, code, "status", "--porcelain", "--branch")
	head := layoutGit(t, code, "rev-parse", "HEAD")
	state := resourceBytes(filepath.Join(root, "state.json"))
	cfg := resourceBytes(filepath.Join(root, configFile))
	focus := func(path string) string {
		return filepath.Join(a.Home, "agent-state", "git", fingerprintBytes(filepath.Join(path, ".git")), "focus.json")
	}
	must(fsutil.WriteJSON(focus(code), Object{"project_id": id, "store": root, "branch": "feature"}))
	for _, params := range []Object{{"layout": "flat"}, {"layout": "code-root"}, {"layout": "custom", "paths": Object{"code": "apps/api", "meta": "apps/api/data/store"}}, {"layout": "meta-root"}} {
		migrate(t, a, id, params)
		c := call(t, a, "context", Object{"project_id": id})
		meta := str(c["meta"])
		repo := str(getObject(getObject(c, "repositories"), "code")["actual_path"])
		binding, err := fsutil.ReadJSON(focus(repo))
		must(err)
		if binding["store"] != meta || binding["branch"] != "feature" || resourceBytes(filepath.Join(meta, "state.json")) != state || resourceBytes(filepath.Join(meta, configFile)) != cfg {
			t.Fatal(c)
		}
		if call(t, a, "doctor", Object{"project_id": id})["ok"] != true {
			t.Fatal("doctor")
		}
		if layoutGit(t, repo, "status", "--porcelain", "--branch") != status || layoutGit(t, repo, "rev-parse", "HEAD") != head {
			t.Fatal("source tree changed")
		}
		layoutGit(t, repo, "check-ignore", "mine")
		if c["workspace"] != root || !fsutil.IsFile(filepath.Join(root, "AGENTS.md")) {
			t.Fatal("agent moved")
		}
		if len(call(t, a, "project-update", Object{"project_id": id, "dry_run": true})["files"].([]any)) != 0 {
			t.Fatal("stale generated resources")
		}
	}
	layoutGit(t, root, "check-ignore", "code")
}

func TestWorkspaceDeclarationsAndDeviceOverrides(t *testing.T) {
	a, b, _, base := setupDevices(t)
	repos := Object{"meta": Object{"path": ".", "role": "meta", "description": "Project"}, "client": Object{"path": "./src/client", "role": "source", "description": "App"}, "server": Object{"path": "src/api", "role": "source", "description": "API", "extensions": Object{"port": 1}}}
	record := call(t, a, "workspace-init", Object{"parent": base, "name": "demo", "date": "2026-11-06", "repositories": repos})
	id := record["id"]
	root := str(record["workspace"])
	args := Object{"project_id": id}
	call(t, a, "bind-code", Object{"project_id": id, "repo_id": "server", "repository": "https://github.com/example/server"})
	must(os.WriteFile(filepath.Join(root, "README.md"), []byte("local"), 0600))
	must(os.WriteFile(filepath.Join(root, "src", "api", "private"), []byte("source"), 0600))
	call(t, a, "enable", Object{"project_id": id, "repository_name": "RumSDLC_Demo"})
	tracked := layoutGit(t, root, "ls-files")
	for _, name := range []string{"AGENTS.md", "README.md", ".rum-context", "src/", ".agents/", "rum.py"} {
		if strings.Contains(tracked, name) {
			t.Fatal(tracked)
		}
	}
	imported := call(t, b, "workspace-import", Object{"parent": filepath.Join(base, "other"), "repository": "alice/RumSDLC_Demo", "paths": Object{"meta": "nested/data", "client": ".", "server": "backend"}})
	doc(t, root, "sync.md", "only metadata")
	call(t, a, "sync", args)
	call(t, b, "sync", args)
	c := call(t, b, "context", args)
	server := getObject(getObject(c, "repositories"), "server")
	if server["actual_path"] != filepath.Join(str(imported["workspace"]), "backend") || server["default_path"] != "src/api" || server["url"] != "https://github.com/example/server" || !fsutil.IsFile(filepath.Join(str(c["meta"]), "documents", "sync.md")) {
		t.Fatal(c)
	}
	if !equal(loadConfig(root, true), loadConfig(str(c["meta"]), true)) {
		t.Fatal("local mapping leaked into shared configuration")
	}
	for _, bad := range []string{"../x", "/tmp", "x/.git/data", "documents/source", "./src/client", ".agents/core", "a/../b", "C:/private"} {
		cfg := loadConfig(root, true)
		getObject(getObject(cfg, "repositories"), "server")["path"] = bad
		if _, err := ValidateConfig(cfg); err == nil {
			t.Fatal("unsafe layout accepted", bad)
		}
	}
}
func TestLayoutConflictStalePreviewAndRecovery(t *testing.T) {
	a, _, _, base := setupDevices(t)
	record := call(t, a, "workspace-init", Object{"parent": base, "name": "w", "date": "2026-11-06", "layout": "flat"})
	id, root := record["id"], str(record["workspace"])
	p := Object{"project_id": id, "layout": "meta-root", "dry_run": true}
	plan := call(t, a, "workspace-migrate", p)
	doc(t, str(record["path"]), "change.md", "after preview")
	p["dry_run"] = false
	p["expect_revision"] = plan["revision"]
	if _, err := a.Call(context.Background(), "workspace-migrate", p); err == nil {
		t.Fatal("stale token accepted")
	}
	conflict := filepath.Join(root, "state.json")
	must(os.WriteFile(conflict, []byte("existing"), 0600))
	p["dry_run"] = true
	if _, err := a.Call(context.Background(), "workspace-migrate", p); err == nil {
		t.Fatal("collision accepted")
	}
	must(os.Remove(conflict))
	// Simulate loss of the process after a journaled rename, before publication.
	o := operation{device: a, ctx: context.Background()}
	j, _ := o.layoutPlan(record, p)
	journal := filepath.Join(a.Home, "operations", "layout-"+fingerprintBytes(str(id))+".json")
	j.Started = 1
	must(fsutil.WriteJSON(journal, j))
	j.Steps[0].apply(false)
	if call(t, a, "workspace-migrate", Object{"project_id": id, "recover": true})["status"] != "restored" {
		t.Fatal("recovery")
	}
	if call(t, a, "doctor", Object{"project_id": id})["ok"] != true {
		t.Fatal("restoration failed")
	}
	must(os.MkdirAll(filepath.Join(root, "meta", ".git", "worktrees"), 0700))
	if _, err := a.Call(context.Background(), "workspace-migrate", p); err == nil {
		t.Fatal("special Git layout accepted")
	}
}

func TestLegacyFlatAndFailedMigrationRollback(t *testing.T) {
	a, _, _, base := setupDevices(t)
	record := call(t, a, "workspace-init", Object{"parent": base, "name": "legacy", "date": "2026-11-06", "layout": "flat"})
	root := str(record["workspace"])
	meta := str(record["path"])
	saveConfig(meta, defaultConfig("legacy", nil))
	id := str(record["id"])
	db, err := a.ReadDB()
	must(err)
	delete(getObject(getObject(db, "projects"), id), "repository_paths")
	must(fsutil.WriteJSON(filepath.Join(a.Home, "registry.json"), db))
	cfg := resourceBytes(filepath.Join(meta, configFile))
	// A higher-priority ignore exception must not leave a partial relocation.
	must(os.WriteFile(filepath.Join(root, ".gitignore"), []byte("!code\n"), 0600))
	p := Object{"project_id": id, "layout": "meta-root", "dry_run": true}
	token := call(t, a, "workspace-migrate", p)["revision"]
	p["dry_run"] = false
	p["expect_revision"] = token
	if _, err = a.Call(context.Background(), "workspace-migrate", p); err == nil {
		t.Fatal("ignore override accepted")
	}
	if !fsutil.IsDir(filepath.Join(meta, ".git")) || present(filepath.Join(root, ".git")) || resourceBytes(filepath.Join(meta, configFile)) != cfg {
		t.Fatal("failed migration changed original data")
	}
	must(os.Remove(filepath.Join(root, ".gitignore")))
	migrate(t, a, id, Object{"layout": "meta-root"})
	if resourceBytes(filepath.Join(root, configFile)) != cfg {
		t.Fatal("legacy config rewritten")
	}
	if call(t, a, "doctor", Object{"project_id": id})["ok"] != true {
		t.Fatal("legacy migration")
	}
}

func TestCodeRootAdoptionAndScan(t *testing.T) {
	a, b, _, base := setupDevices(t)
	repo := filepath.Join(base, "original")
	must(os.Mkdir(repo, 0700))
	layoutGit(t, repo, "init", "-q")
	must(os.WriteFile(filepath.Join(repo, "dirty"), []byte("local"), 0600))
	record := call(t, a, "workspace-adopt", Object{"path": repo, "layout": "code-root", "date": "2026-11-06"})
	if record["path"] != filepath.Join(repo, "meta") || strings.TrimSpace(layoutGit(t, repo, "ls-files", "--others", "--exclude-standard")) != "dirty" {
		t.Fatal(record)
	}
	got := call(t, b, "scan", Object{"roots": []any{repo}})
	if len(array(got["registered"], "registered")) != 1 || len(array(got["errors"], "errors")) != 0 {
		t.Fatal(got)
	}
}
