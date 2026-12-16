package instance

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
)

const minGamePort, maxGamePort = 25565, 25664

func validPort(port int) bool { return port >= minGamePort && port <= maxGamePort }

func (m *Manager) portInUseLocked(port int, except string) bool {
	for id, item := range m.items {
		if id != except && item.status.Port == port {
			return true
		}
	}
	for id, reserved := range m.installPorts {
		if id != except && reserved == port {
			return true
		}
	}
	return false
}
func (m *Manager) nextPortLocked() int {
	for port := minGamePort; port <= maxGamePort; port++ {
		if !m.portInUseLocked(port, "") {
			return port
		}
	}
	return 0
}

func (m *Manager) SetPort(id string, port int) (Status, error) {
	if !validPort(port) {
		return Status{}, failure(422, "INVALID_PORT")
	}
	i, err := m.operation(id)
	if err != nil {
		return Status{}, err
	}
	defer i.op.Unlock()
	// As in List, acquire the registry lock before the instance lock. Keep
	// both until the new port is committed or rolled back.
	m.mu.Lock()
	defer m.mu.Unlock()
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.status.State != "stopped" || i.cmd != nil {
		return Status{}, failure(409, "INSTANCE_MUST_BE_STOPPED")
	}
	if m.portInUseLocked(port, id) {
		return Status{}, failure(409, "PORT_UNAVAILABLE")
	}
	dir := "instances/" + id
	info, err := m.root.Lstat(dir)
	if err != nil || !info.IsDir() {
		return Status{}, failure(422, "INSTANCE_DIRECTORY_REQUIRED")
	}
	root, err := m.root.OpenRoot(dir)
	if err != nil {
		return Status{}, failure(422, "INSTANCE_DIRECTORY_REQUIRED")
	}
	defer root.Close()
	undo, err := syncServerPort(root, port)
	if err != nil {
		return Status{}, err
	}
	previous := i.status.Port
	i.status.Port = port
	if err = m.persist(); err != nil {
		i.status.Port = previous
		registryErr := m.persist()
		if undo() != nil || registryErr != nil {
			return Status{}, failure(500, "PORT_UPDATE_RECOVERY_REQUIRED")
		}
		return Status{}, failure(500, "REGISTRY_WRITE_FAILED")
	}
	return i.status, nil
}

var portLine = regexp.MustCompile(`(?m)^[ \t\f]*server-port(?:[ \t\f:=][^\r\n]*)?$`)

func withServerPort(data []byte, port int) []byte {
	line := fmt.Sprintf("server-port=%d", port)
	newline := "\n"
	text := string(data)
	if strings.Contains(text, "\r\n") {
		newline = "\r\n"
	}
	// Match whole property lines without rewriting comments or other keys.
	lines := strings.Split(text, "\n")
	found := false
	for n, raw := range lines {
		key := strings.TrimSuffix(raw, "\r")
		if portLine.MatchString(key) {
			lines[n] = line + raw[len(key):]
			found = true
		}
	}
	if found {
		return []byte(strings.Join(lines, "\n"))
	}
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += newline
	}
	return []byte(text + line + newline)
}

// Return a rollback for callers that also need to commit the registry.
func syncServerPort(root *os.Root, port int) (func() error, error) {
	const name = "server.properties"
	info, err := root.Lstat(name)
	missing := errors.Is(err, os.ErrNotExist)
	var data []byte
	if !missing {
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			return nil, failure(422, "SERVER_PROPERTIES_UNREADABLE")
		}
		data, err = root.ReadFile(name)
		if err != nil {
			return nil, failure(422, "SERVER_PROPERTIES_UNREADABLE")
		}
	}
	updated := withServerPort(data, port)
	if bytes.Equal(data, updated) {
		return func() error { return nil }, nil
	}
	undo := func() error {
		if missing {
			return root.Remove(name)
		}
		return atomicFileAt(root, name, data)
	}
	if err = atomicFileAt(root, name, updated); err != nil {
		// Directory sync may fail after the rename has already succeeded.
		if current, readErr := root.ReadFile(name); readErr == nil && bytes.Equal(current, updated) && undo() != nil {
			return nil, failure(500, "PORT_UPDATE_RECOVERY_REQUIRED")
		}
		return nil, failure(500, "SERVER_PROPERTIES_WRITE_FAILED")
	}
	return undo, nil
}
