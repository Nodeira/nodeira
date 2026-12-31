package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const passwordFixture = "example-only-long-password"

type loginFixture struct {
	handle string
	cookie *http.Cookie
}

func TestAccountSessions(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	auth := &authService{origin: "https://notes.example.org", passwords: make(chan struct{}, 2), requests: map[string]*authorization{}}
	api := server{db: db, remote: true, auth: auth}
	create := func(action, name string) {
		t.Helper()
		if err := provisionAccount(ctx, db, name, []string{action, name}, passwordHash(passwordFixture)); err != nil {
			t.Fatal(err)
		}
	}
	call := func(user loginFixture, method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if user.handle != "" {
			req.Header.Set("Authorization", "Bearer "+user.handle)
		}
		if user.cookie != nil {
			req.AddCookie(user.cookie)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: got %d want %d", path, w.Code, status)
		}
		return w
	}
	var anonymous loginFixture
	login := func(name string) loginFixture {
		t.Helper()
		w := call(anonymous, "POST", "/v3/auth/login", fmt.Sprintf(`{"username":%q,"password":%q,"remember":true}`, name, passwordFixture), 200)
		var res struct{ Token string }
		if json.Unmarshal(w.Body.Bytes(), &res) != nil || len(res.Token) < 32 {
			t.Fatal("missing handle")
		}
		cookie := w.Result().Cookies()[0]
		if !cookie.HttpOnly || !cookie.Secure || cookie.MaxAge <= 0 || cookie.SameSite != http.SameSiteStrictMode {
			t.Fatal("invalid cookie")
		}
		return loginFixture{res.Token, cookie}
	}
	const empty = `{"server":"","after":0,"changes":[]}`
	pull := func(user loginFixture) response {
		w := call(user, "POST", "/v3/sync", empty, 200)
		var out response
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	_, old, err := issue(ctx, db, "Existing", false)
	if err != nil {
		t.Fatal(err)
	}
	legacy := loginFixture{handle: old}
	before := pull(legacy)
	create("owner", "alice")
	create("create", "bob")
	if err = upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	call(anonymous, "POST", "/v3/auth/login", `{"username":"bob","password":"bad"}`, 401)
	alice, bob := login("Alice"), login("bob")
	call(loginFixture{handle: alice.handle}, "POST", "/v3/sync", empty, 401)
	call(loginFixture{alice.handle, bob.cookie}, "POST", "/v3/sync", empty, 401)
	first, other := pull(alice), pull(bob)
	nativePath := "/v3/auth/native"
	call(anonymous, "POST", nativePath, `{"device":"Android","username":"bob","password":"incorrect"}`, 401)
	call(anonymous, "POST", nativePath, `{"device":"Browser"}`, 400)
	nativeLogin := call(anonymous, "POST", nativePath, fmt.Sprintf(`{"device":"Desktop","username":"bob","password":%q}`, passwordFixture), 200)
	var directGrant struct{ Token, Server string }
	if json.Unmarshal(nativeLogin.Body.Bytes(), &directGrant) != nil || directGrant.Server != other.Server || len(directGrant.Token) < 32 || len(nativeLogin.Result().Cookies()) != 0 {
		t.Fatal("invalid native directGrant")
	}
	direct := loginFixture{handle: directGrant.Token}
	call(direct, "POST", "/v3/auth/sessions", "{}", 403)
	call(direct, "GET", "/v3/auth/profile", "", 200)
	call(direct, "POST", "/v3/auth/avatar", `{"avatar":""}`, 200)
	call(alice, "POST", "/v3/auth/avatar", `{"avatar":"YmFk"}`, 400)
	call(alice, "POST", "/v3/auth/avatar", "{}", 400)
	for _, future := range []bool{true, false} {
		if _, err = db.Exec(ctx, `UPDATE nodeira_pilot.devices SET last_seen_at=NULL,valid_until=now()+CASE WHEN $2 THEN interval '1 minute' ELSE interval '-1 minute' END WHERE digest=$1`, digest(directGrant.Token), future); err != nil {
			t.Fatal(err)
		}
		if !future {
			call(direct, "POST", "/v3/sync", empty, 401)
			continue
		}
		if pull(direct).Server != other.Server {
			t.Fatal("wrong feed")
		}
		var extended bool
		if err = db.QueryRow(ctx, `SELECT valid_until>now()+interval '89 days' FROM nodeira_pilot.devices WHERE digest=$1`, digest(directGrant.Token)).Scan(&extended); err != nil || !extended {
			t.Fatal("session did not renew", err)
		}
	}
	if first.Server != before.Server || first.Server == other.Server || len(first.Changes) != 1 || len(other.Changes) != 1 || first.Changes[0].ID == other.Changes[0].ID {
		t.Fatal("feed isolation")
	}
	call(bob, "POST", "/v3/sync", fmt.Sprintf(`{"server":%q,"after":0,"changes":[]}`, first.Server), 409)
	const id = "545bac5a-bd6d-47e7-be43-b091c89a22a7"
	asset := "/v3/assets/" + id
	call(alice, "PUT", asset, "alice", 204)
	call(bob, "GET", asset, "", 404)
	call(bob, "PUT", asset, "bob", 204)
	for _, tc := range []struct {
		user         loginFixture
		name, server string
	}{{alice, "alice", first.Server}, {bob, "bob", other.Server}} {
		if call(tc.user, "GET", asset, "", 200).Body.String() != tc.name {
			t.Fatal("leaked attachment")
		}
		batch := fmt.Sprintf(`{"server":%q,"after":1,"changes":[{"id":%q,"rev":0,"data":{"vault":%q,"name":%q,"folders":[],"icon":"star"}}]}`, tc.server, id, id, tc.name)
		call(tc.user, "POST", "/v3/sync", batch, 200)
		res := pull(tc.user)
		if len(res.Changes) != 2 || !bytes.Contains(res.Changes[1].Data, []byte(tc.name)) {
			t.Fatal("cross account write")
		}
	}
	const page = "aaaaaaab-bbbb-cccc-dddd-eeeeeeeeeeee"
	_, err = db.Exec(ctx, `INSERT INTO nodeira_pilot.versions(account_id,seq,id,vault,payload)
 SELECT account_id,3,$1,$2,convert_to('{"entry":{"editor":{"title":"private"}}}','UTF8') FROM nodeira_pilot.feed WHERE server_id=$3`, page, id, first.Server)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		user     loginFixture
		expected string
	}{{alice, "alice"}, {bob, "bob"}} {
		body := call(tc.user, "GET", "/v3/export", "", 200).Body.Bytes()
		archive, e := zip.NewReader(bytes.NewReader(body), int64(len(body)))
		if e != nil {
			t.Fatal(e)
		}
		var file, history bool
		for _, entry := range archive.File {
			reader, e := entry.Open()
			if e != nil {
				t.Fatal(e)
			}
			value, e := io.ReadAll(reader)
			reader.Close()
			if e != nil {
				t.Fatal(e)
			}
			if entry.Name == "attachments/"+id {
				file = string(value) == tc.expected
			}
			if strings.Contains(entry.Name, page) {
				history = true
			}
			if bytes.Contains(value, []byte(passwordFixture)) || bytes.Contains(value, []byte(tc.user.handle)) {
				t.Fatal("export leaked login material")
			}
		}
		if !file || history != (tc.expected == "alice") {
			t.Fatal("wrong attachment or history in archive")
		}
	}
	history := "/v3/history/" + page + "?server="
	call(alice, "GET", history+first.Server+"&rev=3", "", 200)
	call(bob, "GET", history+first.Server+"&rev=3", "", 404)
	call(bob, "GET", history+other.Server+"&rev=3", "", 404)
	if strings.TrimSpace(call(bob, "GET", history+other.Server, "", 200).Body.String()) != "[]" {
		t.Fatal("history leak")
	}
	call(legacy, "POST", "/v3/auth/sessions", "{}", 403)
	pending := call(anonymous, "POST", "/v3/auth/start", `{"device":"Desktop"}`, 200).Body.String()
	call(anonymous, "POST", "/v3/auth/poll", pending, 202)
	call(bob, "POST", "/v3/auth/approve", pending, 204)
	call(alice, "POST", "/v3/auth/approve", pending, 410)
	var grant struct{ Token, Server string }
	if json.Unmarshal(call(anonymous, "POST", "/v3/auth/poll", pending, 200).Body.Bytes(), &grant) != nil || grant.Server != other.Server {
		t.Fatal("approval")
	}
	call(anonymous, "POST", "/v3/auth/poll", pending, 410)
	native := loginFixture{handle: grant.Token}
	if pull(native).Server != other.Server {
		t.Fatal("native account")
	}
	user, err := authorize(ctx, db, grant.Token)
	if err != nil {
		t.Fatal(err)
	}
	revoke := fmt.Sprintf(`{"id":%q}`, user.ID)
	call(alice, "POST", "/v3/auth/revoke", revoke, 204)
	pull(native)
	call(bob, "POST", "/v3/auth/revoke", revoke, 204)
	call(native, "POST", "/v3/sync", empty, 401)
	qr := call(bob, "POST", "/v3/auth/qr", "{}", 200)
	if qr.Header().Get("Content-Type") != "image/png" {
		t.Fatal("QR")
	}
	call(bob, "POST", "/v3/auth/logout", "{}", 204)
	call(bob, "POST", "/v3/sync", empty, 401)
	create("reset", "alice")
	call(alice, "POST", "/v3/sync", empty, 401)
	call(legacy, "POST", "/v3/sync", empty, 401)
}

