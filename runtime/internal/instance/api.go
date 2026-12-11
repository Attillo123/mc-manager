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

func (m *Manager) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/instances", func(w http.ResponseWriter, r *http.Request) { respond(w, m.List(), nil) })
	mux.HandleFunc("POST /v1/instances", func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Config
			Confirm bool `json:"confirm"`
		}
		if !decode(w, r, &payload) {
			return
		}
		if !payload.Confirm {
			respond(w, nil, failure(422, "CONFIRM_REQUIRED"))
			return
		}
		status, err := m.Register(payload.Config)
		respond(w, map[string]any{"success": err == nil, "data": status}, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}", func(w http.ResponseWriter, r *http.Request) {
		status, err := m.Status(r.PathValue("id"))
		respond(w, status, err)
	})
	for _, action := range []string{"start", "stop", "command", "backups", "restore"} {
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
	mux.HandleFunc("GET /v1/instances/{id}/backups", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Backups(r.PathValue("id"))
		respond(w, value, err)
	})
	mux.HandleFunc("GET /v1/instances/{id}/players", func(w http.ResponseWriter, r *http.Request) {
		value, err := m.Players(r.Context(), r.PathValue("id"))
		respond(w, value, err)
	})
}
