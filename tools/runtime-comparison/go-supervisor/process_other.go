//go:build !linux

package main

import "os/exec"

func configureProcess(_ *exec.Cmd) {}
func terminateProcess(cmd *exec.Cmd) { _ = cmd.Process.Kill() }
func platformName() string { return "non-linux" }
