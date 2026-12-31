package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Exercise the real private listener, replacing only its socket with loopback.
// The browser keeps the same origin and profile through a CA and device change.
func TestBrowserPrivateHTTPS(t *testing.T) {
	if os.Getenv("NODEIRA_TEST_BROWSER_TLS") != "1" {
		t.Skip("enable the Chromium TLS rehearsal")
	}
	if os.Getenv("NODEIRA_TEST_DATABASE_URL") == "" {
		t.Fatal("set NODEIRA_TEST_DATABASE_URL")
	}
	db := isolatedPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	const addr = "100.97.88.55:8443"
	t.Setenv("NODEIRA_INDIVIDUAL_DEVICES", "1")
	home := t.TempDir()
	backup := &backupDownload{filepath.Join(home, "fixture.tar"), rand.Text() + rand.Text()}
	if err := os.WriteFile(backup.path, []byte("HTTPS download fixture"), 0600); err != nil {
		t.Fatal(err)
	}

	run := func(phase string) {
		t.Helper()
		root := t.TempDir()
		if err := provision(root, addr); err != nil {
			t.Fatal(err)
		}
		identity := filepath.Join(root, "identity")
		t.Setenv("NODEIRA_TLS_CERT", filepath.Join(identity, "sync.pem"))
		t.Setenv("NODEIRA_TLS_KEY", filepath.Join(identity, "sync.key"))
		api, err := remoteEndpoint(addr, db, backup)
		if err != nil {
			t.Fatal(err)
		}
		ln, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- api.Serve(tls.NewListener(ln, api.TLSConfig)) }()
		defer func() {
			api.Close()
			if err := <-done; !errors.Is(err, http.ErrServerClosed) {
				t.Error(err)
			}
		}()
		ca, err := os.ReadFile(filepath.Join(identity, "ca.pem"))
		if err != nil {
			t.Fatal(err)
		}
		id, token, err := issue(ctx, db, phase, false)
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(credentials{"https://" + addr, string(ca), token})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(home, phase+".json"), data, 0600); err != nil {
			t.Fatal(err)
		}
		report, err := checkListener(ctx, ln.Addr().String(), "100.97.88.55", filepath.Join(identity, "ca.pem"), os.Getenv("NODEIRA_TLS_CERT"))
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.CommandContext(ctx, "node", "ops/test-https.cjs", home, phase, ln.Addr().String(), report.CAHash)
		cmd.Env = append(os.Environ(), "NODEIRA_TEST_BACKUP="+backup.token)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s: %v\n%s", phase, err, out)
		} else {
			t.Log(string(out))
		}
		if err = manage(ctx, db, []string{"revoke", id}); err != nil {
			t.Fatal(err)
		}
	}
	// Verify the old credential never sent the draft, and the replacement
	// uploaded exactly one revision after reopening the same IndexedDB.
	for i, phase := range []string{"initial", "rotated"} {
		run(phase)
		var initial, queued int
		err := db.QueryRow(ctx, `SELECT
			count(*) FILTER (WHERE title='Before rotation'),
			count(*) FILTER (WHERE title='Across rotation')
			FROM (SELECT convert_from(payload,'UTF8')::jsonb #>> '{entry,editor,title}' AS title
				FROM nodeira_pilot.versions) v`).Scan(&initial, &queued)
		if err != nil || initial != 1 || queued != i {
			t.Fatalf("%s: initial revisions %d, queued revisions %d: %v", phase, initial, queued, err)
		}
	}
}
