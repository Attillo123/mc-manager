package instance

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"
)

var backupID = regexp.MustCompile(`^[a-f0-9]{32}$`)

type Backup struct {
	ID        string    `json:"id"`
	SHA256    string    `json:"sha256"`
	Bytes     int64     `json:"bytes"`
	CreatedAt time.Time `json:"created_at"`
}

func (m *Manager) Backups(id string) ([]Backup, error) {
	if _, err := m.get(id); err != nil {
		return nil, err
	}
	entries, err := fs.ReadDir(m.root.FS(), "backups/"+id)
	if errors.Is(err, os.ErrNotExist) {
		return []Backup{}, nil
	}
	if err != nil {
		return nil, failure(500, "BACKUP_READ_FAILED")
	}
	out := []Backup{}
	for _, entry := range entries {
		name := strings.TrimSuffix(entry.Name(), ".json")
		if !backupID.MatchString(name) || entry.Name() != name+".json" {
			continue
		}
		data, err := m.root.ReadFile("backups/" + id + "/" + entry.Name())
		if err != nil {
			return nil, failure(500, "BACKUP_READ_FAILED")
		}
		var b Backup
		if json.Unmarshal(data, &b) != nil || b.ID != name {
			return nil, failure(500, "BACKUP_READ_FAILED")
		}
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out, nil
}

func offline(i *running) error {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.cmd != nil {
		return failure(409, "STOP_REQUIRED")
	}
	return nil
}

func (m *Manager) Backup(id string) (_ Backup, err error) {
	i, err := m.operation(id)
	if err != nil {
		return Backup{}, err
	}
	defer i.op.Unlock()
	return m.backupLocked(i)
}

func (m *Manager) backupLocked(i *running) (_ Backup, err error) {
	if err = offline(i); err != nil {
		return Backup{}, err
	}
	source, err := m.files(i.status.Config)
	if err != nil {
		return Backup{}, err
	}
	defer source.Close()
	dir := "backups/" + i.status.Config.ID
	if err = m.root.MkdirAll(dir, 0700); err != nil {
		return Backup{}, failure(500, "BACKUP_WRITE_FAILED")
	}
	b := Backup{ID: nonce(), CreatedAt: time.Now().UTC()}
	name := dir + "/" + b.ID + ".tar.gz"
	f, err := m.root.OpenFile(name+".part", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return Backup{}, failure(500, "BACKUP_WRITE_FAILED")
	}
	defer func() { f.Close(); m.root.Remove(name + ".part") }()
	hash := sha256.New()
	gz := gzip.NewWriter(io.MultiWriter(f, hash))
	archive := tar.NewWriter(gz)
	var total int64
	count := 0
	err = fs.WalkDir(source.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if name == "." {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return failure(422, "UNSAFE_INSTANCE_FILE")
		}
		count++
		if info.Size() < 0 || info.Size() > m.MaxBackupBytes-total || count > 100000 {
			return failure(413, "BACKUP_LIMIT")
		}
		total += info.Size()
		header, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		header.Name = name
		header.Mode &= 0777
		if err = archive.WriteHeader(header); err != nil {
			return err
		}
		if info.IsDir() {
			return nil
		}
		file, err := source.Open(name)
		if err != nil {
			return err
		}
		defer file.Close()
		_, err = io.CopyN(archive, file, info.Size())
		return err
	})
	closeTar, closeGzip := archive.Close(), gz.Close()
	if err != nil {
		return Backup{}, err
	}
	if closeTar != nil || closeGzip != nil || f.Sync() != nil {
		return Backup{}, failure(500, "BACKUP_WRITE_FAILED")
	}
	info, err := f.Stat()
	if err != nil {
		return Backup{}, err
	}
	b.Bytes = info.Size()
	b.SHA256 = hex.EncodeToString(hash.Sum(nil))
	if err = f.Close(); err != nil {
		return Backup{}, err
	}
	if err = m.root.Rename(name+".part", name); err != nil {
		return Backup{}, failure(500, "BACKUP_WRITE_FAILED")
	}
	data, _ := json.Marshal(b)
	if err = m.atomicFile(dir+"/"+b.ID+".json", data); err != nil {
		return Backup{}, failure(500, "BACKUP_WRITE_FAILED")
	}
	return b, nil
}

type restoreJournal struct {
	ID       string `json:"id"`
	Stage    string `json:"stage"`
	Previous string `json:"previous"`
}

