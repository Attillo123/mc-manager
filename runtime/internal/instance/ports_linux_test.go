//go:build linux

package instance

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Port operations never execute the JAR. Use a harmless executable for the
// Java version probe so these tests need neither a JDK nor a network.
func portManager(t *testing.T, dir string) *Manager {
	t.Helper()
	m, err := New(dir, "/bin/true")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if !m.closed {
			_ = m.Close()
		}
	})
	return m
}

func TestGamePortHTTPAndPersistence(t *testing.T) {
	dir := t.TempDir()
	m := portManager(t, dir)
	mux := http.NewServeMux()
	m.Routes(mux)
	post := func(path, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/v1/"+path, strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	for _, id := range []string{"one", "two"} {
		if err := m.root.Mkdir("instances/"+id, 0700); err != nil {
			t.Fatal(err)
		}
		if err := m.root.WriteFile("instances/"+id+"/server.jar", []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const one = `{"id":"one","jar":"server.jar","name":"One","memory_mb":1024,"confirm":true,`
	for _, v := range []string{"0", "null", "25564", "25665", "25565.0", `"25565"`} {
		post("instances", one+`"port":`+v+`}`, 422)
	}
	post("instances", one+`"port":25566}`, 200)
	post("instances", `{"id":"two","jar":"server.jar","name":"Two","memory_mb":1024,"confirm":true}`, 200)
	if got := m.List(); got[0].Port != 25566 || got[1].Port != 25565 {
		t.Fatal(got)
	}
	post("installs", `{"id":"three","name":"Three","version":"1.21","memory_mb":1024,"port":25566,"eula_accepted":true,"confirm":true}`, 409)
	const path = "instances/one/port"
	post(path, `{"port":25567}`, 422)
	post(path, `{"confirm":true}`, 422)
	post(path, `{"port":25565,"confirm":true}`, 409)
	m.installPorts["pending"] = 25567
	post(path, `{"port":25567,"confirm":true}`, 409)
	m.items["one"].status.State = "running"
	post(path, `{"port":25664,"confirm":true}`, 409)
	m.items["one"].status.State = "stopped"
	const file = "instances/one/server.properties"
	if err := m.root.WriteFile(file, []byte("# comment\r\nmotd=test\r\n server-port : 25566\r\n"), 0600); err != nil {
		t.Fatal(err)
	}
	var receipt struct {
		Success bool
		Data    Status
	}
	body := post(path, `{"port":25664,"confirm":true}`, 200)
	if json.Unmarshal([]byte(body), &receipt) != nil || !receipt.Success || receipt.Data.Port != 25664 {
		t.Fatal(body)
	}
	data, err := m.root.ReadFile(file)
	if err != nil || string(data) != "# comment\r\nmotd=test\r\nserver-port=25664\r\n" {
		t.Fatalf("%q %v", data, err)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	if got := portManager(t, dir).List(); got[0].Port != 25664 || got[1].Port != 25565 {
		t.Fatal(got)
	}
}

func TestGamePortConcurrentMigrationAndRollback(t *testing.T) {
	dir := t.TempDir()
	registry := filepath.Join(dir, "registry.json")
	if err := os.WriteFile(registry, []byte(`{"version":1,"instances":[{"id":"a","name":"a","memory_mb":512,"jar":"server.jar"},{"id":"b","name":"b","memory_mb":512,"jar":"server.jar","port":25565}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	m := portManager(t, dir)
	if got := m.List(); got[0].Port != 25566 || got[1].Port != 25565 {
		t.Fatal(got)
	}
	results := make(chan error, 2)
	for _, id := range []string{"a", "b"} {
		if err := m.root.Mkdir("instances/"+id, 0700); err != nil {
			t.Fatal(err)
		}
		go func() { _, err := m.SetPort(id, 25664); results <- err }()
	}
	_ = m.List()
	first, second := <-results, <-results
	if first == nil {
		first, second = second, first
	}
	if first == nil || errorCode(first) != "PORT_UNAVAILABLE" || second != nil {
		t.Fatalf("%v, %v", first, second)
	}
	if err := os.Remove(registry); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(registry, 0700); err != nil {
		t.Fatal(err)
	}
	for _, old := range m.List() {
		path := "instances/" + old.ID + "/server.properties"
		before, readErr := m.root.ReadFile(path)
		if _, err := m.SetPort(old.ID, 25660); err == nil {
			t.Fatal("expected registry failure")
		}
		after, err := m.root.ReadFile(path)
		if string(before) != string(after) || os.IsNotExist(err) != os.IsNotExist(readErr) {
			t.Fatalf("rollback: %q, %v", after, err)
		}
		if got, _ := m.Status(old.ID); got.Port != old.Port {
			t.Fatal(got)
		}
	}
}
