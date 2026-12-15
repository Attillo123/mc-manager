//go:build linux

package instance

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

var fixtureOnce sync.Once
var fixture []byte
var fixtureErr error

func fixtureJar(t *testing.T) []byte {
	t.Helper()
	fixtureOnce.Do(func() {
		dir, err := os.MkdirTemp("", "mc-fixture-")
		if err != nil {
			fixtureErr = err
			return
		}
		defer os.RemoveAll(dir)
		if data, err := exec.Command("javac", "-d", dir, "../../testdata/FixtureServer.java").CombinedOutput(); err != nil {
			fixtureErr = &Error{500, string(data)}
			return
		}
		name := filepath.Join(dir, "fixture.jar")
		if data, err := exec.Command("jar", "--create", "--file", name, "--main-class", "FixtureServer", "-C", dir, "FixtureServer.class").CombinedOutput(); err != nil {
			fixtureErr = &Error{500, string(data)}
			return
		}
		fixture, fixtureErr = os.ReadFile(name)
	})
	if fixtureErr != nil {
		t.Fatal(fixtureErr)
	}
	return fixture
}

func newFixture(t *testing.T) (*Manager, string) {
	t.Helper()
	dir := t.TempDir()
	instanceDir := filepath.Join(dir, "instances", "test")
	if err := os.MkdirAll(instanceDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(instanceDir, "server.jar"), fixtureJar(t), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(instanceDir, "eula.txt"), []byte("eula=true\n"), 0600); err != nil {
		t.Fatal(err)
	}
	java, err := exec.LookPath("java")
	if err != nil {
		t.Fatal("Linux tests require a JDK")
	}
	m, err := New(dir, java)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = m.Close() })
	if _, err = m.Register(Config{ID: "test", Name: "Test", Jar: "server.jar", MemoryMB: 256}); err != nil {
		t.Fatal(err)
	}
	return m, dir
}

func eventually(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition timed out")
}

func TestNativeLifecycleAndPersistence(t *testing.T) {
	m, dir := newFixture(t)
	if !filepath.IsAbs(m.root.Name()) {
		t.Fatal("data root must retain its absolute name")
	}
	if _, err := New(dir, m.java); err == nil {
		t.Fatal("duplicate owner accepted")
	}
	if _, err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { s, _ := m.Status("test"); return s.Ready })
	if _, err := m.Start("test"); err == nil {
		t.Fatal("duplicate start accepted")
	}
	if err := m.Command("test", "stop"); err == nil {
		t.Fatal("raw stop bypass accepted")
	}
	if _, err := m.Backup("test"); err == nil {
		t.Fatal("live backup accepted")
	}
	players, err := m.Players(context.Background(), "test")
	if err != nil || players.Online != 1 || players.Players[0] != "Steve" {
		t.Fatalf("players: %+v %v", players, err)
	}
	if err = m.Command("test", "say hello"); err != nil {
		t.Fatal(err)
	}
	status, err := m.Stop("test")
	if err != nil || status.State != "stopped" || status.PID != 0 || status.ExitCode == nil || *status.ExitCode != 0 {
		t.Fatalf("stop: %+v %v", status, err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "instances/test/checkpoint.txt")); err != nil || string(data) != "saved" {
		t.Fatal("stop was not saved")
	}
	if err = m.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(dir, m.java)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if status, err = reopened.Status("test"); err != nil || status.State != "stopped" {
		t.Fatalf("registration not persisted: %+v %v", status, err)
	}
}

func TestStopSerializesAndCleansDescendants(t *testing.T) {
	m, dir := newFixture(t)
	m.StopTimeout = 100 * time.Millisecond
	status, err := m.Start("test")
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Command("test", "child"); err != nil {
		t.Fatal(err)
	}
	childFile := filepath.Join(dir, "instances/test/child.pid")
	eventually(t, func() bool { _, err := os.Stat(childFile); return err == nil })
	if err = m.Command("test", "stall"); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		logs, _ := m.Logs("test", "", 0)
		for _, line := range logs.Lines {
			if line.Text == "stalled" {
				return true
			}
		}
		return false
	})
	finished := make(chan error, 1)
	go func() { _, err := m.Stop("test"); finished <- err }()
	eventually(t, func() bool { s, _ := m.Status("test"); return s.State == "stopping" })
	if _, err = m.Start("test"); err == nil {
		t.Fatal("start raced with stop")
	}
	if _, err = m.Backup("test"); err == nil {
		t.Fatal("backup raced with stop")
	}
	if err = <-finished; err != nil {
		t.Fatal(err)
	}
	if syscall.Kill(status.PID, 0) != syscall.ESRCH {
		t.Fatal("Java process remains")
	}
	data, _ := os.ReadFile(childFile)
	pid, _ := strconv.Atoi(string(data))
	eventually(t, func() bool {
		data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
		return os.IsNotExist(err) || strings.Contains(string(data), ") Z ")
	})
}