func (m *Manager) recoverRestores() error {
	entries, err := fs.ReadDir(m.root.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), "restore-") || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		data, err := m.root.ReadFile(entry.Name())
		if err != nil {
			return err
		}
		var j restoreJournal
		if json.Unmarshal(data, &j) != nil || !identifier.MatchString(j.ID) || entry.Name() != "restore-"+j.ID+".json" || !backupID.MatchString(j.Stage) || !backupID.MatchString(j.Previous) {
			return errors.New("invalid restore recovery journal")
		}
		target, stage, previous := "instances/"+j.ID, ".restore-"+j.Stage, ".previous-"+j.Previous
		if _, err = m.root.Lstat(previous); err == nil {
			if err = m.root.RemoveAll(target); err != nil {
				return err
			}
			if err = m.root.Rename(previous, target); err != nil {
				return err
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err = m.root.RemoveAll(stage); err != nil {
			return err
		}
		for _, name := range []string{".", "instances"} {
			if err = m.syncDir(name); err != nil {
				return err
			}
		}
		if err = m.root.Remove(entry.Name()); err != nil {
			return err
		}
		if err = m.syncDir("."); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) Restore(id, backup string) error {
	if !backupID.MatchString(backup) {
		return failure(422, "INVALID_BACKUP")
	}
	i, err := m.operation(id)
	if err != nil {
		return err
	}
	defer i.op.Unlock()
	if err = offline(i); err != nil {
		return err
	}
	meta, err := m.root.ReadFile("backups/" + id + "/" + backup + ".json")
	if err != nil {
		return failure(404, "BACKUP_NOT_FOUND")
	}
	var b Backup
	if json.Unmarshal(meta, &b) != nil || b.ID != backup {
		return failure(422, "INVALID_BACKUP")
	}
	file, err := m.root.Open("backups/" + id + "/" + backup + ".tar.gz")
	if err != nil {
		return failure(404, "BACKUP_NOT_FOUND")
	}
	defer file.Close()
	hash := sha256.New()
	info, err := file.Stat()
	if err != nil || b.Bytes <= 0 || b.Bytes > 2*m.MaxBackupBytes+(128<<20) || info.Size() != b.Bytes {
		return failure(422, "INVALID_BACKUP")
	}
	if _, err = io.CopyN(hash, file, b.Bytes); err != nil {
		return failure(422, "INVALID_BACKUP")
	}
	if hex.EncodeToString(hash.Sum(nil)) != b.SHA256 {
		return failure(422, "BACKUP_CHECKSUM_MISMATCH")
	}
	if _, err = file.Seek(0, 0); err != nil {
		return err
	}
	j := restoreJournal{ID: id, Stage: nonce(), Previous: nonce()}
	stage, previous, target := ".restore-"+j.Stage, ".previous-"+j.Previous, "instances/"+id
	if err = m.root.Mkdir(stage, 0700); err != nil {
		return failure(500, "RESTORE_FAILED")
	}
	defer m.root.RemoveAll(stage)
	r, err := m.root.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer r.Close()
	if err = extract(r, file, m.MaxBackupBytes); err != nil {
		return err
	}
	info, err = r.Lstat(i.status.Jar)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return failure(422, "JAR_REQUIRED")
	}
	data, _ := json.Marshal(j)
	journal := "restore-" + id + ".json"
	if err = m.atomicFile(journal, data); err != nil {
		return failure(500, "RESTORE_FAILED")
	}
	i.mu.Lock()
	i.status.RecoveryRequired = true
	i.mu.Unlock()
	if err = m.root.Rename(target, previous); err != nil {
		return failure(500, "RESTORE_RECOVERY_REQUIRED")
	}
	if err = m.root.Rename(stage, target); err != nil {
		return failure(500, "RESTORE_RECOVERY_REQUIRED")
	}
	// Sync the directory renames before committing by deleting the recovery journal.
	dir, err := m.root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	if err = dir.Sync(); err != nil {
		return err
	}
	instances, err := m.root.Open("instances")
	if err != nil {
		return err
	}
	defer instances.Close()
	if err = instances.Sync(); err != nil {
		return err
	}
	if err = m.root.Remove(journal); err != nil {
		return failure(500, "RESTORE_RECOVERY_REQUIRED")
	}
	if err = dir.Sync(); err != nil {
		return err
	}
	_ = m.root.RemoveAll(previous)
	i.mu.Lock()
	i.status.State, i.status.ExitCode, i.status.RecoveryRequired = "stopped", nil, false
	i.mu.Unlock()
	return nil
}

func (m *Manager) syncDir(name string) error {
	dir, err := m.root.Open(name)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func extract(root *os.Root, input io.Reader, limit int64) error {
	gz, err := gzip.NewReader(input)
	if err != nil {
		return failure(422, "INVALID_BACKUP")
	}
	defer gz.Close()
	archive := tar.NewReader(gz)
	var total int64
	seen := map[string]bool{}
	for {
		h, err := archive.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return failure(422, "INVALID_BACKUP")
		}
		name := strings.TrimSuffix(h.Name, "/")
		if !fs.ValidPath(name) || path.Clean(name) != name || strings.Contains(name, "\\") || seen[name] || len(seen) > 100000 || h.Size < 0 {
			return failure(422, "UNSAFE_ARCHIVE")
		}
		seen[name] = true
		if h.Size > limit-total {
			return failure(413, "BACKUP_LIMIT")
		}
		total += h.Size
		if h.Typeflag == tar.TypeDir {
			if err = root.MkdirAll(name, 0700); err != nil {
				return failure(422, "UNSAFE_ARCHIVE")
			}
			continue
		}
		if h.Typeflag != tar.TypeReg {
			return failure(422, "UNSAFE_ARCHIVE")
		}
		if err = root.MkdirAll(path.Dir(name), 0700); err != nil {
			return failure(422, "UNSAFE_ARCHIVE")
		}
		file, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return failure(422, "UNSAFE_ARCHIVE")
		}
		_, copyErr := io.CopyN(file, archive, h.Size)
		syncErr := file.Sync()
		closeErr := file.Close()
		if copyErr != nil || syncErr != nil || closeErr != nil {
			return failure(422, "INVALID_BACKUP")
		}
	}
	// Read through the gzip trailer, validating its checksum before any directory swap.
	if n, err := io.Copy(io.Discard, io.LimitReader(gz, 1<<20)); err != nil || n == 1<<20 {
		return failure(422, "INVALID_BACKUP")
	}
	return fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			return nil
		}
		dir, err := root.Open(name)
		if err != nil {
			return err
		}
		defer dir.Close()
		return dir.Sync()
	})
}
