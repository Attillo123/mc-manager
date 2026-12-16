// Package instance supervises trusted Java servers in an operator-owned data root.
package instance

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

var identifier = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,47}$`)
var jarName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.jar$`)

type Error struct {
	Status int
	Code   string
}

func (e *Error) Error() string              { return e.Code }
func failure(status int, code string) error { return &Error{status, code} }

type Config struct {
	ID        string `json:"id"`
	JavaMajor int    `json:"java_major,omitempty"`
	Version   string `json:"version,omitempty"`
	Name      string `json:"name"`
	Jar       string `json:"jar"`
	MemoryMB  int    `json:"memory_mb"`
	Port      int    `json:"port"`
}

func (c Config) validate() error {
	if !identifier.MatchString(c.ID) || !jarName.MatchString(c.Jar) || strings.TrimSpace(c.Name) == "" || utf8.RuneCountInString(c.Name) > 100 || c.MemoryMB < 256 || c.MemoryMB > 16384 || !validPort(c.Port) {
		return failure(422, "INVALID_INSTANCE")
	}
	return nil
}

type Status struct {
	Config
	State            string `json:"state"`
	Ready            bool   `json:"ready"`
	PID              int    `json:"pid,omitempty"`
	ExitCode         *int   `json:"exit_code"`
	RecoveryRequired bool   `json:"recovery_required"`
}

type Log struct {
	Seq  uint64 `json:"seq"`
	Text string `json:"text"`
}
type Logs struct {
	Epoch     string `json:"epoch"`
	Next      uint64 `json:"next_cursor"`
	Truncated bool   `json:"truncated"`
	Lines     []Log  `json:"lines"`
}

type running struct {
	op      sync.Mutex // Serialize complete operations, including waiting for process exit.
	mu      sync.Mutex
	status  Status
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	done    chan struct{}
	seq     uint64
	logs    []Log
	console consoleState
}

type Manager struct {
	mu              sync.Mutex
	root            *os.Root
	java            string
	javaByMajor     map[int]string
	lock            *os.File
	epoch           string
	items           map[string]*running
	installs        map[string]*InstallJob
	installing      map[string]bool
	installPorts    map[string]int
	installWG       sync.WaitGroup
	closed          bool
	StopTimeout     time.Duration
	MaxBackupBytes  int64
	backupSchedules map[string]BackupSchedule
	schedulerCancel context.CancelFunc
	schedulerWG     sync.WaitGroup
}

func nonce() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func New(data, java string, extra ...string) (_ *Manager, err error) {
	if !filepath.IsAbs(data) || !filepath.IsAbs(java) {
		return nil, errors.New("data and Java paths must be absolute")
	}
	java, err = filepath.EvalSymlinks(java)
	if err != nil {
		return nil, errors.New("Java executable is unavailable")
	}
	info, err := os.Stat(java)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
		return nil, errors.New("Java must be an executable file")
	}
	if err = os.MkdirAll(data, 0700); err != nil {
		return nil, err
	}
	data, err = filepath.EvalSymlinks(data)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(data)
	if err != nil {
		return nil, err
	}
	m := &Manager{root: root, java: java, javaByMajor: make(map[int]string), epoch: nonce(), items: map[string]*running{}, installs: map[string]*InstallJob{}, installing: map[string]bool{}, installPorts: map[string]int{}, StopTimeout: 30 * time.Second, MaxBackupBytes: 10 << 30, backupSchedules: map[string]BackupSchedule{}}
	defer func() {
		if err != nil {
			_ = m.Close()
		}
	}()
	if major := detectJavaMajor(java); major > 0 {
		m.javaByMajor[major] = java
	}
	for _, path := range extra {
		if !filepath.IsAbs(path) {
			return nil, errors.New("additional Java path must be absolute")
		}
		major := detectJavaMajor(path)
		if major == 0 {
			return nil, errors.New("additional Java executable unavailable")
		}
		if m.javaByMajor[major] == "" {
			m.javaByMajor[major] = path
		}
	}
	if m.lock, err = directoryLock(root); err != nil {
		return nil, err
	}
	for _, dir := range []string{"instances", "backups"} {
		if err = root.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		if info, err = root.Lstat(dir); err != nil || !info.IsDir() {
			return nil, errors.New("data directories must not be symlinks")
		}
	}
	if err = m.recoverRestores(); err != nil {
		return nil, err
	}
	dataBytes, err := root.ReadFile("registry.json")
	if errors.Is(err, os.ErrNotExist) {
		if err = m.recoverIncompleteInstalls(); err != nil {
			return nil, err
		}
		if err = m.loadBackupSchedules(); err != nil {
			return nil, err
		}
		m.startBackupScheduler()
		return m, nil
	}
	if err != nil {
		return nil, err
	}
	var registry struct {
		Version   int      `json:"version"`
		Instances []Config `json:"instances"`
	}
	if err = json.Unmarshal(dataBytes, &registry); err != nil || registry.Version != 1 {
		return nil, errors.New("invalid registry")
	}
	// Reserve all explicit ports before assigning ports to legacy records.
	migrated := false
	for _, c := range registry.Instances {
		if c.Port == 0 {
			continue
		}
		if c.validate() != nil || m.items[c.ID] != nil || m.portInUseLocked(c.Port, "") {
			return nil, errors.New("invalid registry entry or duplicate port")
		}
		m.items[c.ID] = &running{status: Status{Config: c, State: "stopped"}}
	}
	for _, c := range registry.Instances {
		if c.Port != 0 {
			continue
		}
		c.Port = m.nextPortLocked()
		if c.validate() != nil || m.items[c.ID] != nil {
			return nil, errors.New("invalid registry entry")
		}
		m.items[c.ID] = &running{status: Status{Config: c, State: "stopped"}}
		migrated = true
	}
	if migrated {
		if err = m.persist(); err != nil {
			return nil, err
		}
	}
	// Recovery never guesses PIDs or auto-starts a previous process.
	if err = m.recoverIncompleteInstalls(); err != nil {
		return nil, err
	}
	if err = m.loadBackupSchedules(); err != nil {
		return nil, err
	}
	m.startBackupScheduler()
	return m, nil
}

