package main

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Run only on an empty, disposable Android emulator. Keep the second batch
// unavailable until the script verifies the first SQLite checkpoint on disk.
func testPhone(t *testing.T, db *pgxpool.Pool) {
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	defer cancel()
	api := server{db: db, remote: true, releases: releases{android: "314"}}
	update := os.Getenv("NODEIRA_TEST_UPDATE") != ""
	var reads atomic.Int32
	ts := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !update && r.URL.Path == "/v3/sync" && reads.Add(1) > 1 {
			if _, err := os.Stat(filepath.Join(dir, "resume")); err != nil {
				os.WriteFile(filepath.Join(dir, "next"), nil, 0600)
				w.WriteHeader(503)
				return
			}
		}
		api.ServeHTTP(w, r)
	}))
	defer ts.Close()
	_, grant, err := issue(ctx, db, "Disposable emulator", true)
	if err != nil {
		t.Fatal(err)
	}
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ts.Certificate().Raw})
	data, err := json.Marshal(credentials{ts.URL, string(ca), grant})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "invite.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	port := strings.TrimPrefix(ts.URL, "https://127.0.0.1:")
	script := "../mobile/notes/test-sync.py"
	if update {
		script = "../mobile/notes/test-update.py"
	}
	cmd := exec.CommandContext(ctx, "python3", "-B", "-u", script, dir, port)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err = cmd.Run(); err != nil {
		t.Fatal(err)
	}
	if update {
		var saved, leaked bool
		var habits map[string]object
		err = db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM nodeira_pilot.versions
        WHERE convert_from(payload,'UTF8')::jsonb #>> '{entry,editor,title}'='AfterUpgrade'),
        EXISTS(SELECT 1 FROM nodeira_pilot.versions
        WHERE convert_from(payload,'UTF8')::jsonb #>> '{entry,editor,title}'='PhoneOnlyDraft')`).Scan(&saved, &leaked)
		if leaked {
			t.Fatal("offline recovery draft unexpectedly reached the server")
		}
		if err != nil || !saved {
			t.Fatal("updated production APK did not publish its note", err)
		}
		err = db.QueryRow(ctx, `SELECT convert_from(payload,'UTF8')::jsonb #>
            '{pluginSettings,nodeira-habits,checkboxes}' FROM nodeira_pilot.versions
            WHERE id=vault AND convert_from(payload,'UTF8')::jsonb ->> 'name'='Work'
            ORDER BY seq DESC LIMIT 1`).Scan(&habits)
		if err != nil || len(habits) != 10 || habits["walk"]["removed"] != true || habits["custom_8"]["label"] != "Habit 8" {
			t.Fatal("habit review was not preserved on server", err)
		}
		return
	}
	var body []byte
	if err = db.QueryRow(ctx, `SELECT a.content FROM nodeira_pilot.assets a JOIN nodeira_pilot.versions v USING(id)
    WHERE convert_from(v.payload,'UTF8')::jsonb #>> '{entry,file,name}'='AndroidOffline.md'`).Scan(&body); err != nil || string(body) != "# Android offline\r\n" {
		t.Fatal("missing uploaded Markdown", err)
	}
}
