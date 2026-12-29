package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestRejectUnauthenticatedAndInvalid(t *testing.T) {
	s := server{token: rand.Text() + rand.Text()}
	for _, auth := range []bool{false, true} {
		r := httptest.NewRequest("POST", "/v3/sync", strings.NewReader("{"))
		expected := 401
		if auth {
			r.Header.Set("Authorization", "Bearer "+s.token)
			r.Header.Set("Nodeira-Revision", "0")
			expected = 400
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != expected {
			t.Fatalf("got %d", w.Code)
		}
	}
}

func isolatedPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("NODEIRA_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set NODEIRA_TEST_DATABASE_URL for isolated database test")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(ctx) })
	name := "test_" + rand.Text()
	ident := pgx.Identifier{name}.Sanitize()
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+ident); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(ctx, "DROP DATABASE "+ident); err != nil {
			t.Error(err)
		}
	})
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.Database = name
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

func TestReplicas(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if _, err := db.Exec(ctx, schema); err != nil {
		t.Fatal(err)
	}
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	s := server{db: db, token: rand.Text() + rand.Text(), releases: releases{desktop: "99.1.0"}}
	if err := upgrade(ctx, db); err != nil {
		t.Fatal("restart", err)
	}
	for _, path := range []string{"/healthz", "/readyz"} {
		w := httptest.NewRecorder()
		probes(s).ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != 204 {
			t.Fatalf("%s got %d", path, w.Code)
		}
		w = httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != 401 {
			t.Fatal("probe exposed on remote listener")
		}
	}
	ts := httptest.NewServer(probes(s))
	defer ts.Close()
	cmd := exec.Command("cargo", "test", "--offline", "--locked", "-p", "nodeira-desktop", "sync::tests::replicas", "--", "--ignored", "--exact")
	cmd.Dir = "../desktop-rs"
	cmd.Env = append(os.Environ(), "NODEIRA_TEST_DESKTOP_RELEASE=99.1.0", "NODEIRA_TEST_URL="+ts.URL, "NODEIRA_TEST_TOKEN="+s.token)
	out, err := cmd.CombinedOutput()
	if err != nil || !bytes.Contains(out, []byte("1 passed")) {
		t.Fatalf("%v %s", err, out)
	}

	if os.Getenv("NODEIRA_TEST_LARGE_ASSETS") == "1" {
		t.Run("parallelAssets", func(t *testing.T) { testParallelAssets(t, s) })
	}
	if os.Getenv("NODEIRA_TEST_EMULATOR") == "1" || os.Getenv("NODEIRA_TEST_UPDATE") != "" {
		// The paired JVM client checks the settings saved by the signed app.
		if !t.Run("phone", func(t *testing.T) { testPhone(t, db) }) {
			return
		}
	}
	t.Run("devices", func(t *testing.T) { testDevices(t, db) })
	var head int64
	var serverID string
	if err = db.QueryRow(ctx, "SELECT server_id::text,cursor FROM nodeira_pilot.feed").Scan(&serverID, &head); err != nil {
		t.Fatal(err)
	}
	responses := make(chan bool, 2)
	id := "545bac5a-bd6d-47e7-be43-b091c89a22a7"
	for _, name := range []string{"one", "two"} {
		go func() {
			data := []byte(`{"vault":"` + id + `","name":"` + name + `","folders":[],"icon":"star"}`)
			res, err := s.exchange(ctx, request{serverID, head, []change{{id, 0, data}}})
			if err != nil || len(res.Changes) != 1 || res.Changes[0].Rev != head+1 {
				t.Error("concurrent commit", err)
				responses <- false
				return
			}
			responses <- bytes.Equal(res.Changes[0].Data, data)
		}()
	}
	if <-responses == <-responses {
		t.Fatal("exactly one concurrent writer must succeed")
	}
	t.Run("folderReferences", func(t *testing.T) { testFolderReferences(t, s, serverID, head+1, id) })
	if _, err = db.Exec(ctx, "INSERT INTO nodeira_pilot.migrations(version) VALUES (999)"); err != nil {
		t.Fatal(err)
	}
	if err := upgrade(ctx, db); err == nil {
		t.Fatal("accepted future schema")
	}
	if _, err = db.Exec(ctx, "DELETE FROM nodeira_pilot.feed"); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	probes(s).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if w.Code != 503 {
		t.Fatal("ready without a feed")
	}
}

func TestLoopbackOnly(t *testing.T) {
	for _, addr := range []string{"0.0.0.0:17451", "[::]:17451", "127.0.0.1:0", "bad"} {
		t.Setenv("NODEIRA_LOCAL_ADDR", addr)
		if _, err := localAddress(); err == nil {
			t.Fatal(addr)
		}
	}
}