func TestAccountBrowser(t *testing.T) { testAccountUI(t, "ops/test-accounts.cjs") }
func TestTaskBrowser(t *testing.T)    { testAccountUI(t, "ops/test-tasks.cjs") }
func TestIntegrationBrowser(t *testing.T) {
	t.Setenv("NODEIRA_NTFY_ORIGIN", "https://ntfy.example.org")
	t.Setenv("NODEIRA_NTFY_KEY", strings.Repeat("ab", 32))
	testAccountUI(t, "ops/test-integrations.cjs")
}

func testAccountUI(t *testing.T, script string) {
	t.Helper()
	if os.Getenv("NODEIRA_TEST_ACCOUNT_BROWSER") != "1" {
		t.Skip("enable browser test")
	}
	db := isolatedPool(t)
	ctx := context.Background()
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	auth := &authService{passwords: make(chan struct{}, 2), requests: map[string]*authorization{}}
	if script == "ops/test-setup.cjs" {
		key := rand.Text() + rand.Text()
		auth.setupDigest = digest(key)
		t.Setenv("NODEIRA_TEST_OWNER_KEY", key)
	} else {
		if err := provisionAccount(ctx, db, "test", []string{"create", "test"}, passwordHash(passwordFixture)); err != nil {
			t.Fatal(err)
		}
		if err := provisionAccount(ctx, db, "second", []string{"create", "second"}, passwordHash(passwordFixture)); err != nil {
			t.Fatal(err)
		}
	}
	ts := httptest.NewUnstartedServer(server{db: db, remote: true, auth: auth})
	auth.origin = "http://" + ts.Listener.Addr().String()
	ts.Start()
	defer ts.Close()
	deadline, cancel := context.WithTimeout(ctx, 70*time.Second)
	defer cancel()
	cmd := exec.CommandContext(deadline, "node", script, ts.URL)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
}
func TestAuthLimits(t *testing.T) {
	a := authService{}
	for range 8 {
		if !a.allow("name") {
			t.Fatal("early limit")
		}
	}
	if a.allow("name") {
		t.Fatal("missing limit")
	}
	a.reset = time.Now().Add(-time.Minute)
	if !a.allow("name") {
		t.Fatal("no reset")
	}
}

