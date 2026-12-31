package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestBackupDownload(t *testing.T) {
	dir := t.TempDir()
	admin, device := rand.Text()+rand.Text(), rand.Text()+rand.Text()
	t.Setenv("NODEIRA_EXPORT_ROOT", dir)
	t.Setenv("NODEIRA_EXPORT_DB", "nodeira")
	t.Setenv("NODEIRA_SYNC_TOKEN", device)
	t.Setenv("NODEIRA_DOWNLOAD_TOKEN", device)
	if _, err := configuredBackup(); err == nil {
		t.Fatal("reused credential")
	}
	t.Setenv("NODEIRA_DOWNLOAD_TOKEN", admin)
	b, err := configuredBackup()
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewTLSServer(server{backup: b, remote: true})
	defer s.Close()
	call := func(method, token, byteRange string, status int, content string) {
		t.Helper()
		req, err := http.NewRequest(method, s.URL+"/v3/backup", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Range", byteRange)
		response, err := s.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		body, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != status || string(body) != content || response.Header.Get("Cache-Control") != "no-store" {
			t.Fatalf("unexpected response %d, error %v", response.StatusCode, err)
		}
		if status == 200 && response.Header.Get("Content-Disposition") != `attachment; filename="nodeira-backup.tar"` {
			t.Fatal("expected a download")
		}
	}
	call("GET", admin, "", 503, "")
	if err := os.WriteFile(filepath.Join(dir, "nodeira.tar"), []byte("verified"), 0640); err != nil {
		t.Fatal(err)
	}
	call("GET", "", "", 401, "")
	call("GET", device, "", 401, "")
	call("POST", admin, "", 405, "")
	call("GET", admin, "bytes=1-3", 416, "")
	call("HEAD", admin, "", 200, "")
	call("GET", admin, "", 200, "verified")
	t.Setenv("NODEIRA_EXPORT_DB", "../other")
	if _, err := configuredBackup(); err == nil {
		t.Fatal("invalid database name")
	}
}

func TestBrowserAndCommandLineBackup(t *testing.T) {
	root := t.TempDir()
	admin := rand.Text() + rand.Text()
	source := filepath.Join(root, "latest.tar")
	build := exec.Command("python3", "-c", `import hashlib, io, sys, tarfile
with tarfile.open(sys.argv[1],"w") as archive:
    data = b"database export"
    for name, value in (("sha256",hashlib.sha256(data).hexdigest().encode()+b"\n"),("sync.dump",data)):
        info = tarfile.TarInfo(name)
        info.size = len(value)
        archive.addfile(info,io.BytesIO(value))`, source)
	if err := build.Run(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(server{backup: &backupDownload{source, admin}})
	defer server.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	device := filepath.Join(root, "device.json")
	profile, _ := json.Marshal(credentials{URL: server.URL, CA: string(ca), Token: "unrelated"})
	if err := os.WriteFile(device, profile, 0600); err != nil {
		t.Fatal(err)
	}
	run := func(name string) error {
		cmd := exec.Command("python3", "-B", "ops/download.py", device, filepath.Join(root, name))
		cmd.Stdin = strings.NewReader(admin + "\n")
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}
	if err := run("copy.tar"); err != nil {
		t.Fatal(err)
	}
	if err := run("copy.tar"); err == nil {
		t.Fatal("overwrote existing file")
	}
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	data[bytes.Index(data, []byte("database export"))]++
	if err := os.WriteFile(source, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := run("bad.tar"); err == nil {
		t.Fatal("accepted damaged dump")
	}
	if _, err := os.Stat(filepath.Join(root, "bad.tar")); !os.IsNotExist(err) {
		t.Fatal("saved a damaged copy")
	}
	for _, origin := range []string{server.URL, "https://other.invalid"} {
		req, err := http.NewRequest("POST", server.URL+"/backups", strings.NewReader("token="+admin))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Origin", origin)
		response, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if origin == server.URL && response.StatusCode != 200 || origin != server.URL && response.StatusCode != 403 {
			t.Fatal(response.StatusCode)
		}
	}
}
