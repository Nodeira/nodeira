package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCaddy(t *testing.T) {
	const host = "notes.example.org"
	for _, bad := range []string{"", "localhost", "127.0.0.1", "https://" + host, host + ":8443", "*.example.org", "one..two", "foo.example/path", "foo.example,other.example"} {
		if validPublicHost(bad) {
			t.Fatal(bad)
		}
	}
	if !validPublicHost(host) {
		t.Fatal(host)
	}
	handler := caddyHandler(host, server{remote: true, backup: &backupDownload{token: strings.Repeat("a", 64)}})
	for _, tc := range []struct {
		host, proto, origin, method, path string
		code                              int
	}{
		{host, "", "", "GET", "/", 421},
		{"wrong.example", "https", "", "GET", "/", 421},
		{host, "https", "", "GET", "/", 200},
		{host, "https", "", "GET", "/readyz", 401},
		{host, "https", "", "POST", "/v3/sync", 401},
		{host, "https", "https://wrong.example", "POST", "/backups", 403},
		{host, "https", "https://" + host, "POST", "/backups", 401},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Host = tc.host
		req.Header.Set("X-Forwarded-Proto", tc.proto)
		req.Header.Set("Origin", tc.origin)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != tc.code {
			t.Errorf("%+v gave %d", tc, res.Code)
		}
	}
}
