package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"rumsdlc/internal/fsutil"
	"rumsdlc/internal/jsonvalue"
	"rumsdlc/internal/store"
	"strings"
)

// Steps are prepared before moving anything. The journal is private to the
// device, outside every repository. Renames never fall back to copy/delete.
type layoutStep struct {
	From, To      string
	Before, After any
}
type layoutJournal struct {
	Root, Stage, Project string
	Old, Next            Object
	Steps                []layoutStep
	Started              int
	LockToken            string
}

func present(path string) bool {
	_, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return false
	}
	must(err)
	return true
}
func (j *layoutJournal) edit(path string, before, after any) {
	if !equal(before, after) {
		j.Steps = append(j.Steps, layoutStep{To: path, Before: before, After: after})
	}
}
func (s layoutStep) apply(reverse bool) {
	if s.From == "" {
		before, after := s.Before, s.After
		if reverse {
			before, after = after, before
		}
		current := resourceBytes(s.To)
		if reverse && equal(current, after) {
			return
		}
		require(equal(current, before), "File changed during layout operation: "+s.To)
		writeResource(s.To, after)
		return
	}
	from, to := s.From, s.To
	if reverse {
		from, to = to, from
		if !present(from) && present(to) {
			return
		}
	}
	require(present(from) && !present(to), "Layout path conflict: "+to)
	must(os.MkdirAll(filepath.Dir(to), 0700))
	must(os.Rename(from, to))
}
func (j *layoutJournal) rollback(file string) {
	for j.Started > 0 {
		j.Steps[j.Started-1].apply(true)
		j.Started--
		must(fsutil.WriteJSON(file, j))
	}
	if present(j.Stage) {
		must(os.Remove(j.Stage))
	}
	must(os.Remove(file))
}

// Hash transported entries, including the index, refs, dirty and ignored files.
// Symlinks are carried as links, never followed.
func entryDigest(root string) string {
	h := sha256.New()
	must(filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "%q %v ", rel, info.Mode())
		switch {
		case info.IsDir():
		case info.Mode()&os.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			fmt.Fprintf(h, "%q", target)
		case info.Mode().IsRegular():
			f, err := os.Open(path)
			if err != nil {
				return err
			}
			fmt.Fprintf(h, "%d:", info.Size())
			_, err = io.Copy(h, f)
			closeErr := f.Close()
			if err != nil {
				return err
			}
			return closeErr
		default:
			return fmt.Errorf("unsupported special file: %s", path)
		}
		return nil
	}))
	return hex.EncodeToString(h.Sum(nil))
}

