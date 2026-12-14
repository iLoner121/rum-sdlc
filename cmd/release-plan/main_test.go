package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRepositoryReleaseImpact(t *testing.T) {
	for _, c := range []struct {
		msg   string
		paths []string
		want  int
	}{{"docs: revise skill", []string{"internal/assets/resources/project-skill/SKILL.md"}, 1}, {"docs: readme", []string{"README.md"}, 0}, {"feat: update", nil, 2}, {"feat(app)!: incompatible", nil, 3}, {"chore(main): release 1.0.0", []string{"internal/release/version.go"}, 0}, {"refactor: change\n\nBREAKING CHANGE: behavior", nil, 3}} {
		if got := impact(c.msg, c.paths); got != c.want {
			t.Fatal(c, got)
		}
	}
}

func TestWebOnlyImpact(t *testing.T) {
	for _, title := range []string{"feat: add a view", "fix(sdk): parse snapshots", "feat(web)!: replace routes"} {
		for _, paths := range [][]string{{"packages/sdk/src/index.ts"}, {".github/workflows/pages.yml"}, {"packages/web/src/app.tsx", ".github/workflows/pages.yml"}} {
			if impact(title, paths) != 0 {
				t.Fatalf("%q on %v should skip native release", title, paths)
			}
		}
	}
	if impact("feat: add a view", []string{"packages/web/src/app.tsx", "internal/webui/assets/app.js"}) != 2 ||
		impact("refactor: embed assets", []string{"internal/webui/assets/index.html"}) != 1 {
		t.Fatal("native assets must remain releasable")
	}
}

func TestReleasePlanForWebChanges(t *testing.T) {
	old, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(old); err != nil {
			t.Error(err)
		}
	})
	run := func(args ...string) {
		t.Helper()
		if _, err := git(args...); err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
	}
	run("init")
	run("config", "user.name", "test")
	run("config", "user.email", "test@example.invalid")
	run("config", "commit.gpgsign", "false")
	run("commit", "--allow-empty", "-m", "test: baseline")
	for i, c := range []struct {
		title string
		paths []string
		want  bool
	}{
		{"feat: add SDK", []string{"packages/sdk/index.ts"}, false},
		{"fix: patch UI", []string{"packages/网页.ts", ".github/workflows/pages.yml"}, false},
		{"feat: embed view", []string{"packages/web/index.ts", "internal/webui/assets/app.js"}, true},
		{"refactor: style", []string{"internal/webui/assets/ui.css"}, true},
	} {
		tag := []string{"v1.0.0", "v1.0.1", "v1.0.2", "v1.0.3"}[i]
		run("tag", tag)
		for _, p := range c.paths {
			if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(c.title), 0644); err != nil {
				t.Fatal(err)
			}
			run("add", p)
		}
		run("commit", "-m", c.title)
		got, err := plan(tag, "HEAD")
		if err != nil || got.Releasable != c.want {
			t.Fatalf("%s: %+v, %v", c.title, got, err)
		}
	}
}