func (m *Manager) persist() error {
	configs := []Config{}
	for _, item := range m.items {
		configs = append(configs, item.status.Config)
	}
	sort.Slice(configs, func(i, j int) bool { return configs[i].ID < configs[j].ID })
	data, _ := json.Marshal(struct {
		Version   int      `json:"version"`
		Instances []Config `json:"instances"`
	}{1, configs})
	return m.atomicFile("registry.json", data)
}

func (m *Manager) atomicFile(name string, data []byte) error {
	return atomicFileAt(m.root, name, data)
}

func atomicFileAt(root *os.Root, name string, data []byte) error {
	tmp := name + ".tmp-" + nonce()
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err = root.Rename(tmp, name); err != nil {
		return err
	}
	dir, err := root.Open(filepath.Dir(name))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (m *Manager) files(c Config) (*os.Root, error) {
	dir := "instances/" + c.ID
	info, err := m.root.Lstat(dir)
	if err != nil || !info.IsDir() {
		return nil, failure(422, "INSTANCE_DIRECTORY_REQUIRED")
	}
	r, err := m.root.OpenRoot(dir)
	if err != nil {
		return nil, failure(422, "INSTANCE_DIRECTORY_REQUIRED")
	}
	info, err = r.Lstat(c.Jar)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		r.Close()
		return nil, failure(422, "JAR_REQUIRED")
	}
	return r, nil
}

func (m *Manager) Register(c Config) (Status, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Status{}, failure(503, "SHUTTING_DOWN")
	}
	if c.Port == 0 {
		c.Port = m.nextPortLocked()
	}
	if err := c.validate(); err != nil {
		return Status{}, err
	}
	if m.portInUseLocked(c.Port, "") {
		return Status{}, failure(409, "PORT_UNAVAILABLE")
	}
	if m.items[c.ID] != nil || m.installing[c.ID] {
		return Status{}, failure(409, "INSTANCE_EXISTS")
	}
	if len(m.items)+len(m.installing) >= 64 {
		return Status{}, failure(409, "INSTANCE_LIMIT")
	}
	r, err := m.files(c)
	if err != nil {
		return Status{}, err
	}
	r.Close()
	i := &running{status: Status{Config: c, State: "stopped"}}
	m.items[c.ID] = i
	if err = m.persist(); err != nil {
		delete(m.items, c.ID)
		return Status{}, failure(500, "REGISTRY_WRITE_FAILED")
	}
	return i.status, nil
}

func (m *Manager) get(id string) (*running, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, failure(503, "SHUTTING_DOWN")
	}
	i := m.items[id]
	if i == nil {
		return nil, failure(404, "INSTANCE_NOT_FOUND")
	}
	return i, nil
}

