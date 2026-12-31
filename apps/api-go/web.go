package main

import (
	"bytes"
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

//go:generate bash ops/build-web.sh
//go:embed web/* web/ui.js web/ui.css
var browser embed.FS
var backups = template.Must(template.ParseFS(browser, "web/backups.html"))

var shellPaths = []string{"/", "/logo.svg", "/app.css", "/shell.css", "/ui.js", "/ui.css", "/app.js", "/tasks.js", "/accounts.js", "/explorer.js", "/commands.js", "/history.js", "/replica.js", "/merge.js", "/editor.js", "/format.js", "/block-model.js", "/clipboard.js", "/block-tools.js", "/files.js", "/direct.js", "/import.js", "/portable.js", "/bundled.js", "/plugins.js", "/plugin-model.js", "/plugin-settings.js", "/plugins.css"}
var shellBuild, worker = buildWorker("")
var passwordBuild, passwordWorker = buildWorker("password")
var ssoBuild, ssoWorker = buildWorker("oidc")

// Cache each public sign-in configuration as its own shell. Opening a local
// recovery workspace must not contact any account or sync endpoint.
func shellFile(path, mode string) []byte {
	data := webFile(path)
	if path == "/" && mode != "" {
		return bytes.Replace(data, []byte(`<html lang="en">`), []byte(`<html lang="en" data-auth="`+mode+`">`), 1)
	}
	return data
}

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

func buildWorker(mode string) (string, []byte) {
	source := webFile("/worker.js")
	paths, err := json.Marshal(shellPaths)
	if err != nil {
		panic(err)
	}
	hash := sha256.New()
	hash.Write(source)
	hash.Write(paths)
	for _, path := range shellPaths {
		fmt.Fprintf(hash, "%x", sha256.Sum256(shellFile(path, mode)))
	}
	build := fmt.Sprintf("%x", hash.Sum(nil))
	prelude := fmt.Sprintf("const build = %q, paths = %s;\n", build, paths)
	return build, append([]byte(prelude), source...)
}

func (s server) web(w http.ResponseWriter, r *http.Request) bool {
	shell := slices.Contains(shellPaths, r.URL.Path)
	switch r.URL.Path {
	case "/worker.js", "/update", "/update.js", "/backups", "/backups.css", "/backups.js":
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
		mode, build, script := "", shellBuild, worker
		if s.auth != nil {
			mode, build, script = "password", passwordBuild, passwordWorker
			if s.auth.oidc != nil {
				mode, build, script = "oidc", ssoBuild, ssoWorker
			}
		}
		if r.URL.Path == "/update" {
			// This entry point must stay outside every offline shell.
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprintf(w, `<!doctype html><html lang="en" data-build="%s">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Update Nodeira</title><link rel="stylesheet" href="/app.css">
<main id="welcome"><p role="status">Checking for the latest Nodeira version…</p></main>
<script type="module" src="/update.js"></script></html>`, build)
			return true
		}
		if shell {
			w.Header().Set("X-Nodeira-Build", build)
		}
		if r.URL.Path == "/" {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		} else if r.URL.Path == "/logo.svg" {
			w.Header().Set("Content-Type", "image/svg+xml")
		} else if strings.HasSuffix(r.URL.Path, ".css") {
			w.Header().Set("Content-Type", "text/css")
		} else {
			w.Header().Set("Content-Type", "text/javascript")
		}
		if r.URL.Path == "/worker.js" {
			w.Write(script)
		} else {
			w.Write(shellFile(r.URL.Path, mode))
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
