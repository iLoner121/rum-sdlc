package app

import (
	"fmt"
	"os"
	"path/filepath"
	"rumsdlc/internal/core"
	"rumsdlc/internal/fsutil"
	"rumsdlc/internal/store"
	"time"
)

// Reader never initializes device or project storage. RemoteHub is an optional
// read-only test boundary; production remote reads resolve credentials per call.
type Reader struct {
	Home      string
	RemoteHub Hub
}
type View struct {
	SchemaVersion string `json:"schema_version"`
	ProjectID     string `json:"project_id,omitempty"`
	Revision      any    `json:"revision"`
	Basis         string `json:"basis"`
	ReadAt        string `json:"read_at"`
	Data          any    `json:"data"`
}
type ReadError struct {
	Code    string
	Message string
}

func (e *ReadError) Error() string            { return e.Message }
func NewReadError(code, message string) error { return &ReadError{code, message} }
func NewView(pid string, revision any, basis string, data any) View {
	return View{"gui-view/1", pid, revision, basis, time.Now().UTC().Format(time.RFC3339Nano), data}
}
func NewReader(home string) (*Reader, error) {
	root, e := fsutil.RealPath(home)
	if e != nil {
		return nil, e
	}
	return &Reader{Home: root}, nil
}
func (r *Reader) ReadRegistry() (db Object, err error) {
	defer guard(&err)
	path, e := store.Safe(r.Home, "registry.json")
	if e != nil {
		return nil, NewReadError("path-unavailable", "Device registry path is unavailable")
	}
	db, e = fsutil.ReadJSON(path)
	if os.IsNotExist(e) {
		return Object{"format": "rumsdlc-device/1", "identity": nil, "projects": Object{}, "repositories": Object{}, "accounts": Object{}, "meta_auth": authentication(""), "discovery": nil}, nil
	}
	if e != nil {
		return nil, NewReadError("identity-invalid", "Device registry cannot be read")
	}
	if db["format"] != "rumsdlc-device/1" {
		return nil, NewReadError("unsupported", "Unsupported device registry")
	}
	for _, k := range []string{"projects", "repositories", "accounts"} {
		if !has(db, k) {
			db[k] = Object{}
		}
		if _, ok := db[k].(Object); !ok {
			return nil, NewReadError("identity-invalid", "Invalid device registry collection")
		}
	}
	if !has(db, "meta_auth") {
		login := ""
		if identity, ok := db["identity"].(Object); ok {
			login = str(identity["login"])
		}
		db["meta_auth"] = authentication(login)
	}
	return db, nil
}
func (r *Reader) ReadDevice() (View, error) {
	db, e := r.ReadRegistry()
	if e != nil {
		return View{}, e
	}
	return NewView("", nil, "device", Object{"version": Version, "core_version": core.Version, "account": db["identity"], "service": "foreground", "readonly": true}), nil
}

// Projection endpoints share the same identity checks as SDK snapshots,
// local discovery and remote pairing.
func (r *Reader) snapshot(pid, revision string) (*store.Store, Object, error) {
	project, err := r.registeredProject(pid, revision)
	if err != nil {
		return nil, nil, err
	}
	return project.store, project.state, nil
}

type localSnapshot struct {
	store           *store.Store
	state, manifest Object
}

func (r *Reader) registeredProject(pid, revision string) (*localSnapshot, error) {
	db, err := r.ReadRegistry()
	if err != nil {
		return nil, err
	}
	record, ok := getObject(db, "projects")[pid].(Object)
	if !ok {
		return nil, NewReadError("missing", "Project is not registered")
	}
	project, err := registeredSnapshot(pid, record)
	if err != nil {
		return nil, err
	}
	if revision != "" && fmt.Sprint(project.state["revision"]) != revision {
		return nil, NewReadError("stale", "Project changed; refresh this view")
	}
	return project, nil
}

