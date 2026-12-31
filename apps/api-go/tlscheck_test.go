package main

import (
	"crypto/tls"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

func TestListenerRotation(t *testing.T) {
	const host = "100.97.88.55"
	type identity struct {
		ca, cert, endpoint string
	}
	start := func() identity {
		root := t.TempDir()
		if err := provision(root, host+":8443"); err != nil {
			t.Fatal(err)
		}
		dir := filepath.Join(root, "identity")
		cert := filepath.Join(dir, "sync.pem")
		pair, err := tls.LoadX509KeyPair(cert, filepath.Join(dir, "sync.key"))
		if err != nil {
			t.Fatal(err)
		}
		s := httptest.NewUnstartedServer(nil)
		s.TLS = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS13}
		s.StartTLS()
		t.Cleanup(s.Close)
		return identity{filepath.Join(dir, "ca.pem"), cert, s.Listener.Addr().String()}
	}
	old, fresh := start(), start()
	for _, id := range []identity{old, fresh} {
		report, err := checkListener(t.Context(), id.endpoint, host, id.ca, id.cert)
		if err != nil || time.Until(report.Expires) < 729*24*time.Hour || time.Until(report.Expires) > 732*24*time.Hour {
			t.Fatalf("unexpected chain expiry %v, error %v", report.Expires, err)
		}
	}
	for _, tc := range []struct{ reason, name, ca, cert string }{
		{"retired CA", host, old.ca, fresh.cert},
		{"stale mounted leaf", host, fresh.ca, old.cert},
		{"wrong IP", "100.97.88.56", fresh.ca, fresh.cert},
	} {
		if _, err := checkListener(t.Context(), fresh.endpoint, tc.name, tc.ca, tc.cert); err == nil {
			t.Fatal("accepted", tc.reason)
		}
	}
}
