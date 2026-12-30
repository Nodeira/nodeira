package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"time"
)

func tailnetAddress(addr string) (netip.AddrPort, error) {
	ip, err := netip.ParseAddrPort(addr)
	if err != nil || ip.Port() == 0 || !netip.MustParsePrefix("100.64.0.0/10").Contains(ip.Addr()) {
		return netip.AddrPort{}, errors.New("expected a specific tailnet IPv4 address and nonzero port")
	}
	return ip, nil
}

// Bootstrap a private identity once. Only the server key and public certificates
// survive. Reuse requires both the old address and a valid certificate chain.
func provision(root, addr string) error {
	ip, err := tailnetAddress(addr)
	if err != nil {
		return err
	}
	dir := filepath.Join(root, "identity")
	if _, err = os.Lstat(dir); err == nil {
		pair, err := tls.LoadX509KeyPair(filepath.Join(dir, "sync.pem"), filepath.Join(dir, "sync.key"))
		if err != nil {
			return err
		}
		ca, err := os.ReadFile(filepath.Join(dir, "ca.pem"))
		if err != nil {
			return err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(ca) {
			return errors.New("invalid private root")
		}
		leaf, err := x509.ParseCertificate(pair.Certificate[0])
		if err != nil {
			return err
		}
		_, err = leaf.Verify(x509.VerifyOptions{Roots: pool, DNSName: ip.Addr().String()})
		return err
	} else if !os.IsNotExist(err) {
		return err
	}
	return createIdentity(root, dir, ip)
}

func createIdentity(root, dir string, ip netip.AddrPort) error {
	tmp, err := os.MkdirTemp(root, ".new-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	now := time.Now()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Nodeira private CA"},
		NotBefore: now.Add(-5 * time.Minute), NotAfter: now.AddDate(3, 0, 0), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return err
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "Nodeira sync"},
		NotBefore: ca.NotBefore, NotAfter: now.AddDate(2, 0, 0), BasicConstraintsValid: true,
		IPAddresses: []net.IP{ip.Addr().AsSlice()}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, caKey)
	if err != nil {
		return err
	}
	private, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	for name, block := range map[string]*pem.Block{
		"ca.pem":   {Type: "CERTIFICATE", Bytes: caDER},
		"sync.pem": {Type: "CERTIFICATE", Bytes: der},
		"sync.key": {Type: "PRIVATE KEY", Bytes: private},
	} {
		if err = os.WriteFile(filepath.Join(tmp, name), pem.EncodeToMemory(block), 0600); err != nil {
			return err
		}
	}
	return os.Rename(tmp, dir)
}
