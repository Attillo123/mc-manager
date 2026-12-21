package instance

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type WhitelistEntry struct {
	UUID string `json:"uuid"`
	Name string `json:"name"`
}
type WhitelistState struct {
	Enabled *bool            `json:"enabled"`
	Entries []WhitelistEntry `json:"entries"`
	Source  string           `json:"source"`
}
type GameruleState struct {
	Name      string `json:"name"`
	Value     string `json:"value"`
	Refreshed bool   `json:"refreshed"`
}

var ruleName = regexp.MustCompile(`^(?:[a-z0-9_.-]+:)?[A-Za-z][A-Za-z0-9_]*$`)
var ruleValue = regexp.MustCompile(`^(?:true|false|-?[0-9]+(?:\.[0-9]+)?)$`)
var ruleReply = regexp.MustCompile(`^(?:Game rule |Gamerule )?([^ ]+) (?:is (currently|now|already) set to:?|=) (true|false|-?[0-9]+(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?)$`)

var serverPrefix = regexp.MustCompile(`^\[\d\d:\d\d:\d\d\] \[Server thread/INFO\]: `)

func serverMessage(text string) string {
	text = serverPrefix.ReplaceAllString(text, "")
	return strings.TrimPrefix(strings.TrimSpace(text), "System chat: ")
}

func ruleResult(text, name string, expected *string) string {
	match := ruleReply.FindStringSubmatch(serverMessage(text))
	if match == nil || (match[1] != name && match[1] != strings.TrimPrefix(name, "minecraft:")) {
		return ""
	}
	if match[2] != "" && (expected != nil) != (match[2] != "currently") {
		return ""
	}
	if expected != nil && match[3] != *expected {
		got, err := strconv.ParseFloat(match[3], 64)
		want, err2 := strconv.ParseFloat(*expected, 64)
		if err != nil || err2 != nil || got != want {
			return ""
		}
	}
	return match[3]
}

func (m *Manager) Whitelist(id string) (WhitelistState, error) {
	i, err := m.get(id)
	if err != nil {
		return WhitelistState{}, err
	}
	if !i.op.TryLock() {
		return WhitelistState{}, failure(409, "INSTANCE_BUSY")
	}
	defer i.op.Unlock()
	root, err := m.root.OpenRoot("instances/" + id)
	if err != nil {
		return WhitelistState{}, failure(422, "INSTANCE_DIRECTORY_REQUIRED")
	}
	defer root.Close()
	result := WhitelistState{Entries: []WhitelistEntry{}, Source: "whitelist.json"}
	if data, e := readOptional(root, "server.properties"); e == nil {
		for _, line := range strings.Split(string(data), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "white-list=") {
				value := strings.TrimSpace(strings.TrimPrefix(line, "white-list="))
				enabled := strings.EqualFold(value, "true")
				if value == "true" || value == "false" {
					result.Enabled = &enabled
				}
				break
			}
		}
	} else {
		return result, failure(422, "SERVER_PROPERTIES_UNREADABLE")
	}
	data, err := readOptional(root, "whitelist.json")
	if err != nil {
		return result, failure(422, "WHITELIST_UNREADABLE")
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return result, nil
	}
	if err = json.Unmarshal(data, &result.Entries); err != nil || result.Entries == nil {
		return WhitelistState{}, failure(502, "WHITELIST_INVALID")
	}
	if len(result.Entries) > 100000 {
		return WhitelistState{}, failure(502, "WHITELIST_INVALID")
	}
	seen := make(map[string]bool, len(result.Entries))
	for _, entry := range result.Entries {
		if !playerName.MatchString(entry.Name) || !regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`).MatchString(entry.UUID) || seen[strings.ToLower(entry.UUID)] {
			return WhitelistState{}, failure(502, "WHITELIST_INVALID")
		}
		seen[strings.ToLower(entry.UUID)] = true
	}
	return result, nil
}
func readOptional(root *os.Root, name string) ([]byte, error) {
	f, e := root.Open(name)
	if e != nil {
		if errors.Is(e, os.ErrNotExist) {
			return []byte(""), nil
		}
		return nil, e
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, 1<<20))
}
func (m *Manager) Gamerule(ctx context.Context, id, name string, value *string) (GameruleState, error) {
	if len(name) > 128 || !ruleName.MatchString(name) {
		return GameruleState{}, failure(422, "INVALID_GAMERULE")
	}
	i, err := m.operation(id)
	if err != nil {
		return GameruleState{}, err
	}
	defer i.op.Unlock()
	if snapshot(i).State != "running" {
		return GameruleState{}, failure(409, "NOT_RUNNING")
	}
	baseline, err := m.Logs(id, "", 0)
	if err != nil {
		return GameruleState{}, err
	}
	if value != nil {
		if len(*value) > 64 || !ruleValue.MatchString(*value) {
			return GameruleState{}, failure(422, "INVALID_GAMERULE_VALUE")
		}
		if err = writeCommand(i, "gamerule "+name+" "+*value); err != nil {
			return GameruleState{}, err
		}
	} else {
		if err = writeCommand(i, "gamerule "+name); err != nil {
			return GameruleState{}, err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for {
		logs, e := m.Logs(id, baseline.Epoch, baseline.Next)
		if e != nil {
			return GameruleState{}, e
		}
		if logs.Truncated {
			return GameruleState{}, failure(502, "GAMERULE_LOG_GAP")
		}
		for _, line := range logs.Lines {
			if result := ruleResult(line.Text, name, value); result != "" {
				return GameruleState{Name: name, Value: result, Refreshed: true}, nil
			}
		}
		baseline.Next = logs.Next
		select {
		case <-ctx.Done():
			return GameruleState{}, failure(504, "GAMERULE_QUERY_UNCONFIRMED")
		case <-tick.C:
		}
	}
}

func (m *Manager) WhitelistAction(id, action, player string) error {
	if action != "on" && action != "off" && action != "reload" && action != "add" && action != "remove" {
		return failure(422, "INVALID_WHITELIST_ACTION")
	}
	if (action == "add" || action == "remove") && !playerName.MatchString(player) {
		return failure(422, "INVALID_PLAYER_NAME")
	}
	i, err := m.operation(id)
	if err != nil {
		return err
	}
	defer i.op.Unlock()
	if snapshot(i).State != "running" {
		return failure(409, "NOT_RUNNING")
	}
	command := "whitelist " + action
	if player != "" {
		command += " " + player
	}
	return writeCommand(i, command)
}