func (o *operation) checkMovable(repo string) {
	if present(filepath.Join(repo, ".git")) {
		git := agentPath(repo, ".git")
		require(fsutil.IsDir(git), "Linked or external Git directory: "+repo)
		for _, name := range []string{"worktrees", "modules", "objects/info/alternates", "index.lock", "HEAD.lock", "MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"} {
			require(!present(filepath.Join(git, name)), "Cannot move repository with "+name+": "+repo)
		}
		result := codeGit(o.ctx, repo, "config", "--local", "--get", "core.worktree")
		require(result.Code == 1, "External Git worktree configuration: "+repo)
		for _, row := range strings.Split(codeGitChecked(o.ctx, repo, "ls-files", "--stage", "-z").Stdout, "\x00") {
			require(!strings.HasPrefix(row, "160000 "), "Submodule requires separate relocation")
		}
		must(filepath.WalkDir(git, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if entry.Type()&os.ModeSymlink != 0 || strings.HasSuffix(entry.Name(), ".lock") {
				return fmt.Errorf("unsafe or busy Git directory: %s", path)
			}
			return nil
		}))
	}
}
func (j *layoutJournal) adapterBindings(home string, record Object) {
	// Preserve historical Topic indices even when the repository key changes.
	dir := agentPath(home, "agent-state/git")
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return
	}
	must(err)
	targets := map[string]string{}
	for id, v := range j.Old {
		if id == "meta" || v == j.Next[id] {
			continue
		}
		key := func(paths Object) string {
			return fingerprintBytes(filepath.Join(repositoryPath(j.Root, paths, id), ".git"))
		}
		targets[key(j.Old)] = key(j.Next)
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() || len(name) != 64 {
			continue
		}
		for _, file := range []string{"focus.json", "topics.json"} {
			path := agentPath(dir, name+"/"+file)
			if !present(path) {
				continue
			}
			target := path
			if key, ok := targets[name]; ok {
				target = agentPath(dir, key+"/"+file)
			} else if file == "topics.json" {
				continue
			}
			raw := resourceBytes(path)
			next := raw
			if file == "focus.json" {
				value, e := fsutil.ReadJSON(path)
				must(e)
				if value["project_id"] != j.Project || value["store"] != record["path"] {
					continue
				}
				value["store"] = repositoryPath(j.Root, j.Next, "meta")
				next = hex.EncodeToString(jsonBytes(value))
			}
			if target != path {
				existing := resourceBytes(target)
				require(existing == nil || equal(existing, next), "Adapter binding already exists: "+target)
				j.edit(target, existing, next)
				j.edit(path, raw, nil)
			} else if j.Old["meta"] != j.Next["meta"] {
				j.edit(path, raw, next)
			}
		}
	}
}
func (o *operation) layoutPlan(record, p Object) (*layoutJournal, Object) {
	root := str(record["workspace"])
	cfg := loadConfig(str(record["path"]), true)
	old := localPaths(record, cfg)
	next := selectLayout(old, p)
	id := str(record["id"])
	j := &layoutJournal{Root: root, Project: id, Old: old, Next: next, Stage: filepath.Join(filepath.Dir(root), ".rum-layout-"+fingerprintBytes(root)[:16])}
	require(!present(j.Stage), "Existing layout staging directory; recover before retrying")
	if record["repository_paths"] == nil && len(array(record["code_paths"], "code paths")) > 0 {
		require(array(record["code_paths"], "code paths")[0] == repositoryPath(root, old, "code"), "External code binding needs explicit relocation")
	}
	require(!truth(record["conflict"]) && !present(agentPath(root, ".rum-agent-update.json")), "Resolve existing conflict or interrupted resource generation first")
	if record["remote"] != nil {
		checkMetaBinding(str(record["path"]), getObject(record, "remote"))
	}
	ctxPath := agentPath(root, ".rum-context.json")
	ctx, err := fsutil.ReadJSON(ctxPath)
	must(err)
	require(ctx["meta"] == record["path"] && ctx["workspace"] == root && ctx["project_id"] == id && ctx["device_home"] == o.device.Home, "Project context and registry differ")
	inventoryPath := agentPath(root, ".rum-agent-files.json")
	inv, err := fsutil.ReadJSON(inventoryPath)
	must(err)
	raw, err := os.ReadFile(ctxPath)
	must(err)
	require(jsonvalue.HashBytes(raw) == inv[".rum-context.json"], "Customized workspace context; reconcile before migrating")
	ctx["meta"] = repositoryPath(root, next, "meta")
	ctx["repository_paths"] = next
	newCtx := jsonBytes(ctx)
	inv[".rum-context.json"] = jsonvalue.HashBytes(newCtx)
	children := map[string]bool{}
	for key := range old {
		src, dst := agentPath(root, str(old[key])), agentPath(root, str(next[key]))
		require(fsutil.IsDir(src), "Missing repository folder: "+src)
		children[src] = true
		if src != dst && key == "meta" {
			require(!present(filepath.Join(dst, ".workflow.lock")), "Destination Store is locked")
		}
		if dst != root && dst != src && present(dst) {
			found := false
			for other := range old {
				if repositoryPath(root, old, other) == dst && old[other] != next[other] {
					found = true
				}
			}
			require(found, "Destination already exists: "+dst)
		}
	}
	moves := []layoutStep{}
	hashes := Object{}
	edits := []layoutStep{}
	gitFacts := Object{}
	for _, key := range keys(old) {
		src, dst := repositoryPath(root, old, key), repositoryPath(root, next, key)
		if src != dst {
			o.checkMovable(src)
			if key == "meta" && present(filepath.Join(src, ".git")) {
				o.engine(nil, nil).assertTracked(src)
			}
		}
		if present(filepath.Join(src, ".git")) {
			require(fsutil.IsDir(agentPath(src, ".git")), "External Git directory: "+src)
			names := isolatedPaths(next, key)
			checkTracked(o.ctx, src, names)
			path := excludePath(src)
			raw, err := os.ReadFile(path)
			if !os.IsNotExist(err) {
				must(err)
			}
			nextText := excludeContent(string(raw), names)
			if nextText != string(raw) {
				edits = append(edits, layoutStep{To: filepath.Join(dst, ".git", "info", "exclude"), Before: resourceBytes(path), After: hex.EncodeToString([]byte(nextText))})
			}
			gitFacts[key] = resourceBytes(agentPath(src, ".git/HEAD"))
		}
		if src == dst {
			continue
		}
		var collect func(string)
		collect = func(folder string) {
			entries, err := os.ReadDir(folder)
			must(err)
			for _, entry := range entries {
				name := entry.Name()
				from := filepath.Join(folder, name)
				if children[from] || (folder == root && oneOf(name, agentNames)) || (folder == src && key == "meta" && name == ".workflow.lock") {
					continue
				}
				if folder == root && key == "meta" && !oneOf(name, rootFiles+" "+rootDirs+" .git") {
					continue
				}
				if folder == root && key == "meta" && name == "README.md" {
					continue
				}
				split := false
				for child := range children {
					if fsutil.Contains(from, child) {
						split = true
						break
					}
				}
				if split {
					collect(from)
					continue
				}
				rel, err := filepath.Rel(src, from)
				must(err)
				to := filepath.Join(dst, rel)
				if dst == root {
					require(!oneOf(name, agentNames) && !(key == "meta" && name == "README.md"), "Reserved workspace resource: "+name)
				}
				for other := range next {
					target := repositoryPath(root, next, other)
					if key != other && fsutil.Contains(to, target) {
						require(false, "Nested destination conflicts with repository contents: "+to)
					}
				}
				if entry.IsDir() && name != ".git" {
					must(filepath.WalkDir(from, func(path string, item fs.DirEntry, err error) error {
						if err != nil {
							return err
						}
						if item.Name() == ".git" {
							return fmt.Errorf("undeclared nested repository: %s", path)
						}
						return nil
					}))
				}
				moves = append(moves, layoutStep{From: from, To: to})
				hashes[from] = entryDigest(from)
			}
		}
		collect(src)
	}
	sources := map[string]bool{}
	targets := map[string]bool{}
	for i, m := range moves {
		sources[m.From] = true
		require(!targets[m.To], "Duplicate destination: "+m.To)
		targets[m.To] = true
		j.Steps = append(j.Steps, layoutStep{From: m.From, To: filepath.Join(j.Stage, fmt.Sprint(i))})
	}
	for i, m := range moves {
		require(!present(m.To) || sources[m.To], "Layout path conflict: "+m.To)
		j.Steps = append(j.Steps, layoutStep{From: filepath.Join(j.Stage, fmt.Sprint(i)), To: m.To})
	}
	j.Steps = append(j.Steps, edits...)
	j.adapterBindings(o.device.Home, record)
	j.edit(ctxPath, hex.EncodeToString(raw), hex.EncodeToString(newCtx))
	j.edit(inventoryPath, resourceBytes(inventoryPath), hex.EncodeToString(jsonBytes(inv)))
	token := fingerprint(Object{"plan": j, "entries": hashes, "config": cfg, "git": gitFacts, "state": entryDigest(filepath.Join(str(record["path"]), "state.json"))})
	return j, Object{"project_id": id, "from": old, "to": next, "dry_run": true, "revision": token, "moves": moves, "updates": len(j.Steps) - 2*len(moves), "hashes": hashes}
}

