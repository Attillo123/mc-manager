package instance

import (
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestJarPublicationRequiresSizeAndDigest(t *testing.T) {
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	check := VersionCheck{Size: 3, sha1: "a9993e364706816aba3e25717850c26c9cd0d89d"}
	var bytes int64
	for _, data := range []string{"ab", "abcd", "bad", "abc"} {
		err = downloadJar(root, strings.NewReader(data), check, func(n, _ int64) { bytes = n })
		if (data == "abc") != (err == nil) {
			t.Fatalf("input %q: %v", data, err)
		}
		if _, err = root.Stat("server.jar.part"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("temporary jar left behind")
		}
		if _, err = root.Stat("server.jar"); (err == nil) != (data == "abc") {
			t.Fatal("incorrect publication")
		}
	}
	if bytes != 3 {
		t.Fatal(bytes)
	}
}
func TestRecoverInstallHistory(t *testing.T) {
	m, dir := newFixture(t)
	if _, err := m.Install("test", "重复", "26.4", 2048, true); errorCode(err) != "INSTANCE_EXISTS" {
		t.Fatal(err)
	}
	if _, err := m.Install("new", "新建", "26.4", 2048, false); errorCode(err) != "EULA_ACCEPTANCE_REQUIRED" {
		t.Fatal(err)
	}
	if err := m.root.Mkdir("instances/lost", 0700); err != nil {
		t.Fatal(err)
	}
	if err := m.root.WriteFile("instances/lost/.mc-runtime-install", []byte("incomplete\n"), 0600); err != nil {
		t.Fatal(err)
	}
	m.installs["lost"] = &InstallJob{ID: "lost", InstanceID: "lost", State: "downloading"}
	m.installs["done"] = &InstallJob{ID: "done", InstanceID: "test", State: "installing"}
	if err := m.saveJobs(); err != nil {
		t.Fatal(err)
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	java, err := exec.LookPath("java")
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := New(dir, java)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if job, err := reopened.InstallStatus("lost"); err != nil || job.Error != "INSTALL_INTERRUPTED" {
		t.Fatal(job, err)
	}
	if job, err := reopened.InstallStatus("done"); err != nil || job.State != "completed" {
		t.Fatal(job, err)
	}
	if _, err := reopened.root.Stat("instances/lost"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("incomplete directory not removed")
	}
}
func TestJavaSelectionAtStart(t *testing.T) {
	m, _ := newFixture(t)
	m.items["test"].status.JavaMajor = 25
	m.javaByMajor = map[int]string{}
	if _, err := m.Start("test"); errorCode(err) != "UNSUPPORTED_JAVA_VERSION" {
		t.Fatal(err)
	}
	m.javaByMajor[25] = m.java
	m.java = "/no/default"
	if _, err := m.Start("test"); err != nil {
		t.Fatal(err)
	}
}
