package main

import (
	"archive/tar"
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"os/exec"
	"strconv"

	"github.com/jackc/pgx/v5"
)

// The Caddy stack uses the private Compose network. Never put connection
// credentials in process arguments or pass the service's full environment.
func dumpDatabase(ctx context.Context, dst io.Writer, url string) error {
	cfg, err := pgx.ParseConfig(url)
	if err != nil {
		return err
	}
	f, err := scratch()
	if err != nil {
		return err
	}
	defer f.Close()
	cmd := exec.CommandContext(ctx, "/usr/local/bin/pg_dump", "-Fc", "--no-owner", "--no-privileges", "--schema=nodeira_pilot")
	mode := "disable"
	if cfg.TLSConfig != nil {
		mode = "require"
	}
	cmd.Env = []string{"PGHOST=" + cfg.Host, "PGPORT=" + strconv.Itoa(int(cfg.Port)), "PGUSER=" + cfg.User, "PGDATABASE=" + cfg.Database, "PGPASSWORD=" + cfg.Password, "PGSSLMODE=" + mode, "PGCONNECT_TIMEOUT=15"}
	hash := sha256.New()
	cmd.Stdout = io.MultiWriter(f, hash)
	if err = cmd.Run(); err != nil {
		return err
	}
	size, err := f.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	if size == 0 {
		return fmt.Errorf("empty PostgreSQL dump")
	}
	sum := fmt.Sprintf("%x\n", hash.Sum(nil))
	archive := tar.NewWriter(dst)
	if err = archive.WriteHeader(&tar.Header{Name: "sha256", Mode: 0600, Size: int64(len(sum))}); err != nil {
		return err
	}
	if _, err = io.WriteString(archive, sum); err != nil {
		return err
	}
	if err = archive.WriteHeader(&tar.Header{Name: "sync.dump", Mode: 0600, Size: size}); err != nil {
		return err
	}
	if _, err = io.CopyN(archive, io.NewSectionReader(f, 0, size), size); err != nil {
		return err
	}
	return archive.Close()
}
