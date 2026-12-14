//go:build !linux

package instance

import (
	"errors"
	"os"
	"os/exec"
)

func directoryLock(*os.Root) (*os.File, error) {
	return nil, errors.New("native Java management requires Linux")
}
func prepare(*exec.Cmd)        {}
func terminateGroup(*exec.Cmd) {}
func killGroup(*exec.Cmd)      {}