func layoutOperation(home, id string) string {
	return agentPath(home, "operations/layout-"+fingerprintBytes(id)+".json")
}

// Only the lock created by the interrupted migration may be recovered. The
// Store rechecks the recorded process and ownership token before releasing it.
func (j *layoutJournal) recoverWriter() {
	s, err := store.New(repositoryPath(j.Root, j.Old, "meta"))
	must(err)
	status, err := s.LockStatus()
	must(err)
	if truth(status["locked"]) {
		require(j.LockToken != "", "Unknown Store writer; inspect lock-status first")
		_, err = s.RecoverLock(j.LockToken, true)
		must(err)
	}
}

func (o *operation) migrateWorkspace(p Object) Object {
	id := text(p["project_id"], "Project ID")
	record := object(getObject(o.db, "projects")[id], "Registered project")
	root := text(record["workspace"], "Workspace")
	o.available(root, id)
	path := layoutOperation(o.device.Home, id)
	adapter := agentPath(o.device.Home, "agent-state/git")
	must(os.MkdirAll(adapter, 0700))
	lock, err := fsutil.Acquire(agentPath(adapter, "adapter.lock"), true, false)
	must(err)
	defer lock.Close()
	if truth(p["recover"]) {
		raw, err := os.ReadFile(path)
		must(err)
		var j layoutJournal
		must(json.Unmarshal(raw, &j))
		require(j.Root == root && j.Project == id && j.Started >= 0 && j.Started <= len(j.Steps), "Layout recovery identity mismatch")
		checkPaths(j.Old)
		checkPaths(j.Next)
		require(j.Stage == filepath.Join(filepath.Dir(root), ".rum-layout-"+fingerprintBytes(root)[:16]), "Invalid staging location")
		for _, step := range j.Steps {
			for _, name := range []string{step.From, step.To} {
				if name == "" {
					continue
				}
				require(fsutil.Contains(root, name) || fsutil.Contains(j.Stage, name) || fsutil.Contains(adapter, name), "Unexpected path in migration journal")
			}
		}
		j.recoverWriter()
		if equal(record["repository_paths"], j.Next) && record["path"] == repositoryPath(root, j.Next, "meta") && j.Started == len(j.Steps) {
			o.local(id)
			if present(j.Stage) {
				must(os.Remove(j.Stage))
			}
			must(os.Remove(path))
			return Object{"status": "completed", "path": record["path"]}
		}
		require(record["path"] == repositoryPath(root, j.Old, "meta"), "Registry changed during migration")
		j.rollback(path)
		o.local(id)
		return Object{"status": "restored", "path": record["path"]}
	}
	require(!present(path), "Interrupted layout change; run workspace-migrate --recover")
	o.local(id)
	previous := str(record["path"])
	result := withStoreLock(previous, func() Object {
		j, plan := o.layoutPlan(record, p)
		hashes := getObject(plan, "hashes")
		delete(plan, "hashes")
		if truth(p["dry_run"]) {
			return plan
		}
		require(plan["revision"] == p["expect_revision"], "Stale/missing layout preview; rerun workspace-migrate --dry-run")
		moves := plan["moves"].([]layoutStep)
		writer, err := store.New(previous)
		must(err)
		status, err := writer.LockStatus()
		must(err)
		j.LockToken = text(getObject(status, "owner")["token"], "Migration lock")
		must(fsutil.WriteJSON(path, j))
		committed := false
		defer func() {
			if !committed {
				o.db = copyObject(o.before)
				j.rollback(path)
			}
		}()
		must(os.Mkdir(j.Stage, 0700))
		for i, step := range j.Steps {
			if i == 2*len(moves) {
				for _, m := range moves {
					require(entryDigest(m.To) == hashes[m.From], "Transport verification failed: "+m.To)
				}
			}
			j.Started = i + 1
			must(fsutil.WriteJSON(path, j))
			step.apply(false)
		}
		ensureFolders(root, j.Next)
		setLayout(record, root, j.Next)
		o.local(id)
		o.engine(nil, nil).validateLocal(str(record["path"]), id)
		if record["remote"] != nil {
			checkMetaBinding(str(record["path"]), getObject(record, "remote"))
		}
		for _, key := range keys(j.Next) {
			repo := repositoryPath(root, j.Next, key)
			if !present(filepath.Join(repo, ".git")) {
				continue
			}
			actual := strings.TrimSpace(codeGitChecked(o.ctx, repo, "rev-parse", "--show-toplevel").Stdout)
			require(filepath.Clean(actual) == repo, "Git root mismatch after move: "+repo)
			for _, name := range isolatedPaths(j.Next, key) {
				require(codeGit(o.ctx, repo, "check-ignore", "--no-index", "-q", "--", name).Code == 0, "Git ignore rules override isolation for "+name)
			}
		}
		o.checkpoint()
		committed = true
		must(os.Remove(j.Stage))
		must(os.Remove(path))
		plan["dry_run"] = false
		plan["path"] = record["path"]
		return plan
	})
	if !truth(p["dry_run"]) {
		for _, v := range getObject(result, "from") {
			dir := filepath.Join(root, filepath.FromSlash(str(v)))
			keep := dir == root
			for _, p := range getObject(result, "to") {
				if fsutil.Contains(dir, filepath.Join(root, filepath.FromSlash(str(p)))) {
					keep = true
				}
			}
			// Remove only empty, obsolete repository folders.
			if !keep && fsutil.IsDir(dir) {
				_ = os.Remove(dir)
			}
		}
	}
	return result
}