// Both real clients sign in directly against a disposable TLS endpoint.
func TestNativeLogin(t *testing.T) {
	if os.Getenv("NODEIRA_TEST_ANDROID") != "1" {
		t.Skip("enable native account integration")
	}
	db := isolatedPool(t)
	ctx := context.Background()
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := provisionAccount(ctx, db, "test", []string{"create", "test"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	auth := &authService{passwords: make(chan struct{}, 2), requests: map[string]*authorization{}}
	api := server{db: db, remote: true, auth: auth}
	ts := httptest.NewUnstartedServer(api)
	root := t.TempDir()
	identity := filepath.Join(root, "identity")
	if err := createIdentity(root, identity, netip.MustParseAddrPort(ts.Listener.Addr().String())); err != nil {
		t.Fatal(err)
	}
	pair, err := tls.LoadX509KeyPair(filepath.Join(identity, "sync.pem"), filepath.Join(identity, "sync.key"))
	if err != nil {
		t.Fatal(err)
	}
	ts.TLS = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS13}
	ts.StartTLS()
	defer ts.Close()
	ca, err := os.ReadFile(filepath.Join(identity, "ca.pem"))
	if err != nil {
		t.Fatal(err)
	}
	for _, cmd := range []*exec.Cmd{
		exec.Command("cargo", "test", "--locked", "--offline", "-p", "nodeira-desktop", "sync::account::tests::native_login", "--", "--ignored", "--exact"),
		exec.Command("bash", "gradlew", "--offline", "--no-daemon", "--max-workers=1", "-Pkotlin.compiler.execution.strategy=in-process", ":notes:testDebugUnitTest", "--tests", "*.AccountTest", "--rerun")} {
		cmd.Dir = "../desktop-rs"
		if cmd.Args[0] == "bash" {
			cmd.Dir = "../mobile"
		}
		cmd.Env = append(os.Environ(), "NODEIRA_LOGIN_URL="+ts.URL, "NODEIRA_LOGIN_CA="+string(ca))
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
	}
	var n int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM nodeira_pilot.devices WHERE kind='native' AND last_seen_at IS NOT NULL").Scan(&n); err != nil || n != 2 {
		t.Fatalf("expected both clients to sync: %d %v", n, err)
	}
}

