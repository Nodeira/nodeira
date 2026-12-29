package main

import (
	"net/http"
	"testing"
)

func TestReleaseHeaders(t *testing.T) {
	for _, tc := range []struct{ desktop, android, wantDesktop, wantAndroid string }{
		{"", "", "", ""},
		{"1.12.0", "2100000000", "1.12.0", "2100000000"},
		{"1.2", "42", "", "42"},
		{"1.0.0-beta", "-1", "", ""},
		{"1.2.3\r\nOther: value", "01", "", ""},
		{"0.9.2", "2100000001", "0.9.2", ""},
		{"01.0.0", "0", "", ""},
	} {
		t.Setenv("NODEIRA_DESKTOP_RELEASE", tc.desktop)
		t.Setenv("NODEIRA_ANDROID_RELEASE", tc.android)
		h := http.Header{}
		configuredReleases().announce(h)
		if h.Get("Nodeira-Desktop-Version") != tc.wantDesktop || h.Get("Nodeira-Android-Code") != tc.wantAndroid {
			t.Errorf("unexpected headers: %v", h)
		}
	}
}