func snapshot(i *running) Status { i.mu.Lock(); defer i.mu.Unlock(); return i.status }
func (m *Manager) Status(id string) (Status, error) {
	i, e := m.get(id)
	if e != nil {
		return Status{}, e
	}
	return snapshot(i), nil
}
func (m *Manager) List() []Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Status{}
	for _, i := range m.items {
		out = append(out, snapshot(i))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (m *Manager) operation(id string) (*running, error) {
	i, err := m.get(id)
	if err != nil {
		return nil, err
	}
	if !i.op.TryLock() {
		return nil, failure(409, "INSTANCE_BUSY")
	}
	// Close may have started between lookup and acquiring the operation lock.
	m.mu.Lock()
	closed := m.closed
	m.mu.Unlock()
	if closed {
		i.op.Unlock()
		return nil, failure(503, "SHUTTING_DOWN")
	}
	if snapshot(i).RecoveryRequired {
		i.op.Unlock()
		return nil, failure(409, "RESTORE_RECOVERY_REQUIRED")
	}
	return i, nil
}

func (m *Manager) Start(id string) (Status, error) {
	i, err := m.operation(id)
	if err != nil {
		return Status{}, err
	}
	defer i.op.Unlock()
	return m.start(i)
}

func (m *Manager) Restart(id string) (Status, error) {
	i, err := m.operation(id)
	if err != nil {
		return Status{}, err
	}
	defer i.op.Unlock()
	if snapshot(i).State != "running" {
		return Status{}, failure(409, "NOT_RUNNING")
	}
	if err = m.stop(i); err != nil {
		return snapshot(i), err
	}
	if _, err = m.get(id); err != nil {
		return snapshot(i), err
	}
	return m.start(i)
}

func (m *Manager) start(i *running) (Status, error) {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.cmd != nil {
		return Status{}, failure(409, "ALREADY_RUNNING")
	}
	r, err := m.files(i.status.Config)
	if err != nil {
		return Status{}, err
	}
	defer r.Close()
	info, err := r.Lstat("eula.txt")
	if err != nil || !info.Mode().IsRegular() {
		return Status{}, failure(422, "EULA_REQUIRED")
	}
	eula, err := r.ReadFile("eula.txt")
	if err != nil || !regexp.MustCompile(`(?m)^\s*eula=true\s*$`).Match(eula) {
		return Status{}, failure(422, "EULA_REQUIRED")
	}
	java := m.java
	if i.status.JavaMajor != 0 {
		java = m.javaByMajor[i.status.JavaMajor]
		if java == "" {
			return Status{}, failure(422, "UNSUPPORTED_JAVA_VERSION")
		}
	}
	if _, err = syncServerPort(r, i.status.Port); err != nil {
		return Status{}, err
	}
	cmd := exec.Command(java, "-Xms128M", fmt.Sprintf("-Xmx%dM", i.status.MemoryMB), "-jar", i.status.Jar, "nogui")
	// A descendant may inherit stdout/stderr after Java exits. Bound the pipe
	// drain so Wait can finish and the remaining process group can be killed.
	cmd.WaitDelay = 2 * time.Second
	cmd.Dir = r.Name()
	cmd.Env = []string{"LANG=C.UTF-8", "HOME=" + r.Name(), "PATH=/usr/bin:/bin"}
	prepare(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return Status{}, failure(500, "PROCESS_START_FAILED")
	}
	stdout, stderr := &logWriter{item: i}, &logWriter{item: i}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if err = cmd.Start(); err != nil {
		stdin.Close()
		return Status{}, fmt.Errorf("%w: %v (directory %s)", failure(500, "PROCESS_START_FAILED"), err, cmd.Dir)
	}
	i.cmd, i.stdin, i.done = cmd, stdin, make(chan struct{})
	i.status.State, i.status.PID, i.status.Ready, i.status.ExitCode = "running", cmd.Process.Pid, false, nil
	i.changed()
	i.console = consoleState{}
	go func() {
		err := cmd.Wait()
		stdout.flush()
		stderr.flush()
		// A trusted plugin may create descendants; clean the process group even if Java exited first.
		killGroup(cmd)
		i.mu.Lock()
		defer i.mu.Unlock()
		stdin.Close()
		code := cmd.ProcessState.ExitCode()
		i.status.ExitCode = &code
		i.status.State = "stopped"
		if err != nil {
			i.status.State = "failed"
		}
		i.status.PID, i.status.Ready, i.cmd, i.stdin = 0, false, nil, nil
		i.changed()
		close(i.done)
	}()
	return i.status, nil
}

func writeCommand(i *running, command string) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.cmd == nil || i.status.State != "running" {
		return failure(409, "NOT_RUNNING")
	}
	return writeStdin(i.stdin, command)
}

func writeStdin(stdin io.WriteCloser, command string) error {
	if file, ok := stdin.(*os.File); ok {
		_ = file.SetWriteDeadline(time.Now().Add(time.Second))
		defer file.SetWriteDeadline(time.Time{})
	}
	_, err := io.WriteString(stdin, command+"\n")
	if err != nil {
		return failure(502, "STDIN_FAILED")
	}
	return nil
}

