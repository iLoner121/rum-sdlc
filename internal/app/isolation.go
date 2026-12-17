package app

import (
	"context"
	"os"
	"path/filepath"
	"rumsdlc/internal/fsutil"
	"sort"
	"strings"
)

const excludeStart = "# BEGIN RumSDLC workspace\n"
const excludeEnd = "# END RumSDLC workspace\n"

func isolatedPaths(paths Object, id string) []string {
	parent := filepath.FromSlash(str(paths[id]))
	names := []string{}
	for key, v := range paths {
		child := filepath.FromSlash(str(v))
		if id == key || !fsutil.Contains(parent, child) {
			continue
		}
		rel, err := filepath.Rel(parent, child)
		must(err)
		names = append(names, filepath.ToSlash(rel))
	}
	if parent == "." {
		names = append(names, strings.Fields(agentNames)...)
		if id == "meta" {
			names = append(names, "worktrees", "README.md", ".vscode", ".DS_Store", ".go-version")
		}
	}
	if id == "meta" {
		names = append(names, ".workflow.lock")
	}
	sort.Strings(names)
	return names
}
func excludeContent(original string, names []string) string {
	prefix, tail, found := strings.Cut(original, excludeStart)
	if found {
		_, rest, end := strings.Cut(tail, excludeEnd)
		require(end && !strings.Contains(rest, excludeStart), "Damaged RumSDLC Git exclude block")
		original = prefix + rest
	}
	if len(names) == 0 {
		return original
	}
	if original != "" && !strings.HasSuffix(original, "\n") {
		original += "\n"
	}
	var out strings.Builder
	out.WriteString(original + excludeStart)
	for _, name := range names {
		out.WriteString("/" + strings.NewReplacer("[", "\\[", "]", "\\]").Replace(name) + "\n")
	}
	return out.String() + excludeEnd
}
func checkTracked(ctx context.Context, repo string, names []string) {
	if len(names) == 0 {
		return
	}
	args := []string{"--literal-pathspecs", "ls-files", "-z", "--"}
	result := codeGitChecked(ctx, repo, append(args, names...)...)
	require(result.Stdout == "", "Already tracked by parent repository: "+strings.Split(result.Stdout, "\x00")[0])
}

func excludePath(repo string) string { return agentPath(repo, ".git/info/exclude") }
func updateExcludes(ctx context.Context, root string, paths Object) {
	for _, id := range keys(paths) {
		repo := repositoryPath(root, paths, id)
		if !fsutil.IsDir(agentPath(repo, ".git")) {
			continue
		}
		updateExclude(ctx, repo, paths, id)
	}
}
func updateExclude(ctx context.Context, repo string, paths Object, id string) {
	names := isolatedPaths(paths, id)
	checkTracked(ctx, repo, names)
	file := excludePath(repo)
	raw, err := os.ReadFile(file)
	if !os.IsNotExist(err) {
		must(err)
	}
	next := excludeContent(string(raw), names)
	if next != string(raw) {
		must(fsutil.WriteBytes(file, []byte(next)))
	}
}
