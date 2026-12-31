package main

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"image"
	"image/draw"
	"image/png"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func testDevices(t *testing.T, db *pgxpool.Pool) {
	ctx := context.Background()
	s := server{db: db, remote: true, releases: releases{android: "314"}}
	if os.Getenv("NODEIRA_TEST_ANDROID") == "1" {
		t.Run("android", func(t *testing.T) {
			ts := httptest.NewTLSServer(s)
			defer ts.Close()
			_, grant, err := issue(ctx, db, "Test scan", true)
			if err != nil {
				t.Fatal(err)
			}
			ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: ts.Certificate().Raw})
			raw, err := json.Marshal(credentials{ts.URL, string(ca), grant})
			if err != nil {
				t.Fatal(err)
			}
			encoded, err := pairingPNG(raw)
			if err != nil {
				t.Fatal(err)
			}
			img, err := png.Decode(bytes.NewReader(encoded))
			if err != nil {
				t.Fatal(err)
			}
			gray := image.NewGray(img.Bounds())
			draw.Draw(gray, gray.Bounds(), img, image.Point{}, draw.Src)
			path := filepath.Join(t.TempDir(), "code.gray")
			if err = os.WriteFile(path, gray.Pix, 0600); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command("bash", "gradlew", "--offline", "--no-daemon", "--max-workers=1", "-Pkotlin.compiler.execution.strategy=in-process", ":notes:testDebugUnitTest", "--tests", "*.PairingTest", "--rerun")
			cmd.Dir = "../mobile"
			var pageID string
			if err = db.QueryRow(ctx, "SELECT id::text FROM nodeira_pilot.versions WHERE id<>vault AND NOT EXISTS (SELECT FROM nodeira_pilot.assets a WHERE a.id=versions.id) GROUP BY id HAVING count(*)>1 ORDER BY count(*) DESC LIMIT 1").Scan(&pageID); err != nil {
				t.Fatal(err)
			}
			cmd.Env = append(os.Environ(), "NODEIRA_TEST_QR="+path, "NODEIRA_TEST_PAGE="+pageID)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("%v %s", err, out)
			}
		})
	}
	call := func(path, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, strings.NewReader(`{"server":"","after":0,"changes":[]}`))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	id, grant, err := issue(ctx, db, "Phone", true)
	if err != nil {
		t.Fatal(err)
	}
	if response := call("/v3/sync", grant); response.Code != 401 || response.Header().Get("Nodeira-Android-Code") != "" {
		t.Fatal("unredeemed invitation accepted")
	}
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- call("/v3/enroll", grant) }()
	}
	a, b := <-results, <-results
	if a.Code != 200 {
		a, b = b, a
	}
	if a.Code != 200 || b.Code != 401 {
		t.Fatal("one-time grant", a.Code, b.Code)
	}
	var output struct{ Token string }
	if err = json.Unmarshal(a.Body.Bytes(), &output); err != nil {
		t.Fatal(err)
	}
	if response := call("/v3/sync", output.Token); response.Code != 200 || response.Header().Get("Nodeira-Android-Code") != "314" {
		t.Fatal("new device cannot sync")
	}
	_, desktop, err := issue(ctx, db, "Desktop", false)
	if err != nil {
		t.Fatal(err)
	}
	if err = manage(ctx, db, []string{"revoke", id}); err != nil {
		t.Fatal(err)
	}
	if call("/v3/sync", output.Token).Code != 401 || call("/v3/sync", desktop).Code != 200 {
		t.Fatal("revocation scope")
	}
	dead, expired, err := issue(ctx, db, "Expired", true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(ctx, "UPDATE nodeira_pilot.devices SET expires_at=now()-interval '1 minute' WHERE id=$1", dead); err != nil {
		t.Fatal(err)
	}
	if call("/v3/enroll", expired).Code != 401 {
		t.Fatal("expired invitation accepted")
	}
}
