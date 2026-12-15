package instance

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type ConsoleFrame struct {
	Instance Status   `json:"instance"`
	Logs     Logs     `json:"logs"`
	Players  *Players `json:"players"`
	CPU      *float64 `json:"cpu_percent"`
	RSS      *int64   `json:"rss_bytes"`
}

// Accessed under running.mu. All viewers share one sampling interval per JVM.
type consoleState struct {
	wake                        chan struct{}
	players                     *Players
	queried, refreshed, sampled time.Time
	ticks                       uint64
	cpu                         *float64
	rss                         *int64
}

func (i *running) changed() {
	if i.console.wake != nil {
		close(i.console.wake)
		i.console.wake = nil
	}
}

func (c *consoleState) sample(pid int, now time.Time) {
	if now.Sub(c.sampled) < time.Second {
		return
	}
	previous := c.sampled
	c.sampled, c.cpu, c.rss = now, nil, nil
	// Linux procfs exposes clock ticks in USER_HZ (100 on the supported Docker targets).
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return
	}
	fields := strings.Fields(string(data[strings.LastIndexByte(string(data), ')')+1:]))
	if len(fields) < 22 {
		return
	}
	user, e1 := strconv.ParseUint(fields[11], 10, 64)
	system, e2 := strconv.ParseUint(fields[12], 10, 64)
	pages, e3 := strconv.ParseInt(fields[21], 10, 64)
	if e3 == nil && pages > 0 {
		rss := pages * int64(os.Getpagesize())
		c.rss = &rss
	}
	if e1 != nil || e2 != nil {
		return
	}
	ticks := user + system
	if !previous.IsZero() && c.ticks <= ticks && now.Sub(previous) < 10*time.Second {
		percent := float64(ticks-c.ticks) / now.Sub(previous).Seconds()
		c.cpu = &percent
	}
	c.ticks = ticks
}

func (m *Manager) Console(ctx context.Context, id, epoch string, after uint64, wait bool) (ConsoleFrame, error) {
	i, err := m.get(id)
	if err != nil {
		return ConsoleFrame{}, err
	}
	i.mu.Lock()
	if wait && epoch == m.epoch && after == i.seq {
		if i.console.wake == nil {
			i.console.wake = make(chan struct{})
		}
		wake := i.console.wake
		i.mu.Unlock()
		select {
		case <-ctx.Done():
			return ConsoleFrame{}, ctx.Err()
		case <-wake:
		case <-time.After(2 * time.Second):
		}
		i.mu.Lock()
	}
	defer i.mu.Unlock()
	frame := ConsoleFrame{Instance: i.status, Logs: m.logsLocked(i, epoch, after)}
	c := &i.console
	now := time.Now()
	if i.status.PID > 0 {
		c.sample(i.status.PID, now)
		frame.CPU, frame.RSS = c.cpu, c.rss
	}
	if i.status.State == "running" && i.status.Ready && !i.status.RecoveryRequired {
		if now.Sub(c.refreshed) < 20*time.Second {
			frame.Players = c.players
		}
		// Never wait for a list response with the lifecycle lock held.
		if now.Sub(c.queried) >= 10*time.Second && now.Sub(c.refreshed) >= 10*time.Second && i.op.TryLock() {
			c.queried = now
			_ = writeStdin(i.stdin, "list")
			i.op.Unlock()
		}
	}
	return frame, nil
}
