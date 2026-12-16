package instance

import (
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const versionManifestURL = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json"

var javaVersion = regexp.MustCompile(`(?:version \"(?:1\.)?|openjdk )([0-9]+)`)
var versionID = regexp.MustCompile(`^[0-9]+\.[0-9]+(?:\.[0-9]+)?$`)

type GameVersion struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	URL  string `json:"url"`
	SHA1 string `json:"sha1"`
}
type InstallJob struct {
	ID         string    `json:"id"`
	InstanceID string    `json:"instance_id"`
	Version    string    `json:"version"`
	State      string    `json:"state"`
	Progress   int       `json:"progress"`
	Message    string    `json:"message"`
	Error      string    `json:"error,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
	Downloaded int64     `json:"downloaded_bytes"`
	Total      int64     `json:"total_bytes"`
	Speed      int64     `json:"bytes_per_second"`
}

func mojangRequest(ctx context.Context, rawURL string, limit int64) ([]byte, error) {
	body, err := mojangStream(ctx, rawURL, limit)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, failure(502, "DOWNLOAD_FAILED")
	}
	return data, nil
}

func mojangStream(ctx context.Context, rawURL string, limit int64) (io.ReadCloser, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme != "https" || (u.Hostname() != "piston-meta.mojang.com" && u.Hostname() != "piston-data.mojang.com" && u.Hostname() != "launcher.mojang.com") {
		return nil, failure(422, "UNTRUSTED_DOWNLOAD_URL")
	}
	client := &http.Client{Timeout: 4 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || (req.URL.Hostname() != "piston-meta.mojang.com" && req.URL.Hostname() != "piston-data.mojang.com" && req.URL.Hostname() != "launcher.mojang.com") || len(via) > 4 {
			return failure(422, "UNTRUSTED_DOWNLOAD_REDIRECT")
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, failure(502, "DOWNLOAD_FAILED")
	}
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limit {
		resp.Body.Close()
		return nil, failure(502, "DOWNLOAD_FAILED")
	}
	return resp.Body, nil
}

func (m *Manager) Versions(ctx context.Context) ([]GameVersion, error) {
	data, err := mojangRequest(ctx, versionManifestURL, 8<<20)
	if err != nil {
		return nil, err
	}
	var manifest struct {
		Versions []struct {
			ID   string `json:"id"`
			Type string `json:"type"`
			URL  string `json:"url"`
			SHA1 string `json:"sha1"`
		} `json:"versions"`
	}
	if json.Unmarshal(data, &manifest) != nil {
		return nil, failure(502, "VERSION_CATALOG_INVALID")
	}
	out := make([]GameVersion, 0, len(manifest.Versions))
	for _, v := range manifest.Versions {
		if v.Type == "release" && versionID.MatchString(v.ID) {
			out = append(out, GameVersion{v.ID, v.Type, v.URL, v.SHA1})
		}
	}
	return out, nil
}

func (m *Manager) Install(id, name, version string, memory int, eulaAccepted bool, requestedPort ...int) (InstallJob, error) {
	port := 0
	if len(requestedPort) > 0 {
		port = requestedPort[0]
	}
	if !identifier.MatchString(id) || strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 100 || !versionID.MatchString(version) || memory < 256 || memory > 16384 || (port != 0 && !validPort(port)) {
		return InstallJob{}, failure(422, "INVALID_INSTALL_REQUEST")
	}
	if !eulaAccepted {
		return InstallJob{}, failure(422, "EULA_ACCEPTANCE_REQUIRED")
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return InstallJob{}, failure(503, "SHUTTING_DOWN")
	}
	if port == 0 {
		port = m.nextPortLocked()
	}
	if !validPort(port) || m.portInUseLocked(port, "") {
		m.mu.Unlock()
		return InstallJob{}, failure(409, "PORT_UNAVAILABLE")
	}
	if m.items[id] != nil || m.installing[id] {
		m.mu.Unlock()
		return InstallJob{}, failure(409, "INSTANCE_EXISTS")
	}
	if len(m.items)+len(m.installing) >= 64 {
		m.mu.Unlock()
		return InstallJob{}, failure(409, "INSTANCE_LIMIT")
	}
	if _, err := m.root.Lstat("instances/" + id); err == nil {
		m.mu.Unlock()
		return InstallJob{}, failure(409, "INSTANCE_DIRECTORY_EXISTS")
	} else if !errors.Is(err, os.ErrNotExist) {
		m.mu.Unlock()
		return InstallJob{}, failure(500, "INSTANCE_DIRECTORY_CHECK_FAILED")
	}
	if err := m.root.Mkdir("instances/"+id, 0700); err != nil {
		m.mu.Unlock()
		return InstallJob{}, failure(409, "INSTANCE_DIRECTORY_EXISTS")
	}
	if err := m.root.WriteFile("instances/"+id+"/.mc-runtime-install", []byte("incomplete\n"), 0600); err != nil {
		_ = m.root.RemoveAll("instances/" + id)
		m.mu.Unlock()
		return InstallJob{}, failure(500, "INSTALL_MARKER_FAILED")
	}
	dir, err := m.root.Open("instances/" + id)
	if err != nil {
		_ = m.root.RemoveAll("instances/" + id)
		m.mu.Unlock()
		return InstallJob{}, failure(500, "INSTALL_MARKER_FAILED")
	}
	err = dir.Sync()
	_ = dir.Close()
	if err != nil {
		_ = m.root.RemoveAll("instances/" + id)
		m.mu.Unlock()
		return InstallJob{}, failure(500, "INSTALL_MARKER_FAILED")
	}
	job := &InstallJob{ID: nonce(), InstanceID: id, Version: version, State: "queued", Message: "等待安装", CreatedAt: time.Now().UTC()}
	m.installs[job.ID] = job
	if err = m.saveJobs(); err != nil {
		delete(m.installs, job.ID)
		_ = m.root.RemoveAll("instances/" + id)
		m.mu.Unlock()
		return InstallJob{}, failure(500, "INSTALL_HISTORY_WRITE_FAILED")
	}
	initial := *job
	m.installing[id] = true
	m.installPorts[id] = port
	m.installWG.Add(1)
	m.mu.Unlock()
	go func() {
		defer m.installWG.Done()
		m.install(job, name, memory, port)
	}()
	return initial, nil
}

type VersionCheck struct {
	ID        string `json:"id"`
	JavaMajor int    `json:"java_major"`
	Available []int  `json:"available_java"`
	Supported bool   `json:"supported"`
	Size      int64  `json:"size"`
	url, sha1 string
}

func (m *Manager) CheckVersion(ctx context.Context, version string) (VersionCheck, error) {
	var check VersionCheck
	if !versionID.MatchString(version) {
		return check, failure(422, "VERSION_NOT_AVAILABLE")
	}
	versions, err := m.Versions(ctx)
	if err != nil {
		return check, err
	}
	var chosen GameVersion
	for _, v := range versions {
		if v.ID == version {
			chosen = v
			break
		}
	}
	if chosen.ID == "" {
		return check, failure(422, "VERSION_NOT_AVAILABLE")
	}
	data, err := mojangRequest(ctx, chosen.URL, 8<<20)
	if err != nil {
		return check, err
	}
	hash := sha1.Sum(data)
	if !strings.EqualFold(hex.EncodeToString(hash[:]), chosen.SHA1) {
		return check, failure(502, "VERSION_METADATA_CHECKSUM_MISMATCH")
	}
	var metadata struct {
		ID          string `json:"id"`
		JavaVersion struct {
			Major int `json:"majorVersion"`
		} `json:"javaVersion"`
		Downloads struct {
			Server struct {
				URL  string `json:"url"`
				SHA1 string `json:"sha1"`
				Size int64  `json:"size"`
			} `json:"server"`
		} `json:"downloads"`
	}
	if json.Unmarshal(data, &metadata) != nil || metadata.ID != version || metadata.JavaVersion.Major <= 0 {
		return check, failure(502, "VERSION_METADATA_INVALID")
	}
	server := metadata.Downloads.Server
	if server.URL == "" {
		return check, failure(422, "SERVER_JAR_UNAVAILABLE")
	}
	if _, err = hex.DecodeString(server.SHA1); err != nil || len(server.SHA1) != 40 || server.Size <= 0 || server.Size > 512<<20 {
		return check, failure(502, "VERSION_METADATA_INVALID")
	}
	available := make([]int, 0, len(m.javaByMajor))
	for n := range m.javaByMajor {
		available = append(available, n)
	}
	sort.Ints(available)
	major := metadata.JavaVersion.Major
	return VersionCheck{ID: version, JavaMajor: major, Supported: m.javaByMajor[major] != "", Available: available, Size: server.Size, url: server.URL, sha1: server.SHA1}, nil
}

func (m *Manager) install(job *InstallJob, name string, memory, port int) {
	fail := func(code string) {
		_ = m.root.RemoveAll("instances/" + job.InstanceID)
		m.finishJob(job, code)
	}
	m.mu.Lock()
	job.State = "downloading"
	job.Message = "核对官方版本与 Java 环境"
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	check, err := m.CheckVersion(ctx, job.Version)
	if err != nil {
		fail(errorCode(err))
		return
	}
	if !check.Supported {
		fail("UNSUPPORTED_JAVA_VERSION")
		return
	}
	root, err := m.root.OpenRoot("instances/" + job.InstanceID)
	if err != nil {
		fail("INSTANCE_DIRECTORY_FAILED")
		return
	}
	defer root.Close()
	m.mu.Lock()
	job.Total = check.Size
	job.Message = "下载官方服务端"
	m.mu.Unlock()
	body, err := mojangStream(ctx, check.url, check.Size)
	if err != nil {
		fail(errorCode(err))
		return
	}
	err = downloadJar(root, body, check, func(n, speed int64) {
		m.mu.Lock()
		defer m.mu.Unlock()
		job.Downloaded = n
		job.Speed = speed
		job.Progress = int(n * 95 / check.Size)
	})
	body.Close()
	if err != nil {
		fail(errorCode(err))
		return
	}
	m.mu.Lock()
	job.State = "installing"
	job.Progress = 98
	job.Speed = 0
	job.Message = "校验通过，正在登记实例"
	m.mu.Unlock()
	if err = root.WriteFile("eula.txt", []byte("# Accepted through this panel by an administrator.\neula=true\n"), 0600); err != nil {
		fail("EULA_WRITE_FAILED")
		return
	}
	config := Config{ID: job.InstanceID, Name: name, Jar: "server.jar", MemoryMB: memory, Port: port, Version: job.Version, JavaMajor: check.JavaMajor}
	if err = config.validate(); err != nil {
		fail(errorCode(err))
		return
	}
	if _, err = syncServerPort(root, port); err != nil {
		fail(errorCode(err))
		return
	}
	m.mu.Lock()
	if m.items[config.ID] != nil || m.closed {
		m.mu.Unlock()
		fail("INSTANCE_REGISTRATION_FAILED")
		return
	}
	m.items[config.ID] = &running{status: Status{Config: config, State: "stopped"}}
	err = m.persist()
	if err != nil {
		delete(m.items, config.ID)
	}
	m.mu.Unlock()
	if err != nil {
		fail("INSTANCE_REGISTRATION_FAILED")
		return
	}
	_ = m.root.Remove("instances/" + config.ID + "/.mc-runtime-install")
	m.finishJob(job, "")
}

func downloadJar(root *os.Root, body io.Reader, check VersionCheck, report func(int64, int64)) error {
	const part = "server.jar.part"
	f, err := root.OpenFile(part, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return failure(500, "SERVER_JAR_WRITE_FAILED")
	}
	defer root.Remove(part)
	defer f.Close()
	h := sha1.New()
	reader := io.LimitReader(body, check.Size+1)
	buf := make([]byte, 64<<10)
	last := time.Now()
	var total, previous int64
	for {
		n, readErr := reader.Read(buf)
		total += int64(n)
		if total > check.Size {
			return failure(502, "SERVER_JAR_SIZE_MISMATCH")
		}
		if _, err = f.Write(buf[:n]); err != nil {
			return failure(500, "SERVER_JAR_WRITE_FAILED")
		}
		h.Write(buf[:n])
		if elapsed := time.Since(last); elapsed >= 250*time.Millisecond || total == check.Size && total != previous {
			report(total, int64(float64(total-previous)/elapsed.Seconds()))
			previous = total
			last = time.Now()
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return failure(502, "DOWNLOAD_FAILED")
		}
	}
	if total != check.Size {
		return failure(502, "SERVER_JAR_SIZE_MISMATCH")
	}
	if !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), check.sha1) {
		return failure(502, "SERVER_JAR_CHECKSUM_MISMATCH")
	}
	if f.Sync() != nil || f.Close() != nil || root.Rename(part, "server.jar") != nil {
		return failure(500, "SERVER_JAR_WRITE_FAILED")
	}
	return nil
}

func errorCode(err error) string {
	var known *Error
	if errors.As(err, &known) {
		return known.Code
	}
	return "INSTALL_FAILED"
}

func (m *Manager) InstallStatus(id string) (InstallJob, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	job := m.installs[id]
	if job == nil {
		return InstallJob{}, failure(404, "INSTALL_NOT_FOUND")
	}
	return *job, nil
}

func detectJavaMajor(java string) int {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	output, err := exec.CommandContext(ctx, java, "-version").CombinedOutput()
	if err != nil {
		return 0
	}
	match := javaVersion.FindSubmatch(bytes.ToLower(output))
	if len(match) < 2 {
		return 0
	}
	major := 0
	for _, c := range match[1] {
		if c < '0' || c > '9' {
			break
		}
		major = major*10 + int(c-'0')
	}
	return major
}

func (m *Manager) recoverIncompleteInstalls() error {
	if err := m.loadJobs(); err != nil {
		return err
	}
	instances, err := m.root.Open("instances")
	if err != nil {
		return err
	}
	entries, err := instances.ReadDir(-1)
	_ = instances.Close()
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.IsDir() || !identifier.MatchString(entry.Name()) {
			continue
		}
		dir, openErr := m.root.OpenRoot("instances/" + entry.Name())
		if openErr != nil {
			continue
		}
		_, markerErr := dir.Lstat(".mc-runtime-install")
		_ = dir.Close()
		if markerErr != nil {
			continue
		}
		if m.items[entry.Name()] == nil {
			if err = m.root.RemoveAll("instances/" + entry.Name()); err != nil {
				return err
			}
		} else {
			_ = m.root.Remove("instances/" + entry.Name() + "/.mc-runtime-install")
		}
	}
	return nil
}
