package instance

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"errors"
	"math"
	"os"
	"testing"
)

func tarBytes(t *testing.T, headers []*tar.Header) []byte {
	t.Helper()
	var out bytes.Buffer
	gz := gzip.NewWriter(&out)
	tw := tar.NewWriter(gz)
	for _, h := range headers {
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if h.Size > 0 {
			_, _ = tw.Write(bytes.Repeat([]byte{'x'}, int(h.Size)))
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestExtractRejectsUnsafeArchives(t *testing.T) {
	for _, tc := range []struct {
		name    string
		headers []*tar.Header
		limit   int64
	}{
		{"parent", []*tar.Header{{Name: "../escape", Typeflag: tar.TypeReg, Size: 1}}, 100},
		{"absolute", []*tar.Header{{Name: "/escape", Typeflag: tar.TypeReg, Size: 1}}, 100},
		{"backslash", []*tar.Header{{Name: `..\escape`, Typeflag: tar.TypeReg, Size: 1}}, 100},
		{"symlink", []*tar.Header{{Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/tmp"}}, 100},
		{"hardlink", []*tar.Header{{Name: "link", Typeflag: tar.TypeLink, Linkname: "other"}}, 100},
		{"duplicate", []*tar.Header{{Name: "file", Typeflag: tar.TypeReg}, {Name: "file", Typeflag: tar.TypeReg}}, 100},
		{"quota", []*tar.Header{{Name: "file", Typeflag: tar.TypeReg, Size: 101}}, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root, err := os.OpenRoot(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer root.Close()
			if extract(root, bytes.NewReader(tarBytes(t, tc.headers)), tc.limit) == nil {
				t.Fatal("unsafe archive accepted")
			}
		})
	}
}

func TestExtractVerifiesGzipTrailer(t *testing.T) {
	data := tarBytes(t, []*tar.Header{{Name: "world/level.dat", Typeflag: tar.TypeReg, Size: 10}})
	data[len(data)-8] ^= 0xff
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if extract(root, bytes.NewReader(data), 100) == nil {
		t.Fatal("corrupt trailer accepted")
	}
}

func TestArchiveQuotaCannotOverflow(t *testing.T) {
	var data bytes.Buffer
	gz := gzip.NewWriter(&data)
	tw := tar.NewWriter(gz)
	if err := tw.WriteHeader(&tar.Header{Name: "small", Typeflag: tar.TypeReg, Size: 1}); err != nil {
		t.Fatal(err)
	}
	_, _ = tw.Write([]byte("x"))
	if err := tw.WriteHeader(&tar.Header{Name: "huge", Typeflag: tar.TypeReg, Size: math.MaxInt64}); err != nil {
		t.Fatal(err)
	}
	_ = tw.Close()
	_ = gz.Close()
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	var quota *Error
	if err = extract(root, bytes.NewReader(data.Bytes()), 100); !errors.As(err, &quota) || quota.Status != 413 {
		t.Fatalf("quota bypass: %v", err)
	}
	if _, err = root.Stat("huge"); !os.IsNotExist(err) {
		t.Fatal("oversized entry was created")
	}
}

func TestParsePlayersRejectsChatAndInconsistentCounts(t *testing.T) {
	for _, line := range []string{
		"[12:00:00] [Server thread/INFO]: <Steve> There are 0 of a max of 20 players online:",
		"There are 0 of a max of 20 players online:",
		"[12:00:00] [Server thread/INFO]: There are 2 of a max of 20 players online: Steve",
		"[12:00:00] [Server thread/INFO]: There are 2 of a max of 20 players online: Steve, Steve",
	} {
		if parsePlayers(line) != nil {
			t.Fatalf("accepted %q", line)
		}
	}
	if players := parsePlayers("[12:00:00] [Server thread/INFO]: There are 0 of a max of 20 players online:"); players == nil || players.Online != 0 {
		t.Fatal("valid empty result rejected")
	}
}

func TestLogsAreBoundedAndEpochAware(t *testing.T) {
	i := &running{}
	writer := &logWriter{item: i}
	for range 400 {
		_, _ = writer.Write([]byte("line\x1b\n"))
	}
	m := &Manager{items: map[string]*running{"test": i}, epoch: "new"}
	logs, err := m.Logs("test", "old", 999)
	if err != nil || !logs.Truncated || len(logs.Lines) != 256 || logs.Next != 400 {
		t.Fatalf("unexpected logs: %+v %v", logs, err)
	}
	if logs.Lines[0].Text != "line " {
		t.Fatal("terminal control character retained")
	}
}
