package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"time"
)

type nativeCall struct {
	method, path string
	body         any
	follow       bool
}

const nativeUsage = "native list | register ID JAR MEMORY_MB [PORT] --confirm | port ID PORT --confirm | status/players/backups/logs ID [--follow for logs] | start/stop/backup ID --confirm | command ID TEXT --confirm | restore ID BACKUP_ID --confirm"

func nativeArgs(args []string) (nativeCall, error) {
	bad := errors.New(nativeUsage)
	call := nativeCall{method: "GET", path: "/runtime/instances"}
	if len(args) == 1 && args[0] == "list" {
		return call, nil
	}
	if len(args) < 2 || !regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,47}$`).MatchString(args[1]) {
		return call, bad
	}
	id := args[1]
	call.path += "/" + id
	if len(args) == 2 {
		switch args[0] {
		case "status":
			return call, nil
		case "logs", "players", "backups":
			call.path += "/" + args[0]
			return call, nil
		}
	}
	if len(args) == 3 && args[0] == "logs" && args[2] == "--follow" {
		call.path += "/logs"
		call.follow = true
		return call, nil
	}
	if args[len(args)-1] != "--confirm" {
		return call, bad
	}
	call.method = "POST"
	call.body = map[string]any{"confirm": true}
	if len(args) == 3 {
		switch args[0] {
		case "start", "stop":
			call.path += "/" + args[0]
			return call, nil
		case "backup":
			call.path += "/backups"
			return call, nil
		}
	}
	if len(args) == 4 {
		switch args[0] {
		case "port":
			port, err := strconv.Atoi(args[2])
			if err != nil || port < 25565 || port > 25664 {
				return call, bad
			}
			call.path += "/port"
			call.body = map[string]any{"confirm": true, "port": port}
			return call, nil
		case "command":
			call.path += "/command"
			call.body = map[string]any{"confirm": true, "command": args[2]}
			return call, nil
		case "restore":
			if !regexp.MustCompile(`^[a-f0-9]{32}$`).MatchString(args[2]) {
				return call, bad
			}
			call.path += "/restore"
			call.body = map[string]any{"confirm": true, "backup_id": args[2]}
			return call, nil
		}
	}
	if (len(args) == 5 || len(args) == 6) && args[0] == "register" {
		memory, err := strconv.Atoi(args[3])
		if err != nil || memory < 256 || memory > 16384 || !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.jar$`).MatchString(args[2]) {
			return call, bad
		}
		call.path = "/runtime/instances"
		body := map[string]any{"confirm": true, "id": id, "name": id, "jar": args[2], "memory_mb": memory}
		if len(args) == 6 {
			port, err := strconv.Atoi(args[4])
			if err != nil || port < 25565 || port > 25664 {
				return call, bad
			}
			body["port"] = port
		}
		call.body = body
		return call, nil
	}
	return call, bad
}

func followLogs(client *http.Client, address string, first []byte, out io.Writer) int {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	data := first
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		var logs struct {
			Epoch     string            `json:"epoch"`
			Next      uint64            `json:"next_cursor"`
			Lines     []json.RawMessage `json:"lines"`
			Truncated bool              `json:"truncated"`
		}
		if json.Unmarshal(data, &logs) != nil || logs.Epoch == "" {
			return fail(out, 1, "PROTOCOL", "Invalid log cursor response")
		}
		select {
		case <-ctx.Done():
			return 0
		case <-tick.C:
		}
		var status int
		var err error
		data, status, err = request(client, "GET", address+"?epoch="+url.QueryEscape(logs.Epoch)+"&after="+strconv.FormatUint(logs.Next, 10), nil)
		if status == 401 || status == 403 {
			return fail(out, 3, "AUTH", "Authentication or permission denied while following logs")
		}
		if status >= 400 && status < 500 {
			return fail(out, 4, "REJECTED", "Backend rejected the log request")
		}
		if err != nil || status != 200 {
			return fail(out, 1, "LOG_STREAM_ENDED", "Log request failed; reconnect explicitly")
		}
		if json.Unmarshal(data, &logs) != nil {
			return fail(out, 1, "PROTOCOL", "Invalid log response")
		}
		if len(logs.Lines) > 0 || logs.Truncated {
			_ = json.NewEncoder(out).Encode(result{SchemaVersion: 1, OK: true, Data: data})
		}
	}
}
