package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIdentity(t *testing.T) {
	root := t.TempDir()
	addr := "100.97.88.55:8443"
	if provision(root, "0.0.0.0:8443") == nil {
		t.Fatal("wildcard listen")
	}
	if err := provision(root, addr); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(root, "identity", "sync.key")
	stat, err := os.Stat(key)
	if err != nil || stat.Mode().Perm() != 0600 {
		t.Fatal("key permissions")
	}
	if err = provision(root, addr); err != nil {
		t.Fatal(err)
	}
	if provision(root, "100.97.88.56:8443") == nil {
		t.Fatal("unverified address change")
	}
	if err = os.WriteFile(key, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if provision(root, addr) == nil {
		t.Fatal("replaced incomplete identity")
	}
}
