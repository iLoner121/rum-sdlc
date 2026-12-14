package app

import (
	"context"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"rumsdlc/internal/fsutil"
	"rumsdlc/internal/jsonvalue"
	"rumsdlc/internal/process"
	"strings"
	"time"
)

type remoteSession struct {
	hub         Hub
	db, account Object
}

// Resolve credentials once per request. Discovery, snapshot and document
// access all enforce the same selected account and never use Git helpers.
func (r *Reader) remoteSession(ctx context.Context) (*remoteSession, error) {
	if ctx.Err() != nil {
		return nil, discoveryError(ctx, ctx.Err())
	}
	db, err := r.ReadRegistry()
	if err != nil {
		return nil, err
	}
	policy, ok := db["meta_auth"].(Object)
	if !ok {
		return nil, NewReadError("identity-invalid", "设备管理账号策略无效")
	}
	if e := attempt(func() { validateAuth(policy) }); e != nil {
		return nil, NewReadError("identity-invalid", "设备管理账号策略无效")
	}
	login := str(policy["login"])
	hub := r.RemoteHub
	credentialSource := "fixture"
	if hub == nil {
		token, source, e := readDiscoveryCredential(ctx, login)
		if e != nil {
			return nil, e
		}
		g := NewGitHub()
		g.Account, g.readToken = login, token
		hub, credentialSource = g, source
	} else if login != "" {
		hub = hub.ForLogin(login)
	}
	identity, e := hub.User(ctx)
	if e != nil {
		return nil, discoveryError(ctx, e)
	}
	if ctx.Err() != nil {
		return nil, discoveryError(ctx, ctx.Err())
	}
	if str(identity["login"]) == "" || idString(identity["id"]) == "" {
		return nil, NewReadError("authentication", "GitHub 未返回可确认的账号身份")
	}
	if login != "" && !strings.EqualFold(login, str(identity["login"])) {
		return nil, NewReadError("account-changed", "当前凭据账号与设备管理账号不一致；请通过已有 CLI 核对")
	}
	account := Object{"id": identity["id"], "login": identity["login"], "credential_source": credentialSource}
	return &remoteSession{hub: hub, db: db, account: account}, nil
}

// ReadRemoteProjects discovers metadata using GET requests and an existing
// credential. It deliberately bypasses Device.Call, its leases and registry CAS.
func (r *Reader) ReadRemoteProjects(ctx context.Context) (view View, err error) {
	defer guard(&err)
	session, err := r.remoteSession(ctx)
	if err != nil {
		return View{}, err
	}
	hub := session.hub
	repositories, e := hub.Repositories(ctx)
	if e != nil {
		return View{}, discoveryError(ctx, e)
	}
	if ctx.Err() != nil {
		return View{}, discoveryError(ctx, ctx.Err())
	}
	rows, verified := []any{}, 0
	readAt := fsutil.Now()
	for _, repo := range repositories {
		if ctx.Err() != nil {
			return View{}, discoveryError(ctx, ctx.Err())
		}
		if !strings.HasPrefix(str(repo["name"]), RepositoryPrefix) {
			continue
		}
		branch := str(repo["default_branch"])
		if branch == "" {
			branch = "main"
		}
		row := Object{"repository_id": repo["id"], "name": repo["name"], "full_name": repo["full_name"], "url": nil,
			"display_name": repo["name"], "project_id": nil, "manifest_status": "unavailable", "branch": branch,
			"private": repo["private"], "archived": truth(repo["archived"]), "local": Object{"status": "not-imported"}, "code": unknownRemoteCode(readAt)}
		rows = append(rows, row)
		name := str(repo["full_name"])
		if e := fullName(name); e != nil {
			row["manifest_status"], row["error"] = "invalid", Object{"code": "identity-invalid", "message": "仓库身份格式无效"}
			continue
		}
		row["url"] = "https://github.com/" + name
		manifest, remoteConfig, e := discoverProject(ctx, hub, name, branch)
		if e != nil {
			if ctx.Err() != nil {
				return View{}, discoveryError(ctx, ctx.Err())
			}
			row["manifest_status"] = manifestReadKind(e)
			if manifestReadKind(e) == "invalid" {
				row["error"] = Object{"code": "identity-invalid", "message": "项目身份文件无效"}
			} else if manifestReadKind(e) == "missing" {
				row["error"] = Object{"code": "identity-invalid", "message": "尚无项目身份文件"}
			} else {
				row["error"] = discoveryErrorObject(ctx, e)
			}
			continue
		}
		verified++
		row["manifest_status"], row["project_id"], row["genesis"] = "valid", manifest["project_id"], manifest["genesis"]
		if truth(manifest["name"]) {
			row["display_name"] = manifest["name"]
		}
		if remoteConfig != nil {
			row["code"] = remoteCode(remoteConfig, "remote-project-config", readAt)
			if !truth(manifest["name"]) && truth(remoteConfig["name"]) {
				row["display_name"] = remoteConfig["name"]
			}
		}
		if ctx.Err() != nil {
			return View{}, discoveryError(ctx, ctx.Err())
		}
		local, cfg := matchRemoteLocal(session.db, repo, manifest, nil)
		row["local"] = local
		if local["status"] == "available" && cfg != nil {
			row["code"] = remoteCode(cfg, "local-project-config", readAt)
			if !truth(manifest["name"]) && truth(cfg["name"]) {
				row["display_name"] = cfg["name"]
			}
		}
	}
	data := Object{"account": session.account,
		"scope": "当前凭据有权访问、名称以 RumSDLC_ 开头的管理仓库", "rows": rows, "total": len(rows), "verified_total": verified}
	return NewView("", nil, "remote-discovery", data), nil
}

