package main

import (
	"context"
	"crypto/rand"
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

// Rehearse migration of the pre-account database and restoration of a draft
// with a different account active in between. Use only a disposable emulator.
func TestPhoneSwitch(t *testing.T) {
	if os.Getenv("NODEIRA_TEST_SWITCH") == "" {
		t.Skip("requires an old APK and empty Android emulator")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Minute)
	defer cancel()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	auth := &authService{}
	ts := httptest.NewTLSServer(server{db: db, remote: true, auth: auth})
	defer ts.Close()
	dir := t.TempDir()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ts.Certificate().Raw})
	for _, name := range []string{"Alpha", "Beta", "Return"} {
		user := name
		if name == "Return" {
			user = "Alpha"
		} else {
			if err := provisionAccount(ctx, db, user, []string{"create"}, passwordHash(passwordFixture)); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(ctx, `UPDATE nodeira_pilot.versions SET payload=convert_to(replace(convert_from(payload,'UTF8'),'Personal',$1::text),'UTF8')
            WHERE account_id=(SELECT id FROM nodeira_pilot.accounts WHERE username=$1)`, user); err != nil {
				t.Fatal(err)
			}
		}
		grant := "invite_" + rand.Text() + rand.Text()
		if _, err := db.Exec(ctx, `INSERT INTO nodeira_pilot.devices(account_id,label,kind,digest,expires_at,valid_until)
        SELECT id,$2,'native',$3,now()+interval '10 minutes',now()+interval '90 days' FROM nodeira_pilot.accounts WHERE username=$1`, user, name, digest(grant)); err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(credentials{ts.URL, string(ca), grant})
		if err := os.WriteFile(filepath.Join(dir, name+".json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.CommandContext(ctx, "python3", "-B", "-u", "../mobile/notes/test-switch.py", dir, strings.TrimPrefix(ts.URL, "https://127.0.0.1:"))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	var accounts string
	if err := db.QueryRow(ctx, `SELECT coalesce(string_agg(distinct username,','),'') FROM nodeira_pilot.versions v JOIN nodeira_pilot.accounts a ON a.id=v.account_id WHERE convert_from(payload,'UTF8') LIKE '%AlphaDraft%'`).Scan(&accounts); err != nil || accounts != "Alpha" {
		t.Fatal("draft ownership", accounts, err)
	}
}
