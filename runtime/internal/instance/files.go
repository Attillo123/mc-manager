package instance

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"unicode/utf8"
)

const maxEditableFileBytes = 1 << 20

type FileEntry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Directory  bool   `json:"directory"`
	Bytes      int64  `json:"bytes"`
	ModifiedAt string `json:"modified_at"`
}

type FileContent struct {
	Path       string `json:"path"`
	Content    string `json:"content"`
	Bytes      int64  `json:"bytes"`
	ModifiedAt string `json:"modified_at"`
	Revision   string `json:"revision"`
}

func cleanInstancePath(value string, allowRoot bool) (string, error) {
	if value == "" && allowRoot {
		return ".", nil
	}
	if value == "." && allowRoot {
		return value, nil
	}
	if strings.Contains(value, "\\") || !fs.ValidPath(value) || path.Clean(value) != value || len(value) > 512 {
		return "", failure(422, "INVALID_PATH")
	}
	return value, nil
}

func (m *Manager) instanceFiles(i *running) (*os.Root, error) {
	i.mu.Lock()
	config := i.status.Config
	i.mu.Unlock()
	return m.files(config)
}

func (m *Manager) ListFiles(id, requested string) ([]FileEntry, error) {
	dirPath, err := cleanInstancePath(requested, true)
	if err != nil {
		return nil, err
	}
	i, err := m.operation(id)
	if err != nil {
		return nil, err
	}
	defer i.op.Unlock()
	root, err := m.instanceFiles(i)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := root.Open(dirPath)
	if err != nil {
		return nil, failure(404, "PATH_NOT_FOUND")
	}
	defer dir.Close()
	info, err := dir.Stat()
	if err != nil || !info.IsDir() {
		return nil, failure(422, "NOT_DIRECTORY")
	}
	entries, err := dir.ReadDir(501)
	if err != nil {
		return nil, failure(422, "DIRECTORY_READ_FAILED")
	}
	if len(entries) > 500 {
		return nil, failure(413, "DIRECTORY_TOO_LARGE")
	}
	out := make([]FileEntry, 0, len(entries))
	for _, entry := range entries {
		info, statErr := entry.Info()
		if statErr != nil {
			continue
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			continue
		}
		name := entry.Name()
		itemPath := name
		if dirPath != "." {
			itemPath = dirPath + "/" + name
		}
		out = append(out, FileEntry{Name: name, Path: itemPath, Directory: info.IsDir(), Bytes: info.Size(), ModifiedAt: info.ModTime().UTC().Format("2006-01-02T15:04:05Z")})
	}
	sort.Slice(out, func(a, b int) bool {
		if out[a].Directory != out[b].Directory {
			return out[a].Directory
		}
		return strings.ToLower(out[a].Name) < strings.ToLower(out[b].Name)
	})
	return out, nil
}

func (m *Manager) ReadInstanceFile(id, requested string) (FileContent, error) {
	filePath, err := cleanInstancePath(requested, false)
	if err != nil {
		return FileContent{}, err
	}
	i, err := m.operation(id)
	if err != nil {
		return FileContent{}, err
	}
	defer i.op.Unlock()
	root, err := m.instanceFiles(i)
	if err != nil {
		return FileContent{}, err
	}
	defer root.Close()
	file, err := root.Open(filePath)
	if err != nil {
		return FileContent{}, failure(404, "FILE_NOT_FOUND")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return FileContent{}, failure(422, "NOT_REGULAR_FILE")
	}
	if info.Size() > maxEditableFileBytes {
		return FileContent{}, failure(413, "FILE_TOO_LARGE")
	}
	data, err := io.ReadAll(io.LimitReader(file, maxEditableFileBytes+1))
	if err != nil || len(data) > maxEditableFileBytes {
		return FileContent{}, failure(413, "FILE_TOO_LARGE")
	}
	if !utf8.Valid(data) || strings.ContainsRune(string(data), '\x00') {
		return FileContent{}, failure(415, "BINARY_FILE")
	}
	hash := sha256.Sum256(data)
	return FileContent{Path: filePath, Content: string(data), Bytes: int64(len(data)), ModifiedAt: info.ModTime().UTC().Format("2006-01-02T15:04:05Z"), Revision: hex.EncodeToString(hash[:])}, nil
}

func (m *Manager) WriteInstanceFile(id, requested, content, revision string) error {
	filePath, err := cleanInstancePath(requested, false)
	if err != nil {
		return err
	}
	base := strings.ToLower(path.Base(filePath))
	if strings.HasSuffix(base, ".jar") || base == "eula.txt" || strings.HasPrefix(base, ".mc-runtime-") {
		return failure(403, "PROTECTED_FILE")
	}
	if len(content) > maxEditableFileBytes {
		return failure(413, "FILE_TOO_LARGE")
	}
	if !utf8.ValidString(content) || strings.ContainsRune(content, '\x00') {
		return failure(415, "BINARY_FILE")
	}
	if len(revision) != 64 {
		return failure(422, "INVALID_REVISION")
	}
	i, err := m.operation(id)
	if err != nil {
		return err
	}
	defer i.op.Unlock()
	root, err := m.instanceFiles(i)
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Lstat(filePath)
	if err != nil {
		return failure(404, "FILE_NOT_FOUND")
	}
	if !info.Mode().IsRegular() {
		return failure(422, "NOT_REGULAR_FILE")
	}
	current, err := root.ReadFile(filePath)
	if err != nil {
		return failure(404, "FILE_NOT_FOUND")
	}
	currentHash := sha256.Sum256(current)
	if hex.EncodeToString(currentHash[:]) != revision {
		return failure(409, "FILE_CHANGED")
	}
	tmp := path.Dir(filePath) + "/.mc-runtime-edit-" + nonce()
	file, err := root.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, info.Mode().Perm()&0600)
	if err != nil {
		return failure(500, "FILE_WRITE_FAILED")
	}
	_, writeErr := file.Write([]byte(content))
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		_ = root.Remove(tmp)
		return failure(500, "FILE_WRITE_FAILED")
	}
	if err = root.Rename(tmp, filePath); err != nil {
		_ = root.Remove(tmp)
		return failure(500, "FILE_WRITE_FAILED")
	}
	return nil
}

func decodeFileWrite(w http.ResponseWriter, r *http.Request, out any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxEditableFileBytes+8192))
	decoder.DisallowUnknownFields()
	if decoder.Decode(out) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		respond(w, nil, failure(422, "INVALID_REQUEST"))
		return false
	}
	return true
}