// A slow repository must not consume the deadline for the whole list.
// The display configuration is optional, but shares the same request budget.
func discoverProject(ctx context.Context, hub Hub, name, branch string) (Object, Object, error) {
	budget := 8 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		budget = min(budget, time.Until(deadline)/2)
	}
	request, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	manifest, err := hub.Manifest(request, name, branch)
	var config Object
	if err == nil && request.Err() == nil {
		if err = attempt(func() { validateManifestIdentity(manifest) }); err != nil {
			return nil, nil, &ManifestReadError{Kind: "invalid", Cause: err}
		}
		if reader, ok := hub.(remoteConfigReader); ok {
			config, _ = reader.ProjectConfig(request, name, branch)
		}
	}
	if request.Err() != nil {
		return nil, nil, NewReadError("network", "读取该仓库超时，请稍后重试")
	}
	return manifest, config, err
}

// No credential helper is invoked: arbitrary helpers can refresh and persist
// credentials even with interactive prompts disabled.
func readDiscoveryCredential(ctx context.Context, login string) (string, string, error) {
	if login == "" {
		for _, key := range []string{"GH_TOKEN", "GITHUB_TOKEN"} {
			if value := strings.TrimSpace(os.Getenv(key)); value != "" {
				return value, key, nil
			}
		}
	}
	if gh, e := exec.LookPath("gh"); e == nil {
		env := process.Environment(true)
		for _, key := range []string{"GH_TOKEN", "GITHUB_TOKEN", "GH_DEBUG"} {
			delete(env, key)
		}
		args := []string{gh, "auth", "token", "--hostname", "github.com"}
		if login != "" {
			args = append(args, "--user", login)
		}
		result, e := (process.Runner{}).Run(ctx, args, "", "", env, 20*time.Second, false)
		if ctx.Err() != nil {
			return "", "", discoveryError(ctx, ctx.Err())
		}
		if e == nil && result.Code == 0 && strings.TrimSpace(result.Stdout) != "" {
			return strings.TrimSpace(result.Stdout), "gh-existing-login", nil
		}
	}
	return "", "", NewReadError("authentication", "没有可只读使用的 GitHub 凭据；请在现有 CLI 配置环境凭据或 gh 登录")
}

type remoteConfigReader interface {
	ProjectConfig(context.Context, string, string) (Object, error)
}

func (g *GitHub) ProjectConfig(ctx context.Context, name, branch string) (result Object, err error) {
	defer guard(&err)
	must(fullName(name))
	v, e := g.api(ctx, "repos/"+name+"/contents/"+configFile+"?ref="+url.QueryEscape(branch), "GET", nil)
	must(e)
	file := object(v, "Project configuration response")
	require(file["type"] == "file" && file["encoding"] == "base64", "Invalid project configuration response")
	raw, e := base64.StdEncoding.DecodeString(strings.ReplaceAll(str(file["content"]), "\n", ""))
	must(e)
	v, e = jsonvalue.Decode(raw)
	must(e)
	return validateConfig(object(v, "Project configuration")), nil
}

