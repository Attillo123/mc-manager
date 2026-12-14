package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCLI(t *testing.T) {
	for _, tc := range []struct {
		name        string
		args        []string
		status      int
		body        string
		exit, calls int
		path        string
	}{
		{"health", []string{"health"}, 200, `{"service":"mc-runtime","capabilities":["health"]}`, 0, 2, "/runtime/health"},
		{"players", []string{"players", "7"}, 200, `{"players":[],"refreshed":false}`, 0, 2, "/servers/7/players"},
		{"confirmed kick", []string{"kick", "7", "Steve", "--confirm"}, 200, `{"success":true}`, 0, 2, "/servers/7/players/Steve/kick"},
		{"confirmation required", []string{"kick", "7", "Steve"}, 200, `{}`, 2, 0, ""},
		{"invalid name", []string{"kick", "7", "Steve\nstop", "--confirm"}, 200, `{}`, 2, 0, ""},
		{"invalid ID", []string{"players", "../7"}, 200, `{}`, 2, 0, ""},
		{"backend denies viewer", []string{"kick", "7", "Steve", "--confirm"}, 403, `{"detail":"private"}`, 3, 2, "/servers/7/players/Steve/kick"},
		{"backend validation", []string{"kick", "7", "Steve", "--confirm"}, 422, `{"detail":"private"}`, 4, 2, "/servers/7/players/Steve/kick"},
		{"submission failed", []string{"kick", "7", "Steve", "--confirm"}, 200, `{"success":false}`, 4, 2, "/servers/7/players/Steve/kick"},
		{"invalid response", []string{"health"}, 200, `not JSON: private`, 1, 2, "/runtime/health"},
		{"runtime down", []string{"health"}, 502, `{"detail":"private"}`, 1, 2, "/runtime/health"},
		{"redirect refused", []string{"health"}, 302, `{}`, 1, 2, "/runtime/health"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.Header().Set("Content-Type", "application/json")
				if r.URL.Path == "/api/v1/auth/login" {
					var login map[string]string
					if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&login) != nil || login["username"] != "operator" || login["password"] != "private" {
						t.Error("invalid login")
					}
					http.SetCookie(w, &http.Cookie{Name: "mc_manager_session", Value: "private", Path: "/"})
					_, _ = w.Write([]byte(`{"user":{"role":"admin"}}`))
					return
				}
				cookie, err := r.Cookie("mc_manager_session")
				if err != nil || cookie.Value != "private" {
					t.Error("session missing")
				}
				if r.URL.Path != "/api/v1"+tc.path {
					t.Errorf("unexpected path: %s", r.URL.Path)
				}
				if (tc.args[0] == "kick") != (r.Method == "POST") {
					t.Error("unexpected method")
				}
				if tc.status == 302 {
					w.Header().Set("Location", "/must-not-follow")
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			env := map[string]string{"MC_MANAGER_URL": server.URL, "MC_MANAGER_USERNAME": "operator", "MC_MANAGER_PASSWORD": "private"}
			var output bytes.Buffer
			exit := run(tc.args, func(k string) string { return env[k] }, &output)
			if exit != tc.exit || calls != tc.calls {
				t.Fatalf("exit=%d, calls=%d, output=%s", exit, calls, output.String())
			}
			var response result
			if json.Unmarshal(output.Bytes(), &response) != nil || response.SchemaVersion != 1 || response.OK != (exit == 0) || strings.Contains(output.String(), "private") {
				t.Fatalf("invalid or sensitive output: %s", output.String())
			}
		})
	}
}

func TestInvalidConfiguration(t *testing.T) {
	for _, address := range []string{"https://user:private@example.test", "file:///private", "https://example.test/?token=private", "https://example.test/api"} {
		var output bytes.Buffer
		if run([]string{"--url", address, "health"}, func(string) string { return "" }, &output) != 2 || strings.Contains(output.String(), "private") {
			t.Fatalf("unsafe configuration: %s", output.String())
		}
	}
}
