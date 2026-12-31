package main

import (
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"strconv"
)

// Only announce client packages that the owner has made available. The server
// can ship first, and a release notice must never make sync unavailable.
type releases struct {
	desktop string
	android string
}

var stableVersion = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$`)

func configuredReleases() releases {
	r := releases{desktop: os.Getenv("NODEIRA_DESKTOP_RELEASE"), android: os.Getenv("NODEIRA_ANDROID_RELEASE")}
	if r.desktop != "" && !stableVersion.MatchString(r.desktop) {
		slog.Warn("Ignoring invalid NODEIRA_DESKTOP_RELEASE")
		r.desktop = ""
	}
	if r.android != "" {
		code, err := strconv.ParseUint(r.android, 10, 32)
		if err != nil || code == 0 || code > 2100000000 || r.android[0] == '0' {
			slog.Warn("Ignoring invalid NODEIRA_ANDROID_RELEASE")
			r.android = ""
		}
	}
	return r
}

func (r releases) announce(h http.Header) {
	if r.desktop != "" {
		h.Set("Nodeira-Desktop-Version", r.desktop)
	}
	if r.android != "" {
		h.Set("Nodeira-Android-Code", r.android)
	}
}