func unknownRemoteCode(at string) Object {
	return Object{"association": "unknown", "availability": "unknown", "source": "no-verified-configuration", "read_at": at}
}

func remoteCode(cfg Object, source, at string) Object {
	code := getObject(getObject(cfg, "repositories"), "code")
	association := "unconfigured"
	if str(code["kind"]) == "directory" {
		association = "directory"
	} else if truth(code["url"]) {
		association = "git"
	}
	return Object{"association": association, "availability": "unknown", "source": source, "read_at": at}
}

func matchRemoteLocal(db, repo, manifest, remoteState Object) (result, cfg Object) {
	result = Object{"status": "not-imported"}
	for pid, candidate := range getObject(db, "projects") {
		record, ok := candidate.(Object)
		if !ok || pid == str(manifest["project_id"]) {
			continue
		}
		if remote, ok := record["remote"].(Object); ok && remote["id"] != nil && idString(remote["id"]) == idString(repo["id"]) {
			return Object{"status": "identity-conflict", "reason": "该管理仓库已登记为另一本机项目"}, nil
		}
	}
	value := getObject(db, "projects")[str(manifest["project_id"])]
	if value == nil {
		return result, nil
	}
	record, ok := value.(Object)
	if !ok {
		return Object{"status": "identity-conflict", "reason": "本机登记格式无效"}, nil
	}
	project, err := registeredSnapshot(str(manifest["project_id"]), record)
	if err != nil {
		if re, ok := err.(*ReadError); ok && re.Code == "identity-invalid" {
			return Object{"status": "identity-conflict", "reason": "本机项目身份文件或登记信息与本机数据不符"}, nil
		}
		return Object{"status": "path-unavailable", "reason": "本机管理工程数据不可读"}, nil
	}
	if project.manifest["genesis"] != manifest["genesis"] {
		return Object{"status": "identity-conflict", "reason": "本机项目 genesis 与远端不符"}, nil
	}
	state, s := project.state, project.store
	boundID := ""
	if remote, ok := record["remote"].(Object); ok {
		boundID = idString(remote["id"])
		if boundID != "" && boundID != idString(repo["id"]) {
			return Object{"status": "identity-conflict", "reason": "本机已绑定另一管理仓库"}, nil
		}
	}
	// Configuration failures do not make a verified local Store unavailable.
	if e := attempt(func() { cfg = loadConfig(s.Root, false) }); e != nil {
		cfg = nil
	}
	if cfg != nil {
		meta := getObject(getObject(cfg, "repositories"), "meta")
		if meta["id"] != nil && idString(meta["id"]) != idString(repo["id"]) {
			return Object{"status": "identity-conflict", "reason": "本机配置绑定另一管理仓库"}, nil
		}
		if boundID == "" {
			boundID = idString(meta["id"])
		}
	}
	if boundID == "" {
		return Object{"status": "identity-conflict", "reason": "缺少可核验的管理仓库编号"}, nil
	}
	result = Object{"status": "available", "project_id": manifest["project_id"], "path": s.Root, "revision": state["revision"]}
	if remoteState != nil {
		result["comparison"] = compareHistories(state, remoteState)
	}
	return result, cfg
}

func compareHistories(local, remote Object) string {
	a, b := array(local["history"], "history"), array(remote["history"], "history")
	n := min(len(a), len(b))
	switch {
	case !equal(a[:n], b[:n]):
		return "diverged"
	case len(a) > len(b):
		return "local-ahead"
	case len(a) < len(b):
		return "remote-ahead"
	default:
		return "same"
	}
}

func discoveryError(ctx context.Context, err error) error {
	if err == nil {
		return nil
	}
	code, message := "network", "GitHub 只读查询失败，请检查网络后重试"
	var readErr *ReadError
	if errors.As(err, &readErr) {
		return readErr
	}
	var status *githubStatusError
	if errors.As(err, &status) {
		switch status.Code {
		case 401:
			code, message = "authentication", "GitHub 凭据验证失败"
		case 403, 404:
			code, message = "permission", "当前账号没有读取权限或资源已不可访问"
		case 429:
			code, message = "rate-limited", "GitHub 查询达到频率限制，请稍后重试"
		}
	}
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		code, message = "cancelled", "已取消本次读取"
	}
	return NewReadError(code, message)
}

func discoveryErrorObject(ctx context.Context, err error) Object {
	value := discoveryError(ctx, err).(*ReadError)
	return Object{"code": value.Code, "message": value.Message}
}
