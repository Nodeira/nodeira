package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAdministration(t *testing.T) {
	db := isolatedPool(t)
	ctx := context.Background()
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := provisionAccount(ctx, db, "owner", []string{"owner"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	const origin = "https://notes.example.org"
	api := server{remote: true, db: db, auth: &authService{origin: origin, passwords: make(chan struct{}, 2)}}
	call := func(u loginFixture, path string, body object, status int) *httptest.ResponseRecorder {
		t.Helper()
		method := "GET"
		if body != nil {
			method = "POST"
		}
		data, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, strings.NewReader(string(data)))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		if u.handle != "" {
			r.Header.Set("Authorization", "Bearer "+u.handle)
		}
		if u.cookie != nil {
			r.AddCookie(u.cookie)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: got %d want %d", path, w.Code, status)
		}
		return w
	}
	login := func(name string) loginFixture {
		w := call(loginFixture{}, "/v3/auth/login", object{"username": name, "password": passwordFixture}, 200)
		var response struct{ Token string }
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		return loginFixture{response.Token, w.Result().Cookies()[0]}
	}
	owner := login("owner")
	call(owner, "/backups", nil, 404)
	call(loginFixture{}, "/v3/backup", object{}, 401)
	call(owner, "/v3/backup", nil, 405)
	call(owner, "/v3/backup", object{}, 403)
	call(owner, "/v3/backup", object{"password": "wrong"}, 403)
	call(owner, "/v3/admin", object{"action": "create", "username": "member", "newPassword": passwordFixture, "password": passwordFixture}, 200)
	member := login("member")
	call(member, "/v3/admin", nil, 403)
	call(member, "/v3/backup", object{"password": passwordFixture}, 403)
	call(owner, "/v3/admin", object{"action": "demote", "username": "owner", "password": passwordFixture}, 409)
	call(owner, "/v3/admin", object{"action": "promote", "username": "member", "password": passwordFixture}, 200)
	call(member, "/v3/admin", nil, 401)
	elevated := login("member")
	call(elevated, "/v3/admin", nil, 200)
	call(elevated, "/v3/admin", object{"action": "create", "username": "reader", "password": passwordFixture, "newPassword": passwordFixture}, 200)
	reader := login("reader")
	call(elevated, "/v3/admin", object{"action": "reset", "username": "reader", "password": passwordFixture, "newPassword": "replacement-long-test-password"}, 200)
	call(reader, "/v3/admin", nil, 401)
	call(elevated, "/v3/admin", object{"action": "promote", "username": "reader", "password": passwordFixture}, 403)
	call(elevated, "/v3/admin", object{"action": "reset", "username": "owner", "password": passwordFixture, "newPassword": passwordFixture}, 403)
	call(owner, "/v3/admin", object{"action": "demote", "username": "member", "password": passwordFixture}, 200)
	call(elevated, "/v3/admin", nil, 401)
	call(owner, "/v3/admin", object{"action": "settings", "policy": object{"origin": "https://ntfy.example.org", "mcp": false, "nativeLogin": false}, "password": passwordFixture}, 200)
	call(owner, "/mcp", object{}, 403)
	call(owner, "/v3/admin", object{"action": "settings", "policy": object{"origin": "https://example.org/path"}, "password": passwordFixture}, 400)
	p, err := policy(ctx, db)
	if err != nil || p.MCP || p.NativeLogin || p.Origin != "https://ntfy.example.org" {
		t.Fatal("unexpected server settings")
	}
}
