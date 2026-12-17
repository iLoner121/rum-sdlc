package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"rumsdlc/internal/core"
	"rumsdlc/internal/fsutil"
	"strings"
	"testing"
	"time"
)

func TestSnapshotWithoutSyncAndManagedMarkdown(t *testing.T) {
	r, s := readerFixture(t, 1)
	root := filepath.Dir(s.Root)
	if err := os.MkdirAll(filepath.Join(s.Root, "documents"), 0700); err != nil {
		t.Fatal(err)
	}
	const document = "documents/local.md"
	if err := os.WriteFile(filepath.Join(s.Root, document), []byte("未同步"), 0600); err != nil {
		t.Fatal(err)
	}
	before := tree(t, root)
	v, err := r.ReadSnapshot("P-reader", "2")
	if err != nil {
		t.Fatal(err)
	}
	data := v.Data.(Object)
	if getObject(data, "manifest")["project_id"] != "P-reader" || getObject(data, "config")["name"] != "中文工程" || !json.Valid([]byte(str(data["state"]))) {
		t.Fatal("Incomplete local snapshot")
	}
	if _, err := r.ReadSnapshot("P-reader", "1"); err == nil {
		t.Fatal("stale revision accepted")
	}
	doc, err := r.ReadMarkdown("P-reader", document, "2")
	if err != nil || doc.Data.(Object)["content"] != "未同步" {
		t.Fatal(doc, err)
	}
	for _, path := range []string{"documents/../private.md", "documents/.git/index.md", "/documents/private.md", "documents/%2e%2e/private.md", "documents/a\\secret.md", "state.json", "documents/a.txt"} {
		if _, err := r.ReadMarkdown("P-reader", path, ""); err == nil {
			t.Fatal(path)
		}
	}
	if after := tree(t, root); !reflect.DeepEqual(before, after) {
		for path, previous := range before {
			if current := after[path]; current != previous {
				t.Errorf("read changed %s: %q -> %q", path, previous, current)
			}
		}
		for path := range after {
			if _, ok := before[path]; !ok {
				t.Errorf("read created %s", path)
			}
		}
	}
}

func TestInvalidLocalManifestDisablesBrowsingAndPairing(t *testing.T) {
	r, s := readerFixture(t, 1)
	state, err := s.Read(false)
	if err != nil {
		t.Fatal(err)
	}
	remoteRegistry(t, r.Home, Object{"P-reader": Object{"path": s.Root, "remote": Object{"id": 3}}}, authentication(""))
	h := remoteFixture()
	h.repos = []Object{remoteRepo(3, "fixture")}
	h.manifests[str(h.repos[0]["full_name"])] = manifestFor(state)
	r.RemoteHub = h
	for _, invalid := range []Object{{"broken": true}, remoteManifest("P-reader")} {
		if err := fsutil.WriteJSON(filepath.Join(s.Root, Manifest), invalid); err != nil {
			t.Fatal(err)
		}
		before := tree(t, filepath.Dir(s.Root))
		if _, err := r.ReadSnapshot("P-reader", ""); err == nil {
			t.Fatal("invalid local manifest silently replaced")
		}
		projects, err := r.ReadProjects()
		if err != nil {
			t.Fatal(err)
		}
		row := projects.Data.(Object)["rows"].([]any)[0].(Object)
		if row["local_available"] != false || getObject(row, "error")["code"] != "identity-invalid" {
			t.Fatal(row)
		}
		remote := remoteData(t, r)["rows"].([]any)[0].(Object)
		if remote["manifest_status"] != "valid" || getObject(remote, "local")["status"] != "identity-conflict" {
			t.Fatal(remote)
		}
		if !reflect.DeepEqual(before, tree(t, filepath.Dir(s.Root))) {
			t.Fatal("read changed local files")
		}
	}
}

type slowRepositoryHub struct{ *readRemoteHub }

