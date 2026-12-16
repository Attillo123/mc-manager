package instance

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sort"
	"time"
)

type BackupSchedule struct {
	Enabled       bool       `json:"enabled"`
	IntervalHours int        `json:"interval_hours"`
	Retention     int        `json:"retention"`
	LastRun       *time.Time `json:"last_run"`
	LastError     string     `json:"last_error,omitempty"`
	NextRun       *time.Time `json:"next_run"`
}

func (m *Manager) loadBackupSchedules() error {
	data, err := m.root.ReadFile("backup-schedules.json")
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var schedules map[string]BackupSchedule
	if json.Unmarshal(data, &schedules) != nil || schedules == nil {
		return errors.New("invalid backup schedules")
	}
	for id, schedule := range schedules {
		if !identifier.MatchString(id) || schedule.IntervalHours < 1 || schedule.IntervalHours > 720 || schedule.Retention < 1 || schedule.Retention > 100 {
			return errors.New("invalid backup schedule entry")
		}
	}
	m.backupSchedules = schedules
	return nil
}

func (m *Manager) saveBackupSchedulesLocked() error {
	data, err := json.Marshal(m.backupSchedules)
	if err != nil {
		return err
	}
	return m.atomicFile("backup-schedules.json", data)
}

func (m *Manager) BackupSchedule(id string) (BackupSchedule, error) {
	if _, err := m.get(id); err != nil {
		return BackupSchedule{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if schedule, ok := m.backupSchedules[id]; ok {
		return schedule, nil
	}
	return BackupSchedule{IntervalHours: 24, Retention: 7}, nil
}

func (m *Manager) SetBackupSchedule(id string, schedule BackupSchedule) (BackupSchedule, error) {
	if _, err := m.get(id); err != nil {
		return BackupSchedule{}, err
	}
	if schedule.IntervalHours < 1 || schedule.IntervalHours > 720 || schedule.Retention < 1 || schedule.Retention > 100 {
		return BackupSchedule{}, failure(422, "INVALID_BACKUP_SCHEDULE")
	}
	if schedule.LastRun != nil || schedule.LastError != "" {
		return BackupSchedule{}, failure(422, "INVALID_BACKUP_SCHEDULE")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return BackupSchedule{}, failure(503, "SHUTTING_DOWN")
	}
	previous, had := m.backupSchedules[id]
	schedule.LastRun = previous.LastRun
	schedule.LastError = previous.LastError
	if schedule.Enabled {
		next := time.Now().UTC().Add(time.Duration(schedule.IntervalHours) * time.Hour)
		schedule.NextRun = &next
	}
	m.backupSchedules[id] = schedule
	if err := m.saveBackupSchedulesLocked(); err != nil {
		if had {
			m.backupSchedules[id] = previous
		} else {
			delete(m.backupSchedules, id)
		}
		return BackupSchedule{}, failure(500, "BACKUP_SCHEDULE_WRITE_FAILED")
	}
	return schedule, nil
}

func (m *Manager) startBackupScheduler() {
	ctx, cancel := context.WithCancel(context.Background())
	m.schedulerCancel = cancel
	m.schedulerWG.Add(1)
	go func() {
		defer m.schedulerWG.Done()
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				m.runDueBackups(now.UTC())
			}
		}
	}()
}

func (m *Manager) runDueBackups(now time.Time) {
	m.mu.Lock()
	due := []string{}
	for id, schedule := range m.backupSchedules {
		if !schedule.Enabled {
			continue
		}
		if schedule.NextRun == nil || !now.Before(*schedule.NextRun) {
			due = append(due, id)
		}
	}
	m.mu.Unlock()
	for _, id := range due {
		m.runScheduledBackup(id, now)
	}
}

func (m *Manager) runScheduledBackup(id string, now time.Time) {
	m.mu.Lock()
	schedule, exists := m.backupSchedules[id]
	m.mu.Unlock()
	if !exists || !schedule.Enabled || schedule.NextRun != nil && now.Before(*schedule.NextRun) {
		return
	}
	i, err := m.operation(id)
	if err != nil {
		m.recordScheduleRun(id, time.Now().UTC(), err)
		return
	}
	wasRunning := snapshot(i).State == "running"
	if wasRunning {
		err = m.stop(i)
	}
	if err == nil {
		_, err = m.backupLocked(i)
	}
	if wasRunning {
		if _, startErr := m.start(i); err == nil {
			err = startErr
		}
	}
	if err == nil {
		m.pruneBackups(id)
	}
	i.op.Unlock()
	m.recordScheduleRun(id, time.Now().UTC(), err)
}

func (m *Manager) recordScheduleRun(id string, at time.Time, runErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	schedule, ok := m.backupSchedules[id]
	if !ok {
		return
	}
	schedule.LastRun = &at
	schedule.LastError = ""
	if schedule.Enabled {
		next := at.Add(time.Duration(schedule.IntervalHours) * time.Hour)
		schedule.NextRun = &next
	} else {
		schedule.NextRun = nil
	}
	if runErr != nil {
		schedule.LastError = runErr.Error()
	}
	m.backupSchedules[id] = schedule
	_ = m.saveBackupSchedulesLocked()
}

func (m *Manager) pruneBackups(id string) {
	backups, err := m.Backups(id)
	if err != nil {
		return
	}
	m.mu.Lock()
	schedule, ok := m.backupSchedules[id]
	m.mu.Unlock()
	if !ok || len(backups) <= schedule.Retention {
		return
	}
	sort.Slice(backups, func(i, j int) bool { return backups[i].CreatedAt.After(backups[j].CreatedAt) })
	for _, backup := range backups[schedule.Retention:] {
		_ = m.root.Remove("backups/" + id + "/" + backup.ID + ".tar.gz")
		_ = m.root.Remove("backups/" + id + "/" + backup.ID + ".json")
	}
}
