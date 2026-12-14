package app

import (
	"io"
	"net/url"
	"os"
	"path/filepath"
	"rumsdlc/internal/jsonvalue"
	"rumsdlc/internal/store"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxDocumentBytes = 2 * 1024 * 1024

func documentInfo(s *store.Store, table, id, field string) (Object, error) {
	allowed := map[string]string{"project": "description", "milestones": "description", "worksets": "description", "lines": "description", "topics": "context prd design acceptance description", "tasks": "description"}
	if field == "" {
		field = "description"
	}
	if !oneOf(field, allowed[table]) {
		return nil, NewReadError("invalid", "Unsupported document field")
	}
	d, e := s.Document(store.DocumentOptions{Table: table, ID: id, Field: field, LocateOnly: true})
	if e != nil {
		return nil, NewReadError("path-unavailable", "Document is unavailable")
	}
	delete(d, "metadata")
	d["table"] = table
	d["id"] = id
	d["field"] = field
	return d, nil
}
func (r *Reader) ReadDocument(pid, table, id, field, revision string) (View, error) {
	s, state, e := r.snapshot(pid, revision)
	if e != nil {
		return View{}, e
	}
	d, e := documentInfo(s, table, id, field)
	if e != nil {
		return View{}, e
	}
	path := str(d["path"])
	delete(d, "path")
	resource, _ := filepath.Rel(filepath.Join(s.Root, "documents"), path)
	d["resource"] = filepath.ToSlash(resource)
	return documentView(pid, state["revision"], d, path)
}

// SDK paths have already been resolved relative to a trusted document.
// Enforce the same boundary again for direct HTTP callers, on every OS.
func managedMarkdown(path string) bool {
	return strings.HasPrefix(path, "documents/") && allowed(path) &&
		!strings.ContainsAny(path, "\\:%?#") && strings.IndexFunc(path, unicode.IsControl) < 0 && strings.EqualFold(filepath.Ext(path), ".md")
}

func (r *Reader) ReadMarkdown(pid, resource, revision string) (View, error) {
	if !managedMarkdown(resource) {
		return View{}, NewReadError("invalid", "Invalid document resource")
	}
	s, state, e := r.snapshot(pid, revision)
	if e != nil {
		return View{}, e
	}
	target, e := store.Safe(s.Root, resource)
	if e != nil {
		return View{}, NewReadError("permission", "Invalid document resource")
	}
	return documentView(pid, state["revision"], Object{"resource": resource}, target)
}

// ReadDocumentLink resolves only Markdown under the Store's documents tree.
// href remains relative to the trusted document location; no caller supplies an
// absolute filesystem path, and raw components reach Safe before normalization.
func (r *Reader) ReadDocumentLink(pid, table, id, field, href, revision string) (View, error) {
	s, state, e := r.snapshot(pid, revision)
	if e != nil {
		return View{}, e
	}
	base, e := documentInfo(s, table, id, field)
	if e != nil {
		return View{}, e
	}
	return r.readDocumentLink(s, state, pid, str(base["path"]), href)
}
func (r *Reader) ReadDocumentResource(pid, resource, href, revision string) (View, error) {
	s, state, e := r.snapshot(pid, revision)
	if e != nil {
		return View{}, e
	}
	if resource == "" || strings.HasPrefix(resource, "/") || strings.ContainsAny(resource, "\\:") || !strings.EqualFold(filepath.Ext(resource), ".md") {
		return View{}, NewReadError("invalid", "Invalid document resource")
	}
	base, e := store.Safe(s.Root, "documents/"+resource)
	if e != nil {
		return View{}, NewReadError("permission", "Invalid document resource")
	}
	rel, e := filepath.Rel(filepath.Join(s.Root, "documents"), base)
	if e != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return View{}, NewReadError("permission", "Invalid document resource")
	}
	return r.readDocumentLink(s, state, pid, base, href)
}
func (r *Reader) readDocumentLink(s *store.Store, state Object, pid, basePath, href string) (View, error) {
	u, e := url.Parse(href)
	if e != nil || u.IsAbs() || u.Host != "" || u.Opaque != "" || u.RawQuery != "" || strings.Contains(href, "\\") {
		return View{}, NewReadError("invalid", "Only relative Markdown links are supported")
	}
	// URL paths use slash semantics on every OS. filepath.IsAbs alone
	// accepts root-relative paths on Windows; colons also allow drive/ADS names.
	relative := u.Path
	if relative == "" || strings.HasPrefix(relative, "/") || strings.ContainsAny(relative, "\\:") || !strings.EqualFold(filepath.Ext(relative), ".md") {
		return View{}, NewReadError("invalid", "Only relative Markdown links are supported")
	}
	basedir, e := filepath.Rel(s.Root, filepath.Dir(basePath))
	if e != nil {
		return View{}, NewReadError("path-unavailable", "Document is unavailable")
	}
	target, e := store.Safe(s.Root, basedir+string(filepath.Separator)+relative)
	if e != nil {
		return View{}, NewReadError("permission", "Document link leaves the allowed Store")
	}
	rel, e := filepath.Rel(filepath.Join(s.Root, "documents"), target)
	if e != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return View{}, NewReadError("permission", "Document link leaves the documents tree")
	}
	data := Object{"resource": filepath.ToSlash(rel), "title": filepath.Base(target)}
	return documentView(pid, state["revision"], data, target)
}

func documentView(pid string, revision any, data Object, target string) (View, error) {
	view := NewView(pid, revision, "document", data)
	data["read_at"] = view.ReadAt
	data["exists"], data["content"], data["hash"] = false, "", jsonvalue.HashBytes(nil)
	info, e := os.Lstat(target)
	if os.IsNotExist(e) {
		return view, nil
	}
	if e != nil || !info.Mode().IsRegular() {
		return View{}, NewReadError("path-unavailable", "Document is not a regular file")
	}
	f, e := os.Open(target)
	if e != nil {
		return View{}, NewReadError("path-unavailable", "Document cannot be read")
	}
	defer f.Close()
	opened, e := f.Stat()
	if e != nil || !os.SameFile(info, opened) {
		return View{}, NewReadError("stale", "Document changed; refresh this view")
	}
	raw, e := io.ReadAll(io.LimitReader(f, MaxDocumentBytes+1))
	if e != nil {
		return View{}, NewReadError("path-unavailable", "Document cannot be read")
	}
	if len(raw) > MaxDocumentBytes {
		return View{}, NewReadError("too-large", "Document exceeds the 2 MiB preview limit")
	}
	if !utf8.Valid(raw) {
		return View{}, NewReadError("invalid", "Document is not UTF-8 text")
	}
	data["exists"], data["content"], data["hash"] = true, string(raw), jsonvalue.HashBytes(raw)
	return view, nil
}
