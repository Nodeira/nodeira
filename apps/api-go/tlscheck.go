package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net"
	"os"
	"time"
)

// Check the identity actually presented by the listener. No device or database
// credential is needed. Keep renewal notices separate from Docker readiness.
func checkTLS(ctx context.Context) error {
	addr, err := tailnetAddress(os.Getenv("NODEIRA_LISTEN_TLS"))
	if err != nil {
		return err
	}
	report, err := checkListener(ctx, addr.String(), addr.Addr().String(), os.Getenv("NODEIRA_TLS_CA"), os.Getenv("NODEIRA_TLS_CERT"))
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(report)
}

type tlsReport struct {
	Expires time.Time `json:"expires"`
	Seconds int64     `json:"seconds_remaining"`
	CAHash  string    `json:"ca_sha256"`
}

func checkListener(ctx context.Context, endpoint, name, caPath, certPath string) (tlsReport, error) {
	ca, err := os.ReadFile(caPath)
	if err != nil {
		return tlsReport{}, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return tlsReport{}, errors.New("invalid private root")
	}
	data, err := os.ReadFile(certPath)
	if err != nil {
		return tlsReport{}, err
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" {
		return tlsReport{}, errors.New("invalid local certificate")
	}
	expected, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return tlsReport{}, err
	}
	dialer := tls.Dialer{
		NetDialer: &net.Dialer{Timeout: 4 * time.Second},
		Config:    &tls.Config{RootCAs: roots, ServerName: name, MinVersion: tls.VersionTLS13},
	}
	conn, err := dialer.DialContext(ctx, "tcp", endpoint)
	if err != nil {
		return tlsReport{}, err
	}
	defer conn.Close()
	state := conn.(*tls.Conn).ConnectionState()
	if !expected.Equal(state.PeerCertificates[0]) {
		return tlsReport{}, errors.New("listener certificate differs from mounted identity")
	}
	end := expected.NotAfter
	chain := state.VerifiedChains[0]
	for _, cert := range chain {
		if cert.NotAfter.Before(end) {
			end = cert.NotAfter
		}
	}
	hash := sha256.Sum256(chain[len(chain)-1].Raw)
	return tlsReport{end.UTC(), int64(time.Until(end) / time.Second), hex.EncodeToString(hash[:])}, nil
}
