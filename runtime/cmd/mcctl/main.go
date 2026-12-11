package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type failure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type result struct {
	SchemaVersion int             `json:"schema_version"`
	OK            bool            `json:"ok"`
	Data          json.RawMessage `json:"data,omitempty"`
	Error         *failure        `json:"error,omitempty"`
}

func fail(out io.Writer, exit int, code, message string) int {
	_ = json.NewEncoder(out).Encode(result{SchemaVersion: 1, Error: &failure{code, message}})
	return exit
}

func request(client *http.Client, method, address string, body any) ([]byte, int, error) {
	var input bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&input).Encode(body); err != nil {
			return nil, 0, err
		}
	}
	req, err := http.NewRequest(method, address, &input)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer res.Body.Close()
	// A bounded 256 x 2 KiB log window can expand to about 3 MiB when
	// JSON escapes HTML/control characters; keep a finite but sufficient cap.
	const maxResponse = 4 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponse+1))
	if err == nil && (len(data) > maxResponse || !json.Valid(data)) {
		err = io.ErrUnexpectedEOF
	}
	return data, res.StatusCode, err
}

func run(args []string, getenv func(string) string, out io.Writer) int {
	flags := flag.NewFlagSet("mcctl", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	base := flags.String("url", getenv("MC_MANAGER_URL"), "backend origin")
	if flags.Parse(args) != nil {
		return fail(out, 2, "USAGE", "mcctl [--url ORIGIN] health | players ID | kick ID PLAYER --confirm")
	}
	if *base == "" {
		*base = "http://127.0.0.1:8000"
	}
	u, err := url.Parse(*base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return fail(out, 2, "CONFIG", "URL must be an HTTP(S) origin without credentials, query or path")
	}
	args = flags.Args()
	method, path := "GET", "/runtime/health"
	var body any
	follow := false
	native := len(args) > 0 && args[0] == "native"
	if native {
		call, err := nativeArgs(args[1:])
		if err != nil {
			return fail(out, 2, "USAGE", nativeUsage)
		}
		method, path, body, follow = call.method, call.path, call.body, call.follow
	} else {
		switch {
		case len(args) == 1 && args[0] == "health":
		case len(args) == 2 && args[0] == "players":
			path = "/servers/" + url.PathEscape(args[1]) + "/players"
		case len(args) == 4 && args[0] == "kick" && args[3] == "--confirm":
			if !regexp.MustCompile(`^[A-Za-z0-9_]{3,16}$`).MatchString(args[2]) {
				return fail(out, 2, "USAGE", "PLAYER must be a Minecraft Java player name")
			}
			method, path = "POST", "/servers/"+url.PathEscape(args[1])+"/players/"+args[2]+"/kick"
		default:
			return fail(out, 2, "USAGE", "mcctl [--url ORIGIN] health | players ID | kick ID PLAYER --confirm")
		}
	}
	if !native && len(args) > 1 {
		if id, err := strconv.ParseInt(args[1], 10, 64); err != nil || id < 1 {
			return fail(out, 2, "USAGE", "ID must be a positive backend server ID")
		}
	}
	username, password := getenv("MC_MANAGER_USERNAME"), getenv("MC_MANAGER_PASSWORD")
	if username == "" || password == "" {
		return fail(out, 2, "CONFIG", "Set MC_MANAGER_USERNAME and MC_MANAGER_PASSWORD")
	}
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Timeout: 15 * time.Second, Jar: jar, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	baseURL := strings.TrimRight(*base, "/") + "/api/v1"
	_, status, err := request(client, "POST", baseURL+"/auth/login", map[string]string{"username": username, "password": password})
	if err != nil {
		return fail(out, 1, "CONNECTION", "Backend login failed or returned invalid JSON")
	}
	if status == 200 {
		client.Timeout = 120 * time.Second
		var data []byte
		data, status, err = request(client, method, baseURL+path, body)
		if err != nil {
			return fail(out, 1, "CONNECTION", "Backend request failed or returned invalid JSON; do not retry writes automatically")
		}
		if status == 200 {
			var operation struct {
				Success *bool `json:"success"`
			}
			if method == "POST" {
				if json.Unmarshal(data, &operation) != nil || operation.Success == nil || !*operation.Success {
					return fail(out, 4, "REJECTED", "Backend did not confirm command submission")
				}
			}
			_ = json.NewEncoder(out).Encode(result{SchemaVersion: 1, OK: true, Data: data})
			if follow {
				return followLogs(client, baseURL+path, data, out)
			}
			return 0
		}
	}
	if status == 401 || status == 403 {
		return fail(out, 3, "AUTH", "Authentication or permission denied; production requires HTTPS for session cookies")
	}
	if status >= 400 && status < 500 {
		return fail(out, 4, "REJECTED", "Backend rejected the request (HTTP "+strconv.Itoa(status)+")")
	}
	return fail(out, 1, "UPSTREAM", "Backend unavailable or unexpected response (HTTP "+strconv.Itoa(status)+")")
}

func main() { os.Exit(run(os.Args[1:], os.Getenv, os.Stdout)) }
