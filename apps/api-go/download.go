package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"time"
)

// Only the deployment selects the file. The download credential is independent
// from device credentials because dumps include all history and device digests.
type backupDownload struct {
	path, token string
}

func configuredBackup() (*backupDownload, error) {
	root, token := os.Getenv("NODEIRA_EXPORT_ROOT"), os.Getenv("NODEIRA_DOWNLOAD_TOKEN")
	if root == "" && token == "" && os.Getenv("NODEIRA_ON_DEMAND_BACKUP") != "1" {
		return nil, nil
	}
	db := os.Getenv("NODEIRA_EXPORT_DB")
	if len(token) < 32 || len(token) > 256 || token == os.Getenv("NODEIRA_SYNC_TOKEN") || token == os.Getenv("NODEIRA_REMOTE_TOKEN") {
		return nil, errors.New("configure an absolute export root, database name and separate backup download token")
	}
	if os.Getenv("NODEIRA_ON_DEMAND_BACKUP") == "1" {
		return &backupDownload{token: token}, nil
	}
	if !filepath.IsAbs(root) || !regexp.MustCompile("^[a-z_][a-z0-9_]{0,62}$").MatchString(db) {
		return nil, errors.New("invalid backup location")
	}
	return &backupDownload{filepath.Join(root, db+".tar"), token}, nil
}

func (b *backupDownload) serve(w http.ResponseWriter, r *http.Request, token string) {
	if b == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if subtle.ConstantTimeCompare([]byte(token), []byte(b.token)) != 1 {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead && !(r.Method == http.MethodPost && r.URL.Path == "/backups") {
		w.Header().Set("Allow", "GET, HEAD")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if b.path == "" {
		archiveResponse(w, r, backupSlots, "nodeira-backup.tar", "application/x-tar", func(ctx context.Context, out io.Writer) error {
			return dumpDatabase(ctx, out, os.Getenv("NODEIRA_DATABASE_URL"))
		})
		return
	}
	// A concurrent refresh atomically replaces the directory entry. Serve the
	// same open file through completion, including its own size and timestamp.
	info, err := os.Lstat(b.path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	file, err := os.Open(b.path)
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !os.SameFile(info, current) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	// Never splice ranges from different versions of the rolling export.
	if r.Header.Get("Range") != "" {
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Minute))
	w.Header().Set("Content-Type", "application/x-tar")
	w.Header().Set("Content-Disposition", `attachment; filename="nodeira-backup.tar"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.FormatInt(current.Size(), 10))
	w.Header().Set("Last-Modified", current.ModTime().UTC().Format(http.TimeFormat))
	if r.Method != http.MethodHead {
		_, _ = io.CopyN(w, file, current.Size())
	}
}