func TestAssetLimitBeforeReading(t *testing.T) {
	token := rand.Text() + rand.Text()
	s := server{token: token}
	request := httptest.NewRequest(http.MethodPut, "/v3/assets/11111111-1111-4111-8111-111111111111", strings.NewReader("unread"))
	request.ContentLength = maxAsset + 1
	request.Header.Set("Authorization", "Bearer "+token)
	response := httptest.NewRecorder()
	s.ServeHTTP(response, request)
	if response.Code != 413 {
		t.Fatalf("oversize got %d", response.Code)
	}
}

// Hold both slots at the first read, then race identical immutable uploads.
type gatedBody struct {
	io.Reader
	started chan<- struct{}
	resume  <-chan struct{}
}

func (b *gatedBody) Read(p []byte) (int, error) {
	if b.started != nil {
		b.started <- struct{}{}
		b.started = nil
		<-b.resume
	}
	return b.Reader.Read(p)
}

func testParallelAssets(t *testing.T, s server) {
	const id = "97dc52c9-9c8d-4fa9-8f63-9909df8b1210"
	const url = "/v3/assets/" + id
	call := func(method, path string, body io.Reader) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, body)
		if method == "PUT" {
			r.ContentLength = maxAsset
		}
		r.Header.Set("Authorization", "Bearer "+s.token)
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	payload := make([]byte, maxAsset)
	if _, err := rand.Read(payload); err != nil {
		t.Fatal(err)
	}
	started, resume := make(chan struct{}, 2), make(chan struct{})
	done := make(chan int, 2)
	for range 2 {
		go func() { done <- call("PUT", url, &gatedBody{bytes.NewReader(payload), started, resume}).Code }()
	}
	for range 2 {
		select {
		case <-started:
		case <-time.After(10 * time.Second):
			close(resume)
			t.Fatal("transfers did not start")
		}
	}
	if w := call("GET", url, nil); w.Code != 503 || w.Header().Get("Retry-After") == "" {
		t.Error("expected busy response", w.Code)
	}
	if w := call("POST", "/v3/sync", strings.NewReader("{}")); w.Code != 200 {
		t.Error("sync failed", w.Code)
	}
	close(resume)
	for range 2 {
		if code := <-done; code != 204 {
			t.Error("concurrent PUT", code)
		}
	}
	if w := call("GET", url, nil); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), payload) {
		t.Error("original did not round trip", w.Code)
	}
}

func testFolderReferences(t *testing.T, s server, serverID string, head int64, vault string) {
	ctx := context.Background()
	raw, err := os.ReadFile("../../packages/document-spec/fixtures/valid/checklist.json")
	if err != nil {
		t.Fatal(err)
	}
	var editor map[string]any
	if err = json.Unmarshal(raw, &editor); err != nil {
		t.Fatal(err)
	}
	const pageID = "d5f61807-c33d-4161-b3b6-e7df9edcd293"
	const folder = "d0ae5365-18cd-4794-891a-5912c4657758"
	editor["id"] = pageID
	body, err := json.Marshal(map[string]any{"vault": vault, "entry": map[string]any{"folder": folder, "editor": editor}})
	if err != nil {
		t.Fatal(err)
	}
	page := change{pageID, 0, body}
	meta := func(rev int64, folders string) change {
		return change{vault, rev, []byte(`{"vault":"` + vault + `","name":"Files","icon":"star","folders":` + folders + `}`)}
	}
	try := func(rev int64, changes ...change) error {
		_, err := s.exchange(ctx, request{serverID, rev, changes})
		return err
	}
	defined := meta(head, `[{"id":"`+folder+`","name":"Research","parent":null}]`)
	stale := defined
	stale.Rev--
	if try(head, stale, page) != invalid {
		t.Fatal("accepted page referring to a rejected folder")
	}
	if err = try(head, page, defined); err != nil {
		t.Fatal("atomic move and folder creation", err)
	}
	if try(head+2, meta(head+2, "[]")) != invalid {
		t.Fatal("removed a referenced folder")
	}
}

func TestDatabaseFailureAlerts(t *testing.T) {
	var logs bytes.Buffer
	old := slog.Default()
	defer slog.SetDefault(old)
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	for _, tc := range []struct {
		cancel bool
		err    error
		alert  bool
	}{
		{true, fmt.Errorf("read: %w", context.Canceled), false},
		{false, context.Canceled, true},
		{true, context.DeadlineExceeded, true},
		{true, io.ErrUnexpectedEOF, true},
	} {
		logs.Reset()
		ctx, cancel := context.WithCancel(t.Context())
		if tc.cancel {
			cancel()
		}
		req := httptest.NewRequestWithContext(ctx, "POST", "/v3/sync", nil)
		w := httptest.NewRecorder()
		databaseFailure(w, req, tc.err)
		cancel()
		if w.Code != 503 || strings.Contains(logs.String(), `"level":"ERROR"`) != tc.alert {
			t.Errorf("cancel=%v err=%v status=%d logs=%s", tc.cancel, tc.err, w.Code, &logs)
		}
	}
}
