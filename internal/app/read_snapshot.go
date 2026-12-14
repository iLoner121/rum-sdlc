package app

import "encoding/json"

// Keep the state as JSON text across the JS boundary. This lets the SDK
// validate number precision before the surrounding response is decoded.
func snapshotData(manifest, config, state Object) (Object, error) {
	raw, err := json.Marshal(state)
	if err != nil {
		return nil, NewReadError("invalid", "Cannot encode project state")
	}
	return Object{"manifest": manifest, "config": config, "state": string(raw)}, nil
}

func (r *Reader) ReadSnapshot(pid, revision string) (View, error) {
	project, err := r.registeredProject(pid, revision)
	if err != nil {
		return View{}, err
	}
	state := project.state
	var config Object
	if attempt(func() { config = loadConfig(project.store.Root, false) }) != nil {
		return View{}, NewReadError("identity-invalid", "Invalid project configuration")
	}
	if config == nil {
		config = defaultConfig(str(getObject(state, "project")["name"]), nil)
	}
	data, err := snapshotData(project.manifest, config, state)
	if err != nil {
		return View{}, err
	}
	return NewView(pid, state["revision"], "snapshot", data), nil
}
