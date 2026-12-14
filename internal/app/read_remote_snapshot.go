package app

import (
	"context"
	"net/url"
	"regexp"
	"rumsdlc/internal/core"
	"rumsdlc/internal/jsonvalue"
	"strings"
	"unicode/utf8"
)

// RemoteSource identifies a discovered project. It grants no access: a new
// read session rechecks the account, repository and identity on every read.
type RemoteSource struct {
	AccountID, Repository, RepositoryID, ProjectID, Genesis string
}

var gitObjectID = regexp.MustCompile("^[a-f0-9]{40}$")

// A caller never selects a branch, commit or Blob. We look up the current
// default branch and use its immutable tree for all subsequent reads.
type projectTree struct {
	github       *GitHub
	root, commit string
	blobs        map[string]string
}

func (g *GitHub) projectTree(ctx context.Context, repo Object, document bool) *projectTree {
	root := "repos/" + str(repo["full_name"]) + "/"
	head, err := g.api(ctx, root+"commits?per_page=1&sha="+url.QueryEscape(str(repo["default_branch"])), "GET", nil)
	must(discoveryError(ctx, err))
	commits := array(head, "commits")
	require(len(commits) == 1, "Invalid branch")
	commit := object(commits[0], "commit")
	sha := str(commit["sha"])
	tree := str(getObject(getObject(commit, "commit"), "tree")["sha"])
	require(gitObjectID.MatchString(sha) && gitObjectID.MatchString(tree), "Invalid commit")
	endpoint := root + "git/trees/" + tree
	if document {
		endpoint += "?recursive=1"
	}
	value, err := g.api(ctx, endpoint, "GET", nil)
	must(discoveryError(ctx, err))
	files := object(value, "Git tree")
	require(files["sha"] == tree && files["truncated"] == false, "Incomplete Git tree")
	result := &projectTree{github: g, root: root, commit: sha, blobs: make(map[string]string)}
	for _, entry := range array(files["tree"], "tree") {
		node := object(entry, "tree entry")
		if node["type"] == "blob" && oneOf(str(node["mode"]), "100644 100755") {
			result.blobs[str(node["path"])] = str(node["sha"])
		}
	}
	return result
}

func (tree *projectTree) blob(ctx context.Context, path string, limit int64) []byte {
	sha := tree.blobs[path]
	require(gitObjectID.MatchString(sha), "Missing Git blob")
	raw, err := tree.github.request(ctx, tree.root+"git/blobs/"+sha, "GET", nil, "application/vnd.github.raw+json", limit)
	must(discoveryError(ctx, err))
	require(utf8.Valid(raw), "Expected UTF-8")
	return raw
}

func (tree *projectTree) json(ctx context.Context, path string, limit int64) Object {
	value, err := jsonvalue.Decode(tree.blob(ctx, path, limit))
	must(err)
	return object(value, path)
}

// ReadRemoteSnapshot reads a validated snapshot, or one Markdown document
// from that exact snapshot when both path and expectedCommit are supplied.
func (r *Reader) ReadRemoteSnapshot(ctx context.Context, source RemoteSource, path, expectedCommit string) (view View, err error) {
	document := path != ""
	_, repoName, _ := strings.Cut(source.Repository, "/")
	if fullName(source.Repository) != nil || !strings.HasPrefix(repoName, RepositoryPrefix) ||
		source.AccountID == "" || source.RepositoryID == "" || source.ProjectID == "" || source.Genesis == "" ||
		document != (expectedCommit != "") || document && (!managedMarkdown(path) || !gitObjectID.MatchString(expectedCommit)) {
		return View{}, NewReadError("invalid", "Invalid remote project or document")
	}
	defer func() {
		if err != nil {
			if _, ok := err.(*ReadError); !ok {
				err = NewReadError("identity-invalid", "远端管理快照不完整或格式无效")
			}
		}
	}()
	defer guard(&err)
	session, err := r.remoteSession(ctx)
	if err != nil {
		return View{}, err
	}
	if idString(session.account["id"]) != source.AccountID {
		return View{}, NewReadError("account-changed", "GitHub 账号已变更，请重新发现项目")
	}
	g, ok := session.hub.(*GitHub)
	if !ok {
		return View{}, NewReadError("unsupported", "Remote snapshot access is unavailable")
	}
	repo, err := g.Repository(ctx, source.Repository)
	if err != nil {
		return View{}, discoveryError(ctx, err)
	}
	if repo["full_name"] != source.Repository || idString(repo["id"]) != source.RepositoryID || str(repo["default_branch"]) == "" {
		return View{}, NewReadError("identity-invalid", "管理仓库已变更，请重新发现项目")
	}
	tree := g.projectTree(ctx, repo, document)
	if document && tree.commit != expectedCommit {
		return View{}, NewReadError("stale", "远端版本已变化，请刷新项目")
	}
	manifest := tree.json(ctx, Manifest, 1<<20)
	validateManifestIdentity(manifest)
	if manifest["project_id"] != source.ProjectID || manifest["genesis"] != source.Genesis {
		return View{}, NewReadError("identity-invalid", "远端项目身份已变更，请重新发现项目")
	}
	if document {
		_, exists := tree.blobs[path]
		data := Object{"exists": exists, "content": ""}
		if exists {
			data["content"] = string(tree.blob(ctx, path, MaxDocumentBytes))
		}
		return NewView(source.ProjectID, tree.commit, "remote-document", data), nil
	}
	config := validateConfig(tree.json(ctx, configFile, 32<<20))
	meta := getObject(getObject(config, "repositories"), "meta")
	if meta["id"] != nil && idString(meta["id"]) != source.RepositoryID {
		return View{}, NewReadError("identity-invalid", "远端配置与管理仓库不符")
	}
	state := tree.json(ctx, "state.json", 100<<20)
	must(core.Validate(state))
	validateManifest(manifest, state)
	data, err := snapshotData(manifest, config, state)
	if err != nil {
		return View{}, err
	}
	data["commitSha"] = tree.commit
	data["local"], _ = matchRemoteLocal(session.db, repo, manifest, state)
	return NewView(source.ProjectID, state["revision"], "remote-snapshot", data), nil
}
