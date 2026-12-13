package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type result struct {
	Implementation string `json:"implementation"`
	ReadyMS       int64  `json:"ready_ms"`
	StopMS        int64  `json:"stop_ms"`
	LogLines      int    `json:"log_lines"`
	HelperStopped bool   `json:"helper_stopped"`
	HelperSeen    bool   `json:"helper_pid_seen"`
	Platform      string `json:"platform"`
}

func main() {
	java := flag.String("java", "java", "Java executable")
	classes := flag.String("classes", "", "compiled fixture class directory")
	flag.Parse()
	if *classes == "" {
		panic("--classes is required")
	}
	folder, err := os.MkdirTemp("", "mc-runtime-go-")
	if err != nil { panic(err) }
	defer os.RemoveAll(folder)
	marker := filepath.Join(folder, "helper-stopped")
	cmd := exec.Command(*java, "-cp", *classes, "FixtureServer", marker)
	configureProcess(cmd)
	pipe, err := cmd.StdoutPipe()
	if err != nil { panic(err) }
	cmd.Stderr = cmd.Stdout
	started := time.Now()
	if err = cmd.Start(); err != nil { panic(err) }
	ready := make(chan struct{})
	logs := 0
	helperSeen := false
	helperPID := 0
	go func() {
		scanner := bufio.NewScanner(pipe)
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "HELPER_PID=") {
				if pid, parseErr := strconv.Atoi(strings.TrimPrefix(line, "HELPER_PID=")); parseErr == nil {
					helperSeen = true
					helperPID = pid
				}
			}
			if line == "READY" { select { case <-ready: default: close(ready) } }
			logs++
		}
	}()
	select {
	case <-ready:
	case <-time.After(10 * time.Second):
		terminateProcess(cmd)
		panic("fixture did not become ready")
	}
	readyMS := time.Since(started).Milliseconds()
	time.Sleep(500 * time.Millisecond)
	stopStarted := time.Now()
	terminateProcess(cmd)
	_ = cmd.Wait()
	if platformName() != "linux" && helperPID > 0 {
		if helper, findErr := os.FindProcess(helperPID); findErr == nil { _ = helper.Kill() }
	}
	stopMS := time.Since(stopStarted).Milliseconds()
	time.Sleep(100 * time.Millisecond)
	_, markerErr := os.Stat(marker)
	data, _ := json.Marshal(result{Implementation: "go", ReadyMS: readyMS, StopMS: stopMS, LogLines: logs, HelperStopped: markerErr == nil, HelperSeen: helperSeen, Platform: platformName()})
	fmt.Println(string(data))
}
