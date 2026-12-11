package instance

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var playerLine = regexp.MustCompile(`^(?:\[[0-9]{2}:[0-9]{2}:[0-9]{2}\] \[Server thread/INFO\]: |\[[0-9]{2}:[0-9]{2}:[0-9]{2} INFO\]: )(?:System chat: )?There are ([0-9]+) of a max of ([0-9]+) players online:\s*(.*)$`)
var playerName = regexp.MustCompile(`^[A-Za-z0-9_]{3,16}$`)

type Players struct {
	Players   []string `json:"players"`
	Online    int      `json:"online_count"`
	Max       int      `json:"max_players"`
	Refreshed bool     `json:"refreshed"`
}

func parsePlayers(line string) *Players {
	match := playerLine.FindStringSubmatch(line)
	if match == nil {
		return nil
	}
	count, err := strconv.Atoi(match[1])
	if err != nil {
		return nil
	}
	maximum, err := strconv.Atoi(match[2])
	if err != nil || count > maximum {
		return nil
	}
	result := &Players{Players: []string{}, Online: count, Max: maximum, Refreshed: true}
	seen := map[string]bool{}
	if strings.TrimSpace(match[3]) != "" {
		for _, name := range strings.Split(match[3], ",") {
			name = strings.TrimSpace(name)
			if !playerName.MatchString(name) || seen[name] {
				return nil
			}
			seen[name] = true
			result.Players = append(result.Players, name)
		}
	}
	if len(result.Players) != count {
		return nil
	}
	return result
}

func (m *Manager) Players(ctx context.Context, id string) (*Players, error) {
	i, err := m.operation(id)
	if err != nil {
		return nil, err
	}
	defer i.op.Unlock()
	baseline, _ := m.Logs(id, "", 0)
	if err = writeCommand(i, "list"); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		logs, err := m.Logs(id, baseline.Epoch, baseline.Next)
		if err != nil {
			return nil, err
		}
		if logs.Truncated {
			return nil, failure(502, "PLAYER_LOG_GAP")
		}
		for _, line := range logs.Lines {
			if result := parsePlayers(line.Text); result != nil {
				return result, nil
			}
		}
		baseline.Next = logs.Next
		if snapshot(i).State != "running" {
			return nil, failure(409, "NOT_RUNNING")
		}
		select {
		case <-ctx.Done():
			return nil, failure(504, "PLAYER_QUERY_UNCONFIRMED")
		case <-tick.C:
		}
	}
}