func (h slowRepositoryHub) Manifest(ctx context.Context, name, branch string) (Object, error) {
	if strings.HasSuffix(name, "_identity") {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return h.readRemoteHub.Manifest(ctx, name, branch)
}

func (h slowRepositoryHub) ProjectConfig(ctx context.Context, name, branch string) (Object, error) {
	if strings.HasSuffix(name, "_config") {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return h.readRemoteHub.ProjectConfig(ctx, name, branch)
}

func TestSlowRepositoryDoesNotDiscardOtherProjects(t *testing.T) {
	h := remoteFixture()
	for i, suffix := range []string{"identity", "config", "healthy"} {
		repo := remoteRepo(i+1, suffix)
		h.repos = append(h.repos, repo)
		h.manifests[str(repo["full_name"])] = remoteManifest("P-" + suffix)
	}
	r := &Reader{Home: filepath.Join(t.TempDir(), "absent"), RemoteHub: slowRepositoryHub{h}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	view, err := r.ReadRemoteProjects(ctx)
	if err != nil {
		t.Fatal(err)
	}
	data := view.Data.(Object)
	rows := data["rows"].([]any)
	if data["verified_total"] != 1 || len(rows) != 3 || rows[2].(Object)["manifest_status"] != "valid" {
		t.Fatal(data)
	}
	for _, item := range rows[:2] {
		row := item.(Object)
		if row["manifest_status"] != "unavailable" || getObject(row, "error")["code"] != "network" {
			t.Fatal(row)
		}
	}
}

func TestRemoteSnapshotAndDocumentsArePinnedAndReadOnly(t *testing.T) {
	ctx := context.Background()
	r, s := readerFixture(t, 0)
	state, err := s.Read(false)
	if err != nil {
		t.Fatal(err)
	}
	local, _, err := core.Dispatch(state, core.Request("milestone.create", Object{"name": "本地新增"}, "2026-11-18", "fixture", nil, nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := fsutil.WriteJSON(filepath.Join(s.Root, "state.json"), local); err != nil {
		t.Fatal(err)
	}
	remoteRegistry(t, r.Home, Object{"P-reader": Object{"path": s.Root, "remote": Object{"id": 3}}}, authentication(""))
	before := tree(t, filepath.Dir(s.Root))
	repo := remoteRepo(3, "fixture")
	source := RemoteSource{AccountID: "7", Repository: str(repo["full_name"]), RepositoryID: "3", ProjectID: "P-reader", Genesis: genesis(state)}
	const doc = "documents/notes.md"
	commit, treeID := strings.Repeat("1", 40), strings.Repeat("2", 40)
	root := "/repos/" + source.Repository
	g := NewGitHub()
	g.readToken = "fixture-secret"
	r.RemoteHub = g
	raw, _ := json.Marshal(state)
	blobs := map[string]string{}
	nodes := []any{}
	for i, file := range []string{Manifest, configFile, "state.json", doc} {
		sha := strings.Repeat(string("abcd"[i]), 40)
		nodes = append(nodes, Object{"path": file, "mode": "100644", "type": "blob", "sha": sha})
		blobs[root+"/git/blobs/"+sha] = file
	}
	reads := map[string]int{}
	truncated := false
	g.Client.Transport = testTransport(func(req *http.Request) (*http.Response, error) {
		if req.Method != "GET" || req.URL.Host != "api.github.com" || req.Header.Get("Authorization") != "Bearer fixture-secret" {
			t.Fatal("unexpected GitHub request")
		}
		switch req.URL.Path {
		case "/user":
			return reply(req, Object{"id": 7, "login": "alice"}), nil
		case root:
			return reply(req, repo), nil
		case root + "/commits":
			if req.URL.Query().Get("sha") != "main" {
				t.Fatal(req.URL)
			}
			return reply(req, []any{Object{"sha": commit, "commit": Object{"tree": Object{"sha": treeID}}}}), nil
		case root + "/git/trees/" + treeID:
			return reply(req, Object{"sha": treeID, "tree": nodes, "truncated": truncated}), nil
		}
		file := blobs[req.URL.Path]
		if req.Header.Get("Accept") != "application/vnd.github.raw+json" || file == "" {
			t.Fatal("unexpected GitHub path or encoding", req.URL.Path)
		}
		reads[file]++
		switch file {
		case Manifest:
			return reply(req, manifestFor(state)), nil
		case configFile:
			return reply(req, remoteConfig()), nil
		case "state.json":
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(strings.Repeat(" ", 2<<20) + string(raw)))}, nil
		default:
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("远端文档"))}, nil
		}
	})
	v, err := r.ReadRemoteSnapshot(ctx, source, "", "")
	if err != nil {
		t.Fatal(err)
	}
	data := v.Data.(Object)
	encoded, _ := json.Marshal(v)
	if reads[doc] != 0 || reads["state.json"] != 1 || getObject(data, "local")["comparison"] != "local-ahead" || data["commitSha"] != commit || strings.Contains(string(encoded), "fixture-secret") {
		t.Fatal("incorrect projection or credential leak")
	}
	v, err = r.ReadRemoteSnapshot(ctx, source, doc, commit)
	if err != nil || v.Data.(Object)["content"] != "远端文档" || reads[doc] != 1 || reads["state.json"] != 1 {
		t.Fatal(v, err)
	}
	reject := func(s RemoteSource, path, sha, code string) {
		t.Helper()
		_, err := r.ReadRemoteSnapshot(ctx, s, path, sha)
		var re *ReadError
		if !errors.As(err, &re) || re.Code != code {
			t.Fatalf("want %s, got %v", code, err)
		}
	}
	wrong := source
	wrong.AccountID = "8"
	reject(wrong, "", "", "account-changed")
	wrong = source
	wrong.RepositoryID = "8"
	reject(wrong, "", "", "identity-invalid")
	wrong = source
	wrong.Genesis = strings.Repeat("0", 64)
	reject(wrong, "", "", "identity-invalid")
	wrong = source
	wrong.Repository = "alice/other"
	reject(wrong, "", "", "invalid")
	reject(source, "../notes.md", commit, "invalid")
	reject(source, doc, strings.Repeat("0", 40), "stale")
	truncated = true
	reject(source, "", "", "identity-invalid")
	if reads[doc] != 1 || reads["state.json"] != 1 || !reflect.DeepEqual(before, tree(t, filepath.Dir(s.Root))) {
		t.Fatal("invalid reads or file changes")
	}
}

func TestRemoteComparisonUsesHistoryPrefix(t *testing.T) {
	state := func(events ...any) Object { return Object{"history": events} }
	for _, tc := range []struct {
		other Object
		want  string
	}{
		{state("a"), "local-ahead"}, {state("a", "b"), "same"}, {state("a", "b", "c"), "remote-ahead"}, {state("a", "x"), "diverged"},
	} {
		if got := compareHistories(state("a", "b"), tc.other); got != tc.want {
			t.Fatal(got)
		}
	}
}

func TestReadTokenProhibitsRedirects(t *testing.T) {
	g := NewGitHub()
	g.readToken = "fixture-secret"
	g.Client.Transport = testTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path != "/user" {
			t.Fatal("followed redirect")
		}
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": []string{"https://api.github.com/other"}}, Body: http.NoBody}, nil
	})
	if _, err := g.User(context.Background()); err == nil {
		t.Fatal("expected refusal")
	}
}
