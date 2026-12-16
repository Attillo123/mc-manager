package instance

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"sort"
)

// Job fields and the index are protected by Manager.mu. Only persist on
// submission and completion. A restart never retries a download or registration.
func (m *Manager) InstallList() []InstallJob {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.jobsNewestFirst()
}
func (m *Manager) jobsNewestFirst() []InstallJob {
	out := make([]InstallJob, 0, len(m.installs))
	for _, job := range m.installs {
		out = append(out, *job)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}
func (m *Manager) saveJobs() error {
	jobs := m.jobsNewestFirst()
	kept := jobs[:0]
	finished := 0
	for _, job := range jobs {
		if job.State == "completed" || job.State == "failed" {
			finished++
			if finished > 50 {
				delete(m.installs, job.ID)
				continue
			}
		}
		kept = append(kept, job)
	}
	data, err := json.Marshal(kept)
	if err != nil {
		return err
	}
	return m.atomicFile("installs.json", data)
}
func (j *InstallJob) finish(code string) {
	j.Speed = 0
	j.Error = code
	if code != "" {
		j.State = "failed"
		j.Message = "安装失败"
		return
	}
	j.State = "completed"
	j.Message = "安装完成，实例已登记"
	j.Progress = 100
}
func (m *Manager) finishJob(job *InstallJob, code string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.installing, job.InstanceID)
	delete(m.installPorts, job.InstanceID)
	job.finish(code)
	if err := m.saveJobs(); err != nil {
		log.Print("failed to save install history")
	}
}
func (m *Manager) loadJobs() error {
	data, err := m.root.ReadFile("installs.json")
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var jobs []InstallJob
	if err = json.Unmarshal(data, &jobs); err != nil {
		return err
	}
	changed := false
	for _, job := range jobs {
		if job.State != "completed" && job.State != "failed" {
			changed = true
			if item := m.items[job.InstanceID]; item != nil && item.status.Version == job.Version {
				job.finish("")
			} else {
				job.finish("INSTALL_INTERRUPTED")
			}
		}
		m.installs[job.ID] = &job
	}
	if changed {
		return m.saveJobs()
	}
	return nil
}
