package app

import (
	"os"
	"path/filepath"
	"regexp"
	"rumsdlc/internal/fsutil"
	"rumsdlc/internal/jsonvalue"
	"strings"
)

const layoutFormat = "rum-workspace/6"
const agentNames = ".agents .rum-context.json .rum-agent-files.json .rum-agent-update.json .rum-gitconfig AGENTS.md rum.py"

var repositoryID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

func optionMap(p Object, key string) Object {
	if p[key] == nil {
		return Object{}
	}
	if v, ok := p[key].(Object); ok {
		return v
	}
	value, err := jsonvalue.Decode([]byte(text(p[key], key)))
	must(err)
	return object(value, key)
}

func relativePath(v any) string {
	s := strings.TrimPrefix(text(v, "Repository path"), "./")
	if s == "." {
		return s
	}
	require(filepath.IsLocal(filepath.FromSlash(s)), "Non-local workspace path: "+s)
	for _, part := range strings.Split(s, "/") {
		require(part != "" && part != "." && part != ".." && !strings.EqualFold(part, ".git") && !strings.ContainsAny(part, "\\:*?<>|\"\x00\r\n") && !strings.HasSuffix(part, ".") && !strings.HasSuffix(part, " "), "Unsafe workspace path: "+s)
	}
	return s
}

func checkPaths(paths Object) {
	seen := map[string]bool{}
	require(has(paths, "meta"), "Exactly one meta repository is required")
	meta := strings.ToLower(str(paths["meta"]))
	for id, v := range paths {
		require(repositoryID.MatchString(id), "Invalid repository identifier: "+id)
		s := relativePath(v)
		key := strings.ToLower(s)
		require(!seen[key], "Duplicate repository path: "+s)
		seen[key] = true
		first := strings.Split(key, "/")[0]
		require(!oneOf(first, strings.ToLower(agentNames)+" .workflow.lock"), "Repository conflicts with workspace resources: "+s)
		if id != "meta" && fsutil.Contains(filepath.FromSlash(meta), filepath.FromSlash(key)) {
			rel, err := filepath.Rel(filepath.FromSlash(meta), filepath.FromSlash(key))
			must(err)
			first = strings.ToLower(strings.Split(filepath.ToSlash(rel), "/")[0])
			require(!oneOf(first, strings.ToLower(rootDirs+" "+rootFiles)+" .workflow.lock"), "Repository conflicts with management data: "+s)
		}
	}
}

// Legacy contracts stay byte-compatible on disk. Only the local projection
// supplies their implicit roles and paths.
func definitions(cfg Object) Object {
	repos := copyObject(object(cfg["repositories"], "repositories"))
	if cfg["format"] != layoutFormat {
		for id, v := range repos {
			b := object(v, id)
			b["path"] = id
			if id == "meta" {
				b["role"] = "meta"
				b["description"] = "研发管理数据及项目文档"
			} else {
				b["role"] = "source"
				b["description"] = "项目源码"
			}
		}
	}
	return repos
}
func defaultPaths(cfg Object) Object {
	out := Object{}
	for id, v := range definitions(cfg) {
		out[id] = relativePath(object(v, id)["path"])
	}
	checkPaths(out)
	return out
}
func selectLayout(base, p Object) Object {
	out := copyObject(base)
	switch str(p["layout"]) {
	case "", "custom":
		require(p["layout"] != "custom" || len(optionMap(p, "paths")) > 0 || p["repositories"] != nil, "Custom layout needs --paths")
	case "meta-root", "flat", "code-root":
		out["meta"] = "meta"
		if has(out, "code") {
			out["code"] = "code"
		}
		if p["layout"] == "meta-root" {
			out["meta"] = "."
		}
		if p["layout"] == "code-root" {
			require(has(out, "code"), "Code-root needs a code repository")
			out["code"] = "."
		}
	default:
		require(false, "Choose meta-root, flat, code-root or custom")
	}
	for id, v := range optionMap(p, "paths") {
		require(has(out, id), "Unknown repository: "+id)
		out[id] = relativePath(v)
	}
	checkPaths(out)
	return out
}

func workspaceConfig(name string, repository any, p Object) Object {
	cfg := defaultConfig(name, repository)
	repos := definitions(cfg)
	object(repos["meta"], "meta")["path"] = "."
	if p["repositories"] != nil {
		repos = copyObject(optionMap(p, "repositories"))
		for id, v := range repos {
			b := object(v, id)
			if id == "code" && repository != nil {
				b["url"] = repository
			}
		}
	}
	cfg["format"] = layoutFormat
	cfg["repositories"] = repos
	cfg = validateConfig(cfg)
	paths := selectLayout(defaultPaths(cfg), p)
	for id, path := range paths {
		object(repos[id], id)["path"] = path
	}
	cfg["repositories"] = repos
	return validateConfig(cfg)
}
func localPaths(record, cfg Object) Object {
	paths := defaultPaths(cfg)
	for id, v := range getObject(record, "repository_paths") {
		if has(paths, id) {
			paths[id] = relativePath(v)
		}
	}
	if root := str(record["workspace"]); root != "" {
		rel, err := filepath.Rel(root, str(record["path"]))
		must(err)
		paths["meta"] = relativePath(filepath.ToSlash(rel))
	}
	checkPaths(paths)
	return paths
}
func repositoryPath(root string, paths Object, id string) string {
	return filepath.Join(root, filepath.FromSlash(str(paths[id])))
}
func setLayout(record Object, root string, paths Object) {
	record["workspace"] = root
	record["path"] = repositoryPath(root, paths, "meta")
	record["repository_paths"] = paths
	codes := []any{}
	for _, id := range keys(paths) {
		if id != "meta" {
			codes = append(codes, repositoryPath(root, paths, id))
		}
	}
	record["code_paths"] = codes
}
func resolvedRepositories(record, cfg Object) Object {
	repos := definitions(cfg)
	paths := localPaths(record, cfg)
	for id, v := range repos {
		b := object(v, id)
		b["repository_id"] = id
		b["default_path"] = b["path"]
		b["path"] = paths[id]
		root := str(record["workspace"])
		var actual any
		if root != "" {
			actual = repositoryPath(root, paths, id)
		}
		if id == "meta" {
			actual = record["path"]
		} else if id == "code" && record["repository_paths"] == nil {
			if values, ok := record["code_paths"].([]any); ok && len(values) > 0 {
				actual = values[0]
			}
		}
		b["actual_path"] = actual
	}
	return repos
}
func rootMeta(record Object) bool {
	return truth(record["workspace"]) && record["path"] == record["workspace"]
}
func configResource(record Object) string {
	if !truth(record["path"]) {
		return "meta/" + configFile
	}
	rel, err := filepath.Rel(str(record["workspace"]), str(record["path"]))
	must(err)
	return filepath.ToSlash(filepath.Join(rel, configFile))
}
func ensureFolders(root string, paths Object) {
	for _, id := range keys(paths) {
		path := agentPath(root, str(paths[id]))
		must(os.MkdirAll(path, 0700))
	}
}
