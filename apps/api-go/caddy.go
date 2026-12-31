package main

import (
	"net/http"
	"regexp"
	"strings"
)

var dnsLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

func validPublicHost(host string) bool {
	labels := strings.Split(host, ".")
	if len(host) > 253 || len(labels) < 2 || labels[len(labels)-1] == "" || labels[len(labels)-1][0] < 'a' {
		return false
	}
	for _, label := range labels {
		if !dnsLabel.MatchString(label) {
			return false
		}
	}
	return true
}

// Only this listener is attached to the Caddy network. Forwarded headers
// establish the public origin, never a device identity or local privileges.
func caddyHandler(host string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proto := r.Header.Values("X-Forwarded-Proto")
		if r.Host != host || len(proto) != 1 || proto[0] != "https" {
			w.WriteHeader(http.StatusMisdirectedRequest)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "https://"+host {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		r.URL.Scheme = "https"
		next.ServeHTTP(w, r)
	})
}
