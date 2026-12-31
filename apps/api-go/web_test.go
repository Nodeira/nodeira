package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOfflineShell(t *testing.T) {
	svc := server{}
	for _, path := range append([]string{"/worker.js", "/backups", "/backups.js", "/v3/sync", "/v3/backup", "/index.html"}, shellPaths...) {
		t.Run(path, func(t *testing.T) {
			rec := httptest.NewRecorder()
			svc.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("HTTP cache allowed")
			}
			if path == "/worker.js" {
				if rec.Code != 200 || !bytes.Contains(rec.Body.Bytes(), []byte(shellBuild)) || !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
					t.Fatal("missing worker build")
				}
				return
			}
			if strings.HasPrefix(path, "/backups") || strings.HasPrefix(path, "/v3/") || path == "/index.html" {
				if rec.Header().Get("X-Nodeira-Build") != "" || bytes.Contains(worker, []byte(`"`+path+`"`)) {
					t.Fatal("private or duplicate route in offline shell")
				}
				return
			}
			if rec.Code != 200 || rec.Header().Get("X-Nodeira-Build") != shellBuild || !bytes.Equal(rec.Body.Bytes(), webFile(path)) || !strings.Contains(rec.Header().Get("Content-Security-Policy"), "worker-src 'self'") {
				t.Fatal("missing shell content or build header")
			}
		})
	}
}