func TestBackupRestoreAndCrashRecovery(t *testing.T) {
	m, dir := newFixture(t)
	file := filepath.Join(dir, "instances/test/level.dat")
	if err := os.WriteFile(file, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	b, err := m.Backup("test")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = m.Restore("test", b.ID); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(file); string(data) != "original" {
		t.Fatal("restore did not replace snapshot")
	}
	// Simulate a crash after the old directory was moved but before commit.
	j := restoreJournal{ID: "test", Stage: nonce(), Previous: nonce()}
	data, _ := json.Marshal(j)
	if err = m.atomicFile("restore-test.json", data); err != nil {
		t.Fatal(err)
	}
	if err = m.root.Rename("instances/test", ".previous-"+j.Previous); err != nil {
		t.Fatal(err)
	}
	if err = m.root.Mkdir(".restore-"+j.Stage, 0700); err != nil {
		t.Fatal(err)
	}
	if err = m.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(dir, m.java)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if data, _ := os.ReadFile(file); string(data) != "original" {
		t.Fatal("crash rollback lost the original")
	}
	if _, err = os.Stat(filepath.Join(dir, "restore-test.json")); !os.IsNotExist(err) {
		t.Fatal("journal retained after recovery")
	}
}

func TestRegistrationRejectsSymlinksAndEula(t *testing.T) {
	m, dir := newFixture(t)
	if err := os.Symlink(t.TempDir(), filepath.Join(dir, "instances/escape")); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Register(Config{ID: "escape", Name: "Escape", Jar: "server.jar", MemoryMB: 256}); err == nil {
		t.Fatal("symlink instance registered")
	}
	if err := os.WriteFile(filepath.Join(dir, "instances/test/eula.txt"), []byte("eula=false"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start("test"); err == nil {
		t.Fatal("EULA bypass accepted")
	}
	if err := os.Remove(filepath.Join(dir, "instances/test/server.jar")); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "server.jar")
	if err := os.WriteFile(outside, fixtureJar(t), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "instances/test/server.jar")); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Backup("test"); err == nil {
		t.Fatal("linked JAR backed up")
	}
}

func TestCorruptBackupNeverReplacesInstance(t *testing.T) {
	m, dir := newFixture(t)
	marker := filepath.Join(dir, "instances/test/marker")
	if err := os.WriteFile(marker, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	b, err := m.Backup("test")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "backups/test", b.ID+".tar.gz"), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = m.Restore("test", b.ID); err == nil {
		t.Fatal("corrupt backup restored")
	}
	if data, _ := os.ReadFile(marker); string(data) != "original" {
		t.Fatal("original instance replaced on failure")
	}
}

func TestStdinBackpressureDoesNotBlockStop(t *testing.T) {
	m, _ := newFixture(t)
	m.StopTimeout = 100 * time.Millisecond
	if _, err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	if err := m.Command("test", "stall"); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		logs, _ := m.Logs("test", "", 0)
		for _, l := range logs.Lines {
			if l.Text == "stalled" {
				return true
			}
		}
		return false
	})
	finished := make(chan bool, 1)
	go func() {
		for range 128 {
			if m.Command("test", strings.Repeat("a", 512)) != nil {
				finished <- true
				return
			}
		}
		finished <- false
	}()
	select {
	case failed := <-finished:
		if !failed {
			t.Fatal("fixture did not fill stdin")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("stdin write blocked indefinitely")
	}
	if _, err := m.Stop("test"); err != nil {
		t.Fatal(err)
	}
}

func TestNaturalExitCleansInheritedPipes(t *testing.T) {
	m, dir := newFixture(t)
	if _, err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
	if err := m.Command("test", "child"); err != nil {
		t.Fatal(err)
	}
	childFile := filepath.Join(dir, "instances/test/child.pid")
	eventually(t, func() bool { _, err := os.Stat(childFile); return err == nil })
	if err := m.Command("test", "crash"); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		status, _ := m.Status("test")
		return status.State == "failed" && status.PID == 0 && status.ExitCode != nil && *status.ExitCode == 7
	})
	data, _ := os.ReadFile(childFile)
	pid, _ := strconv.Atoi(string(data))
	eventually(t, func() bool {
		data, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "stat"))
		return os.IsNotExist(err) || strings.Contains(string(data), ") Z ")
	})
}

func TestConsoleLifecycleAndCursor(t *testing.T) {
	m, _ := newFixture(t)
	read := func(cursor Logs, wait bool) ConsoleFrame {
		f, err := m.Console(context.Background(), "test", cursor.Epoch, cursor.Next, wait)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	initial := read(Logs{}, false)
	if initial.RSS != nil || initial.Players != nil || initial.CPU != nil {
		t.Fatal(initial)
	}
	if _, err := m.Restart("test"); err == nil {
		t.Fatal("restarted stopped instance")
	}
	first, err := m.Start("test")
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return read(Logs{}, false).Players != nil })
	frame := read(Logs{}, false)
	if !frame.Instance.Ready || frame.RSS == nil || *frame.RSS <= 0 || frame.Players.Online != 1 || frame.Players.Players[0] != "Steve" {
		t.Fatal(frame)
	}
	if err = m.Command("test", "say hello"); err != nil {
		t.Fatal(err)
	}
	next := read(frame.Logs, true)
	if len(next.Logs.Lines) != 1 || next.Logs.Lines[0].Text != "command: say hello" {
		t.Fatal(next)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = m.Console(ctx, "test", next.Logs.Epoch, next.Logs.Next, true); err != context.Canceled {
		t.Fatal(err)
	}
	eventually(t, func() bool { return read(next.Logs, false).CPU != nil })
	if out := read(next.Logs, false); len(out.Logs.Lines) != 0 {
		t.Fatal("duplicate sampling", out)
	}
	second, err := m.Restart("test")
	if err != nil || second.PID == first.PID {
		t.Fatal(second, err)
	}
	if _, err = m.Stop("test"); err != nil {
		t.Fatal(err)
	}
	stopped := read(Logs{Epoch: "old"}, true)
	if !stopped.Logs.Truncated || stopped.Instance.State != "stopped" || stopped.RSS != nil || stopped.CPU != nil || stopped.Players != nil {
		t.Fatal(stopped)
	}
}
