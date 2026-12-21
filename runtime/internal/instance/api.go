package instance

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
)

func respond(w http.ResponseWriter, value any, err error) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if err != nil {
		status, code := 500, "RUNTIME_OPERATION_FAILED"
		var known *Error
		if errors.As(err, &known) {
			status, code = known.Status, known.Code
		}
		w.WriteHeader(status)
		value = map[string]any{"error": map[string]string{"code": code}}
	}
	_ = json.NewEncoder(w).Encode(value)
}

func decode(w http.ResponseWriter, r *http.Request, out any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if decoder.Decode(out) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		respond(w, nil, failure(422, "INVALID_REQUEST"))
		return false
	}
	return true
}

// Only an omitted field requests automatic allocation. Reject explicit 0,
// null, strings and fractional numbers before they reach the manager.
type requestedPort int

func (p *requestedPort) UnmarshalJSON(data []byte) error {
	var port int
	if json.Unmarshal(data, &port) != nil || !validPort(port) {
		return errors.New("invalid port")
	}
	*p = requestedPort(port)
	return nil
}

func (m *Manager) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/versions", func(w http.ResponseWriter, r *http.Request) {
		versions, err := m.Versions(r.Context())
		if err != nil {
			respond(w, nil, err)
			return
		}
		out := make([]map[string]string, 0, len(versions))
		for _, v := range versions {
			out = append(out, map[string]string{"id": v.ID, "type": v.Type})
		}
		respond(w, out, nil)
	})
	mux.HandleFunc("GET /v1/versions/{version}", func(w http.ResponseWriter, r *http.Request) {
		check, err := m.CheckVersion(r.Context(), r.PathValue("version"))
		respond(w, check, err)
	})
	mux.HandleFunc("GET /v1/installs", func(w http.ResponseWriter, r *http.Request) { respond(w, m.InstallList(), nil) })
	mux.HandleFunc("POST /v1/installs", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			ID           string        `json:"id"`
			Name         string        `json:"name"`
			Version      string        `json:"version"`
			MemoryMB     int           `json:"memory_mb"`
			Port         requestedPort `json:"port"`
			EulaAccepted bool          `json:"eula_accepted"`
			Confirm      bool          `json:"confirm"`
		}
		if !decode(w, r, &payload) {
			return
		}
		if !payload.Confirm {
			respond(w, nil, failure(422, "CONFIRM_REQUIRED"))
			return
		}
		job, err := m.Install(payload.ID, payload.Name, payload.Version, payload.MemoryMB, payload.EulaAccepted, int(payload.Port))
		respond(w, map[string]any{"success": err == nil, "data": job}, err)
	})
	mux.HandleFunc("GET /v1/installs/{job}", func(w http.ResponseWriter, r *http.Request) {
		job, err := m.InstallStatus(r.PathValue("job"))
		respond(w, job, err)
	})
	mux.HandleFunc("GET /v1/instances", func(w http.ResponseWriter, r *http.Request) { respond(w, m.List(), nil) })
	mux.HandleFunc("POST /v1/instances", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Config
			Port    requestedPort `json:"port"`
			Confirm bool          `json:"confirm"`
		}
		if !decode(w, r, &payload) {
			return
		}
		if !payload.Confirm {
			respond(w, nil, failure(422, "CONFIRM_REQUIRED"))
			return
		}
		payload.Config.Port = int(payload.Port)
		status, err := m.Register(payload.Config)
		respond(w, map[string]any{"success": err == nil, "data": status}, err)
	})
	mux.HandleFunc("POST /v1/instances/{id}/port", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Port    int  `json:"port"`
			Confirm bool `json:"confirm"`
		}
		if !decode(w, r, &payload) {
			return
		}
		if !payload.Confirm {
			respond(w, nil, failure(422, "CONFIRM_REQUIRED"))
			return
		}
		status, err := m.SetPort(r.PathValue("id"), payload.Port)
		respond(w, map[string]any{"success": err == nil, "data": status}, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}", func(w http.ResponseWriter, r *http.Request) {
		status, err := m.Status(r.PathValue("id"))
		respond(w, status, err)
	})
	for _, action := range []string{"start", "stop", "restart", "command", "backups", "restore"} {
		mux.HandleFunc("POST /v1/instances/{id}/"+action, func(w http.ResponseWriter, r *http.Request) {
			var payload struct {
				Confirm  bool   `json:"confirm"`
				Command  string `json:"command,omitempty"`
				BackupID string `json:"backup_id,omitempty"`
			}
			if !decode(w, r, &payload) {
				return
			}
			if !payload.Confirm {
				respond(w, nil, failure(422, "CONFIRM_REQUIRED"))
				return
			}
			id := r.PathValue("id")
			var value any
			var err error
			switch action {
			case "start":
				value, err = m.Start(id)
			case "restart":
				value, err = m.Restart(id)
			case "stop":
				value, err = m.Stop(id)
			case "command":
				err = m.Command(id, payload.Command)
			case "backups":
				value, err = m.Backup(id)
			case "restore":
				err = m.Restore(id, payload.BackupID)
			}
			respond(w, map[string]any{"success": err == nil, "data": value}, err)
		})
	}
	mux.HandleFunc("GET /v1/instances/{id}/console", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		after, err := strconv.ParseUint(q.Get("after"), 10, 64)
		if err != nil {
			respond(w, nil, failure(422, "INVALID_CURSOR"))
			return
		}
		data, err := m.Console(r.Context(), r.PathValue("id"), q.Get("epoch"), after, q.Get("wait") == "1")
		respond(w, data, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/logs", func(w http.ResponseWriter, r *http.Request) {
		after := uint64(0)
		var err error
		if raw := r.URL.Query().Get("after"); raw != "" {
			after, err = strconv.ParseUint(raw, 10, 64)
		}
		if err != nil {
			respond(w, nil, failure(422, "INVALID_CURSOR"))
			return
		}
		logs, err := m.Logs(r.PathValue("id"), r.URL.Query().Get("epoch"), after)
		respond(w, logs, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/backup-schedule", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.BackupSchedule(r.PathValue("id"))
		respond(w, value, err)
	})
	mux.HandleFunc("PUT /v1/instances/{id}/backup-schedule", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Enabled       bool `json:"enabled"`
			IntervalHours int  `json:"interval_hours"`
			Retention     int  `json:"retention"`
		}
		if !decode(w, r, &payload) {
			return
		}
		value, err := m.SetBackupSchedule(r.PathValue("id"), BackupSchedule{Enabled: payload.Enabled, IntervalHours: payload.IntervalHours, Retention: payload.Retention})
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/backups", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Backups(r.PathValue("id"))
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/files", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.ListFiles(r.PathValue("id"), r.URL.Query().Get("path"))
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/file", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.ReadInstanceFile(r.PathValue("id"), r.URL.Query().Get("path"))
		respond(w, value, err)
	})
	mux.HandleFunc("PUT /v1/instances/{id}/file", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Path     string `json:"path"`
			Content  string `json:"content"`
			Revision string `json:"revision"`
		}
		if !decodeFileWrite(w, r, &payload) {
			return
		}
		err := m.WriteInstanceFile(r.PathValue("id"), payload.Path, payload.Content, payload.Revision)
		respond(w, map[string]any{"success": err == nil}, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/players", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Players(r.Context(), r.PathValue("id"))
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/whitelist", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Whitelist(r.PathValue("id"))
		respond(w, value, err)
	})
	mux.HandleFunc("POST /v1/instances/{id}/whitelist", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Action string `json:"action"`
			Player string `json:"player,omitempty"`
		}
		if !decode(w, r, &payload) {
			return
		}
		err := m.WhitelistAction(r.PathValue("id"), payload.Action, payload.Player)
		respond(w, map[string]any{"success": err == nil}, err)
	})
	mux.HandleFunc("POST /v1/instances/{id}/locate", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Kind   string `json:"kind"`
			Target string `json:"target"`
		}
		if !decode(w, r, &payload) {
			return
		}
		value, err := m.Locate(r.Context(), r.PathValue("id"), payload.Kind, payload.Target)
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/gamerules/{name}", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Gamerule(r.Context(), r.PathValue("id"), r.PathValue("name"), nil)
		respond(w, value, err)
	})
	mux.HandleFunc("PUT /v1/instances/{id}/gamerules/{name}", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Value string `json:"value"`
		}
		if !decode(w, r, &payload) {
			return
		}
		value, err := m.Gamerule(r.Context(), r.PathValue("id"), r.PathValue("name"), &payload.Value)
		respond(w, value, err)
	})
}