func TestUpgradeOwner(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	_, err := db.Exec(ctx, schema+devicesSchema+`
	CREATE TABLE nodeira_pilot.migrations(version integer PRIMARY KEY);
	INSERT INTO nodeira_pilot.migrations VALUES(1),(2);
	INSERT INTO nodeira_pilot.feed(cursor) VALUES(1);
	INSERT INTO nodeira_pilot.versions(seq,id,vault,payload)
	SELECT 1,server_id,server_id,convert_to('{"name":"Original"}','UTF8') FROM nodeira_pilot.feed;`)
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := issue(ctx, db, "Old laptop", false)
	if err != nil {
		t.Fatal(err)
	}
	if err = upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err = provisionAccount(ctx, db, "other", []string{"create"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	if err = provisionAccount(ctx, db, "owner", []string{"owner"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	if err = provisionAccount(ctx, db, "another", []string{"owner"}, nil); err == nil {
		t.Fatal("activated owner twice")
	}
	user, err := authorize(ctx, db, token)
	if err != nil || user.Account != ownerID {
		t.Fatal("legacy device lost owner access", err)
	}
	page, err := (server{db: db, remote: true, user: user}).exchange(ctx, request{})
	if err != nil || len(page.Changes) != 1 || page.Changes[0].ID != page.Server || string(page.Changes[0].Data) != `{"name":"Original"}` {
		t.Fatal("legacy feed changed", err)
	}
}

func TestManagedOwner(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "Owner", "owner"} {
		password := passwordFixture
		if name == "" {
			password = ""
		}
		if err := bootstrapOwner(ctx, db, name, password); err != nil {
			t.Fatal(err)
		}
	}
	if bootstrapOwner(ctx, db, "other", passwordFixture) == nil || bootstrapOwner(ctx, db, "owner", passwordFixture+"changed") == nil {
		t.Fatal("replaced existing credentials")
	}
	if err := bootstrapOwner(ctx, db, "owner", passwordFixture); err != nil {
		t.Fatal(err)
	}
}