func (m *Manager) Command(id, command string) error {
	if len(command) == 0 || len(command) > 512 || strings.TrimSpace(command) != command || strings.ContainsAny(command, "\r\n") {
		return failure(422, "INVALID_COMMAND")
	}
	for _, c := range command {
		if c < 32 || c == 127 {
			return failure(422, "INVALID_COMMAND")
		}
	}
	if strings.EqualFold(strings.Fields(command)[0], "stop") || strings.HasPrefix(command, "/") {
		return failure(422, "USE_LIFECYCLE_API")
	}
	i, err := m.operation(id)
	if err != nil {
		return err
	}
	defer i.op.Unlock()
	return writeCommand(i, command)
}

func (m *Manager) stop(i *running) error {
	i.mu.Lock()
	if i.cmd == nil {
		i.mu.Unlock()
		return nil
	}
	cmd, done := i.cmd, i.done
	i.status.State, i.status.Ready = "stopping", false
	i.changed()
	_ = writeStdin(i.stdin, "stop")
	i.mu.Unlock()
	select {
	case <-done:
		return nil
	case <-time.After(m.StopTimeout):
	}
	terminateGroup(cmd)
	select {
	case <-done:
		return nil
	case <-time.After(2 * time.Second):
	}
	killGroup(cmd)
	select {
	case <-done:
		return nil
	case <-time.After(3 * time.Second):
		return failure(504, "STOP_UNCONFIRMED")
	}
}

func (m *Manager) Stop(id string) (Status, error) {
	i, err := m.operation(id)
	if err != nil {
		return Status{}, err
	}
	defer i.op.Unlock()
	if err = m.stop(i); err != nil {
		return snapshot(i), err
	}
	return snapshot(i), nil
}

func (m *Manager) Close() error {
	if m.schedulerCancel != nil {
		m.schedulerCancel()
		m.schedulerWG.Wait()
	}
	m.mu.Lock()
	m.closed = true
	items := []*running{}
	for _, i := range m.items {
		items = append(items, i)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, i := range items {
		wg.Add(1)
		go func() { defer wg.Done(); i.op.Lock(); defer i.op.Unlock(); _ = m.stop(i) }()
	}
	wg.Wait()
	m.installWG.Wait()
	if m.lock != nil {
		m.lock.Close()
	}
	return m.root.Close()
}

type logWriter struct {
	mu      sync.Mutex
	item    *running
	pending string
}

func (w *logWriter) flush() {
	w.mu.Lock()
	pending := len(w.pending) > 0
	w.mu.Unlock()
	if pending {
		_, _ = w.Write([]byte("\n"))
	}
}

func (w *logWriter) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.pending += string(data)
	for len(w.pending) > 0 {
		end := strings.IndexByte(w.pending, '\n')
		if end < 0 && len(w.pending) < 2048 {
			break
		}
		skip := 1
		if end < 0 || end > 2048 {
			end, skip = 2048, 0
		}
		line := strings.Map(func(c rune) rune {
			if c < 32 || c == 127 {
				return ' '
			}
			return c
		}, strings.ToValidUTF8(strings.TrimSuffix(w.pending[:end], "\r"), "�"))
		w.pending = w.pending[end+skip:]
		w.item.mu.Lock()
		w.item.seq++
		w.item.logs = append(w.item.logs, Log{w.item.seq, line})
		if len(w.item.logs) > 256 {
			w.item.logs = w.item.logs[len(w.item.logs)-256:]
		}
		if w.item.status.State == "running" && strings.Contains(line, "]:") && strings.Contains(line, "Done (") && strings.Contains(line, "For help") {
			w.item.status.Ready = true
		}
		if strings.Contains(line, "players online:") {
			if players := parsePlayers(line); players != nil {
				w.item.console.players, w.item.console.refreshed = players, time.Now()
			}
		}
		w.item.changed()
		w.item.mu.Unlock()
	}
	return len(data), nil
}

func (m *Manager) Logs(id, epoch string, after uint64) (Logs, error) {
	i, err := m.get(id)
	if err != nil {
		return Logs{}, err
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	return m.logsLocked(i, epoch, after), nil
}
func (m *Manager) logsLocked(i *running, epoch string, after uint64) Logs {
	reset := epoch != "" && epoch != m.epoch || after > i.seq
	if reset {
		after = 0
	}
	out := Logs{Epoch: m.epoch, Next: i.seq, Truncated: reset, Lines: []Log{}}
	if len(i.logs) > 0 && after < i.logs[0].Seq-1 {
		out.Truncated = true
	}
	for _, line := range i.logs {
		if line.Seq > after {
			out.Lines = append(out.Lines, line)
		}
	}
	return out
}
