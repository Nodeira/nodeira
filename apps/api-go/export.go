package main

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Generate archives once, off the HTTP response. Unlink the scratch file on
// Linux so cancelled requests and process restarts never leave private copies.
func scratch() (*os.File, error) {
	f, err := os.CreateTemp("", "nodeira-*")
	if err != nil {
		return nil, err
	}
	if err = os.Remove(f.Name()); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

var personalSlots = make(chan struct{}, 2)
var backupSlots = make(chan struct{}, 1)

func archiveResponse(w http.ResponseWriter, r *http.Request, slots chan struct{}, name, mime string, write func(context.Context, io.Writer) error) {
	if r.Header.Get("Range") != "" {
		w.WriteHeader(416)
		return
	}
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		w.WriteHeader(429)
		return
	}
	deadline := time.Now().Add(30 * time.Minute)
	ctx, cancel := context.WithDeadline(r.Context(), deadline)
	defer cancel()
	_ = http.NewResponseController(w).SetWriteDeadline(deadline)
	f, err := scratch()
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer f.Close()
	if err = write(ctx, f); err != nil {
		w.WriteHeader(503)
		return
	}
	size, err := f.Seek(0, io.SeekCurrent)
	if err != nil || size <= 0 {
		w.WriteHeader(503)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	if r.Method != http.MethodHead {
		_, _ = io.CopyN(w, io.NewSectionReader(f, 0, size), size)
	}
}

func (s server) exportAccount(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(405)
		return
	}
	archiveResponse(w, r, personalSlots, "nodeira-account.zip", "application/zip", s.writeAccount)
}

var extension = regexp.MustCompile(`\.[a-zA-Z0-9]{1,10}$`)

func (s server) writeAccount(ctx context.Context, out io.Writer) error {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	account := s.user.Account
	var feed string
	var cursor int64
	if err = tx.QueryRow(ctx, "SELECT server_id::text,cursor FROM nodeira_pilot.feed WHERE account_id=$1", account).Scan(&feed, &cursor); err != nil {
		return err
	}
	z := zip.NewWriter(out)
	write := func(path string, v any) error {
		w, err := z.Create(path)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		return enc.Encode(v)
	}
	var avatar []byte
	if err = tx.QueryRow(ctx, "SELECT avatar FROM nodeira_pilot.accounts WHERE id=$1", account).Scan(&avatar); err != nil {
		return err
	}
	if len(avatar) > 0 {
		file, err := z.Create("avatar.jpg")
		if err != nil {
			return err
		}
		if _, err = file.Write(avatar); err != nil {
			return err
		}
	}
	reminders, err := listReminders(ctx, tx, account, nil)
	if err != nil {
		return err
	}
	if len(reminders) > 0 {
		if err = write("reminders.json", reminders); err != nil {
			return err
		}
	}
	if err = write("manifest.json", map[string]any{"format": "nodeira-account-v1", "server": feed, "cursor": cursor, "exported": time.Now().UTC()}); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `SELECT seq,id::text,vault::text,payload,created_at,
 row_number() OVER (PARTITION BY id ORDER BY seq DESC)=1 FROM nodeira_pilot.versions WHERE account_id=$1 ORDER BY seq`, account)
	if err != nil {
		return err
	}
	defer rows.Close()
	suffix := map[string]string{}
	for rows.Next() {
		var seq int64
		var id, vault string
		var data json.RawMessage
		var at time.Time
		var current bool
		if err = rows.Scan(&seq, &id, &vault, &data, &at, &current); err != nil {
			return err
		}
		if err = write(fmt.Sprintf("history/%s/%d.json", id, seq), map[string]any{"revision": seq, "saved": at, "data": data}); err != nil {
			return err
		}
		if !current {
			continue
		}
		path := "vaults/" + vault + "/"
		if id == vault {
			path += "vault.json"
		} else {
			path += "pages/" + id + ".json"
		}
		if err = write(path, data); err != nil {
			return err
		}
		var item struct {
			Entry struct{ File struct{ Name string } }
		}
		if json.Unmarshal(data, &item) == nil {
			suffix[id] = strings.ToLower(extension.FindString(item.Entry.File.Name))
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	files, err := tx.Query(ctx, "SELECT id::text,content FROM nodeira_pilot.assets WHERE account_id=$1 ORDER BY id", account)
	if err != nil {
		return err
	}
	defer files.Close()
	for files.Next() {
		var id string
		var content []byte
		if err = files.Scan(&id, &content); err != nil {
			return err
		}
		f, err := z.CreateHeader(&zip.FileHeader{Name: "attachments/" + id + suffix[id], Method: zip.Store})
		if err != nil {
			return err
		}
		if _, err = f.Write(content); err != nil {
			return err
		}
	}
	if err = files.Err(); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return z.Close()
}
