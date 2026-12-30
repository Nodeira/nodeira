package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"slices"
	"strings"

	pluginspec "nodeira.local/plugin-spec"
)

//go:embed web/*
var browser embed.FS
var backups = template.Must(template.ParseFS(browser, "web/backups.html"))

var shellPaths = []string{"/", "/app.css", "/app.js", "/accounts.js", "/explorer.js", "/commands.js", "/history.js", "/replica.js", "/merge.js", "/editor.js", "/block-model.js", "/clipboard.js", "/block-tools.js", "/files.js", "/direct.js", "/import.js", "/portable.js", "/bundled.js", "/plugins.js", "/plugin-model.js", "/plugin-settings.js", "/plugins.css"}
var shellBuild, worker = buildWorker()

func webFile(path string) []byte {
	if path == "/bundled.js" {
		data, err := json.Marshal([]json.RawMessage{json.RawMessage(pluginspec.Journal), json.RawMessage(pluginspec.Habits)})
		if err != nil {
			panic(err)
		}
		return append([]byte("export default "), data...)
	}
	if path == "/" {
		path = "/index.html"
	}
	data, err := browser.ReadFile("web" + path)
	if err != nil {
		panic(err)
	}
	return data
}

func buildWorker() (string, []byte) {
	source := webFile("/worker.js")
	paths, err := json.Marshal(shellPaths)
	if err != nil {
		panic(err)
	}
	hash := sha256.New()
	hash.Write(source)
	hash.Write(paths)
	for _, path := range shellPaths {
		fmt.Fprintf(hash, "%x", sha256.Sum256(webFile(path)))
	}
	build := fmt.Sprintf("%x", hash.Sum(nil))
	prelude := fmt.Sprintf("const build = %q, paths = %s;\n", build, paths)
	return build, append([]byte(prelude), source...)
}

func (s server) web(w http.ResponseWriter, r *http.Request) bool {
	shell := slices.Contains(shellPaths, r.URL.Path)
	switch r.URL.Path {
	case "/worker.js", "/backups", "/backups.css", "/backups.js":
	default:
		if !shell {
			return false
		}
	}
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "same-origin")
	if s.backup == nil && strings.HasPrefix(r.URL.Path, "/backups") {
		http.NotFound(w, r)
		return true
	}
	if r.Method == http.MethodGet && r.URL.Path != "/backups" {
		if shell {
			w.Header().Set("X-Nodeira-Build", shellBuild)
		}
		if r.URL.Path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		} else if strings.HasSuffix(r.URL.Path, ".css") {
			w.Header().Set("Content-Type", "text/css")
		} else {
			w.Header().Set("Content-Type", "text/javascript")
		}
		if r.URL.Path == "/worker.js" {
			w.Write(worker)
		} else {
			w.Write(webFile(r.URL.Path))
		}
		return true
	}
	if r.URL.Path != "/backups" || (r.Method != http.MethodGet && r.Method != http.MethodPost) {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return true
	}
	message := ""
	if r.Method == http.MethodPost {
		scheme := "https://"
		if r.TLS == nil && r.URL.Scheme != "https" {
			scheme = "http://"
		}
		r.Body = http.MaxBytesReader(w, r.Body, 2048)
		if r.Header.Get("Origin") != scheme+r.Host || r.ParseForm() != nil {
			w.WriteHeader(http.StatusForbidden)
			return true
		}
		token := r.PostForm.Get("token")
		if subtle.ConstantTimeCompare([]byte(token), []byte(s.backup.token)) == 1 {
			s.backup.serve(w, r, token)
			return true
		}
		message = "Token rejected. Use the backup token from the server configuration."
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
	}
	backups.Execute(w, message)
	return true
}