func registeredSnapshot(pid string, record Object) (*localSnapshot, error) {
	path := str(record["path"])
	if !filepath.IsAbs(path) {
		return nil, NewReadError("path-unavailable", "Missing registered project path")
	}
	s, err := store.New(path)
	if err != nil {
		return nil, NewReadError("path-unavailable", "Project path is unavailable")
	}
	state, err := s.Read(false)
	if err != nil {
		return nil, NewReadError("path-unavailable", "Project snapshot is unavailable or invalid")
	}
	if getObject(state, "project")["id"] != pid {
		return nil, NewReadError("identity-invalid", "Registered and actual Project identities differ")
	}
	manifestPath, err := store.Safe(s.Root, Manifest)
	if err != nil {
		return nil, NewReadError("path-unavailable", "Project manifest is unavailable")
	}
	manifest, err := fsutil.ReadJSON(manifestPath)
	if os.IsNotExist(err) {
		// Unsynchronized and standalone Stores may not yet have this file.
		manifest = manifestFor(state)
	} else if err != nil || attempt(func() { validateManifest(manifest, state) }) != nil {
		return nil, NewReadError("identity-invalid", "Project manifest does not match this Store")
	}
	return &localSnapshot{store: s, state: state, manifest: manifest}, nil
}

func (r *Reader) ReadProjects() (view View, err error) {
	defer guard(&err)
	db, e := r.ReadRegistry()
	if e != nil {
		return View{}, e
	}
	rows := []any{}
	for _, pid := range keys(getObject(db, "projects")) {
		record, ok := getObject(db, "projects")[pid].(Object)
		if !ok {
			continue
		}
		paths, codeStatus := codeDirectories(record)
		row := Object{
			"id": pid, "project_id": pid, "name": record["name"], "path": record["path"],
			"management_status": record["status"], "sync_enabled": record["sync_enabled"],
			"last_sync": record["last_sync"], "conflict": record["conflict"],
			"code_paths": paths, "code_status": codeStatus,
			"last_checked_at": time.Now().UTC().Format(time.RFC3339Nano),
		}
		project, err := registeredSnapshot(pid, record)
		row["local_available"] = err == nil
		if err == nil {
			row["revision"] = project.state["revision"]
			row["name"] = getObject(project.state, "project")["name"]
		} else {
			row["error"] = readIssue(err)
		}
		rows = append(rows, row)
	}
	return NewView("", nil, "registry", Object{"rows": rows, "total": len(rows), "offset": 0, "limit": len(rows)}), nil
}

func readIssue(err error) Object {
	if re, ok := err.(*ReadError); ok {
		return Object{"code": re.Code, "message": re.Message}
	}
	return Object{"code": "path-unavailable", "message": "Project is unavailable"}
}

// Report presence only. We never enumerate code directories or invoke Git.
func codeDirectories(record Object) ([]string, string) {
	values, _ := record["code_paths"].([]any)
	paths := make([]string, 0, len(values))
	status := "directory-available"
	for _, value := range values {
		path := str(value)
		paths = append(paths, path)
		if !filepath.IsAbs(path) || !fsutil.IsDir(path) {
			status = "path-unavailable"
		}
	}
	if len(values) == 0 {
		status = "unconfigured"
	}
	return paths, status
}

// collect queries an immutable validated snapshot, preserving core ordering.
func collect(state Object, p Object) ([]any, Object, error) {
	rows := []any{}
	var result Object
	for offset := 0; ; offset += 200 {
		q := copyObject(p)
		q["offset"] = offset
		q["limit"] = 200
		v, e := core.Query(state, q)
		if e != nil {
			return nil, nil, e
		}
		result = v
		batch, _ := v["rows"].([]any)
		rows = append(rows, batch...)
		if len(batch) < 200 {
			break
		}
	}
	return rows, result, nil
}
func entityRows(state Object, table string) ([]any, error) {
	rows, _, e := collect(state, Object{"view": "entities", "table": table, "include_closed": true})
	return rows, e
}
