package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestHealthContract(t *testing.T) {
	for _, tc := range []struct {
		method, path, token string
		status              int
	}{
		{"GET", "/healthz", "", 200},
		{"GET", "/v1/health", "", 401},
		{"GET", "/v1/health", "Bearer wrong", 401},
		{"GET", "/v1/health", "Bearer test-secret", 200},
		{"POST", "/v1/health", "Bearer test-secret", 405},
		{"GET", "/v1/instances", "Bearer test-secret", 404},
	} {
		r := httptest.NewRequest(tc.method, tc.path, nil)
		r.Header.Set("Authorization", tc.token)
		w := httptest.NewRecorder()
		handler("test-secret").ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatalf("%s %s: got %d", tc.method, tc.path, w.Code)
		}
		if tc.path == "/v1/health" && tc.status == 200 {
			var health struct {
				Service, Status string
				Capabilities    []string
			}
			if json.Unmarshal(w.Body.Bytes(), &health) != nil || health.Service != "mc-runtime" || health.Status != "ok" || len(health.Capabilities) != 1 || health.Capabilities[0] != "health" {
				t.Fatalf("unexpected capability contract: %s", w.Body.String())
			}
		}
	}
}
