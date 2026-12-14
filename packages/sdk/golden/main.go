// Command golden exports synthetic snapshots and their Go query results.
// It only uses an isolated temporary registry, never the developer's device.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"rumsdlc/internal/app"
	"rumsdlc/internal/core"
	"rumsdlc/internal/fsutil"
	"rumsdlc/internal/jsonvalue"
	"rumsdlc/internal/store"
)

type object = core.Object

const project = "P-golden"

func check(err error) {
	if err != nil {
		panic(err)
	}
}

func must[T any](value T, err error) T {
	check(err)
	return value
}

func snapshots() (draft, active object) {
	var state object
	day := "2026-11-08"
	step := func(action string, params object) {
		var err error
		state, _, err = core.Dispatch(state, core.Request(action, params, day, "fixture", "checked", "chosen"))
		check(err)
	}
	step("project.init", object{"id": project, "name": "示例计划"})
	step("milestone.create", object{"name": "应用"})
	step("milestone.create", object{"name": "发布"})
	step("milestone.activate", object{"id": "M0"})
	for i, name := range []string{"Query", "Cache", "Gateway", "Styles", "Tests", "Storage", "Build", "Triage"} {
		// Creation order deliberately differs from canonical ID order.
		step("topic.create", object{"id": fmt.Sprintf("T-20261108-%08x", 100-i), "id_reason": "fixture",
			"name": name, "type": "feat", "slug": "feature", "milestone_id": fmt.Sprintf("M%d", i%2)})
		if i < 4 {
			step("topic.priority", object{"id": fmt.Sprintf("T%d", i+1), "priority": fmt.Sprintf("P%d", i)})
		}
	}
	step("workset.create", object{"name": "第一轮"})
	step("workset.propose", object{"id": "ITER-001", "topics": []any{"T2", "T1"}})
	step("workset.activate", object{"id": "ITER-001"})
	cancel := func(id string) {
		step("topic.close", object{"id": id, "outcome": "cancelled", "summary": "Cancelled", "verification": "Checked", "retention": "Keep"})
	}
	cancel("T2")
	step("workset.close", object{"id": "ITER-001", "outcome": "replanned", "summary": "Replanned", "results": []any{
		object{"topic": "T2", "disposition": "cancelled", "note": "Cancelled", "evidence": "fixture"},
		object{"topic": "T1", "disposition": "backlog", "note": "Backlog", "evidence": "fixture"},
	}})
	step("workset.create", object{"name": "第二轮"})
	step("workset.propose", object{"id": "ITER-002", "topics": []any{"T3", "T1", "T4", "T5"}})
	draft = state
	step("workset.activate", object{"id": "ITER-002"})
	step("workset.change", object{"id": "ITER-002", "action": "add", "topics": []any{"T6", "T7"}})
	step("workset.change", object{"id": "ITER-002", "action": "remove", "topics": []any{"T4", "T7"}, "destination": "Pool"})
	cancel("T5")
	step("workset.change", object{"id": "ITER-002", "action": "reorder", "topics": []any{"T6", "T1", "T3"}})
	step("topic.state", object{"id": "T3", "status": "active"})
	step("topic.state", object{"id": "T3", "status": "review", "verification": "Checked"})
	step("topic.state", object{"id": "T1", "status": "active"})
	step("task.create", object{"topic_id": "T1", "name": "开发", "kind": "implement"})
	step("task.state", object{"id": "T1/t001", "status": "active"})
	day = "2026-11-09"
	step("task.state", object{"id": "T1/t001", "status": "done", "result": "Type checked"})
	return draft, state
}

func main() {
	root := must(os.MkdirTemp("", "sdk-golden-"))
	defer os.RemoveAll(root)
	root = must(filepath.EvalSymlinks(root))
	meta := filepath.Join(root, "meta")
	check(os.MkdirAll(meta, 0700))
	check(fsutil.WriteJSON(filepath.Join(root, "registry.json"), object{
		"format": "rumsdlc-device/1", "projects": object{project: object{"path": meta}},
	}))
	reader := must(app.NewReader(root))
	draft, state := snapshots()
	config := must(app.ValidateConfig(object{"format": "rum-workspace/1", "name": "sample", "rules_version": app.Version, "code_repository": nil}))
	bundle := func(s object) object {
		check(core.Validate(s))
		check(store.Atomic(filepath.Join(meta, "state.json"), s))
		manifest := object{"format": "rumsdlc-project/1", "project_id": project, "genesis": must(jsonvalue.Hash(s["history"].([]any)[0]))}
		return object{"manifest": manifest, "config": config, "state": s}
	}
	topics := func(filter app.TopicFilter) object {
		view := must(reader.ReadTopics(project, filter))
		data := view.Data.(object)
		return object{"rows": data["rows"], "basis": view.Basis, "counts": data["counts"]}
	}
	first := bundle(draft)
	proposal := topics(app.TopicFilter{Scope: "iteration", WorksetID: "ITER-002"})
	current := bundle(state)
	query := func(q object) object { return must(core.Query(state, q)) }
	expected := object{
		"overview": query(object{"view": "overview"}),
		"members":  query(object{"view": "members", "kind": "milestone", "identifier": "M1", "include_closed": true}),
		"detail":   must(reader.ReadTopic(project, "T1", "")).Data,
		"page":     topics(app.TopicFilter{Status: "planned,active", Offset: 1, Limit: 2}),
		"all":      topics(app.TopicFilter{}),
		"draft":    proposal,
		"pool":     topics(app.TopicFilter{Scope: "pool"}),
		"unset":    topics(app.TopicFilter{Priority: "unset"}),
		"filter":   topics(app.TopicFilter{Status: "active,review", Query: " QUERy ", MilestoneID: "M0", Priority: "P0"}),
		"closed":   topics(app.TopicFilter{Scope: "iteration", WorksetID: "ITER-001"}),
	}
	for _, scope := range []string{"current", "scope", "history"} {
		expected[scope] = query(object{"view": "iteration-progress", "identifier": "ITER-002", "scope": scope})
	}
	check(json.NewEncoder(os.Stdout).Encode(object{"bundle": current, "draft": first, "expected": expected}))
}
