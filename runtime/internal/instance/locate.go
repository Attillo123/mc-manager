package instance

import (
	"context"
	"regexp"
	"strings"
	"time"
)

type Location struct {
	Target      string `json:"target"`
	Status      string `json:"status"`
	Coordinates string `json:"coordinates"`
	Distance    string `json:"distance"`
}

var resourceID = regexp.MustCompile(`^[a-z0-9_.-]+:[a-z0-9_./-]+$`)
var locationReply = regexp.MustCompile(`^The nearest (\S+) is at \[(-?\d+), *(~|-?\d+), *(-?\d+)\] \((\d+) blocks? away\)$`)
var locationFailure = regexp.MustCompile(`^(?:Could not find a (?:structure|biome|point of interest) of type|There is no structure with type) "([^"]+)"(?: nearby| within a reasonable distance)?$`)

func parseLocation(line, target string) *Location {
	text := serverMessage(line)
	if m := locationReply.FindStringSubmatch(text); m != nil && m[1] == target {
		return &Location{target, "found", strings.Join(m[2:5], " "), m[5]}
	}
	if m := locationFailure.FindStringSubmatch(text); m != nil && m[1] == target {
		status := "not_found"
		if strings.HasPrefix(text, "There is no") {
			status = "invalid"
		}
		return &Location{Target: target, Status: status}
	}
	return nil
}

func (m *Manager) Locate(ctx context.Context, id, kind, target string) (Location, error) {
	if (kind != "biome" && kind != "structure" && kind != "poi") || len(target) > 256 || !resourceID.MatchString(target) {
		return Location{}, failure(422, "INVALID_LOCATION")
	}
	i, err := m.operation(id)
	if err != nil {
		return Location{}, err
	}
	defer i.op.Unlock()
	if snapshot(i).State != "running" {
		return Location{}, failure(409, "NOT_RUNNING")
	}
	base, err := m.Logs(id, "", 0)
	if err != nil {
		return Location{}, err
	}
	if err = writeCommand(i, "locate "+kind+" "+target); err != nil {
		return Location{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	tick := time.NewTicker(75 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return Location{Target: target, Status: "timeout"}, nil
		case <-tick.C:
			logs, e := m.Logs(id, base.Epoch, base.Next)
			if e != nil {
				return Location{}, e
			}
			if logs.Truncated {
				return Location{Target: target, Status: "log_gap"}, nil
			}
			for _, line := range logs.Lines {
				if result := parseLocation(line.Text, target); result != nil {
					return *result, nil
				}
			}
			base.Next = logs.Next
		}
	}
}
