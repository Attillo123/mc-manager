package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNativeCLI(t *testing.T) {
	for _, tc := range []struct {
		args  []string
		path  string
		write bool
	}{
		{[]string{"list"}, "", false},
		{[]string{"register", "survival", "server.jar", "1024", "--confirm"}, "", true},
		{[]string{"status", "survival"}, "/survival", false},
		{[]string{"logs", "survival"}, "/survival/logs", false},
		{[]string{"players", "survival"}, "/survival/players", false},
		{[]string{"backups", "survival"}, "/survival/backups", false},
		{[]string{"start", "survival", "--confirm"}, "/survival/start", true},
		{[]string{"stop", "survival", "--confirm"}, "/survival/stop", true},
		{[]string{"backup", "survival", "--confirm"}, "/survival/backups", true},
		{[]string{"restore", "survival", strings.Repeat("a", 32), "--confirm"}, "/survival/restore", true},
		{[]string{"command", "survival", "say hello", "--confirm"}, "/survival/command", true},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				if r.URL.Path == "/api/v1/auth/login" {
					_, _ = w.Write([]byte(`{"user":{}}`))
					return
				}
				if r.URL.Path != "/api/v1/runtime/instances"+tc.path {
					t.Errorf("wrong path %s", r.URL.Path)
				}
				if (r.Method == "POST") != tc.write {
					t.Error("wrong method")
				}
				if tc.write {
					var payload map[string]any
					if json.NewDecoder(r.Body).Decode(&payload) != nil || payload["confirm"] != true {
						t.Error("missing explicit confirmation")
					}
				}
				_, _ = w.Write([]byte(`{"success":true}`))
			}))
			defer server.Close()
			var out bytes.Buffer
			env := func(key string) string {
				if key == "MC_MANAGER_URL" {
					return server.URL
				}
				return "operator"
			}
			if code := run(append([]string{"native"}, tc.args...), env, &out); code != 0 || calls != 2 {
				t.Fatalf("code=%d calls=%d %s", code, calls, out.String())
			}
		})
	}
}

func TestNativeUnconfirmedWritesNeverConnect(t *testing.T) {
	for _, args := range [][]string{{"start", "survival"}, {"stop", "survival"}, {"backup", "survival"}, {"register", "survival", "server.jar", "1024"}, {"restore", "survival", strings.Repeat("a", 32)}, {"command", "survival", "say hi"}, {"status", "../escape"}} {
		var out bytes.Buffer
		if code := run(append([]string{"native"}, args...), func(string) string { return "" }, &out); code != 2 {
			t.Fatalf("unsafe request: %v code=%d %s", args, code, out.String())
		}
	}
}

func TestFollowLogsPreservesFailureExitCodes(t *testing.T) {
	for _, tc := range []struct{ status, exit int }{{401, 3}, {404, 4}, {502, 1}} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(`{"code":"HTTP_ERROR"}`))
		}))
		var out bytes.Buffer
		if code := followLogs(server.Client(), server.URL, []byte(`{"epoch":"abc","next_cursor":5,"lines":[]}`), &out); code != tc.exit {
			t.Errorf("status=%d exit=%d %s", tc.status, code, out.String())
		}
		server.Close()
	}
}

func TestCLIReadsEscapedLogWindows(t *testing.T) {
	lines := make([]map[string]any, 256)
	for index := range lines {
		lines[index] = map[string]any{"seq": index + 1, "text": strings.Repeat("<", 2048)}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"epoch": "abc", "next_cursor": 256, "lines": lines})
	}))
	defer server.Close()
	data, status, err := request(server.Client(), "GET", server.URL, nil)
	if err != nil || status != 200 || len(data) < 3<<20 {
		t.Fatalf("full escaped log window rejected: bytes=%d status=%d error=%v", len(data), status, err)
	}
}
