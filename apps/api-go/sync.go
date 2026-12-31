package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var uuid = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
var invalid = errors.New("invalid change")
var mismatch = errors.New("different server or cursor")

type change struct {
	ID   string          `json:"id"`
	Rev  int64           `json:"rev"`
	Data json.RawMessage `json:"data"`
}
type request struct {
	Server  string   `json:"server"`
	After   int64    `json:"after"`
	Changes []change `json:"changes"`
}
type response struct {
	Server  string   `json:"server"`
	Changes []change `json:"changes"`
	More    bool     `json:"more"`
}

func (s server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.auth != nil && s.connectorHTTP(w, r) {
		return
	}
	if s.web(w, r) {
		return
	}
	if s.auth != nil && s.auth.public(s.db, w, r) {
		return
	}
	s.user.Account = ownerID
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(token) < 32 || len(token) > 256 {
		w.WriteHeader(401)
		return
	}
	if s.remote {
		if r.URL.Path == "/v3/enroll" {
			enroll(s.db, w, r, token)
			return
		}
		if strings.HasPrefix(token, "web_") {
			cookie, e := r.Cookie("__Host-nodeira")
			if e != nil {
				w.WriteHeader(401)
				return
			}
			token = token + "." + cookie.Value
		}
		user, err := authorize(r.Context(), s.db, token)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		if user.Account == "" {
			w.WriteHeader(401)
			return
		}
		s.user = user
		if s.auth != nil && (r.URL.Path == "/v3/backup" || r.URL.Path == "/v3/admin") {
			s.administration(w, r)
			return
		}
		if s.auth != nil && strings.HasPrefix(r.URL.Path, "/v3/auth/") {
			s.privateAuth(w, r)
			return
		}
	} else if s.token == "" || subtle.ConstantTimeCompare([]byte(token), []byte(s.token)) != 1 {
		w.WriteHeader(401)
		return
	}
	if s.integrationHTTP(w, r) {
		return
	}
	if r.URL.Path == "/v3/export" {
		s.exportAccount(w, r)
		return
	}
	if id, ok := strings.CutPrefix(r.URL.Path, "/v3/history/"); ok && uuid.MatchString(id) {
		s.history(w, r, id)
		return
	}
	if id, ok := strings.CutPrefix(r.URL.Path, "/v3/assets/"); ok && uuid.MatchString(id) {
		s.asset(w, r, id)
		return
	}
	if r.URL.Path != "/v3/sync" {
		w.WriteHeader(404)
		return
	}
	if r.Method != "POST" {
		w.WriteHeader(405)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 12<<20))
	if err != nil {
		w.WriteHeader(413)
		return
	}
	var req request
	if json.Unmarshal(body, &req) != nil || req.After < 0 || len(req.Changes) > 128 || len(req.Changes) > 0 && req.Server == "" {
		w.WriteHeader(400)
		return
	}
	result, err := s.exchange(r.Context(), req)
	switch {
	case errors.Is(err, mismatch):
		w.WriteHeader(409)
	case errors.Is(err, invalid):
		w.WriteHeader(400)
	case err != nil:
		databaseFailure(w, r, err)
	default:
		s.releases.announce(w.Header())
		w.Header().Set("Content-Type", "application/json")
		encoder := json.NewEncoder(w)
		encoder.SetEscapeHTML(false)
		encoder.Encode(result)
	}
}

// Disconnecting while a poll is in progress cancels the database query.
// Only suppress that specific case. Deadlines and independent failures
// still need to reach the production monitor.
func databaseFailure(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() == context.Canceled && errors.Is(err, context.Canceled) {
		slog.Debug("client canceled database request")
	} else {
		slog.Error("database request failed", "error", err)
	}
	w.WriteHeader(http.StatusServiceUnavailable)
}

const maxAsset = 64 << 20

// Large transfers may take longer than a regular feed exchange. Bound both
// their duration and the number of full byte arrays held by the server.
var transfers = make(chan struct{}, 2)

func (s server) asset(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method == http.MethodPut && r.ContentLength > maxAsset {
		w.WriteHeader(413)
		return
	}
	// A browser may reopen an offline replica after this URL has been
	// repointed or restored. Check before reading or returning file bytes.
	q := r.URL.Query()
	if q.Has("server") || q.Has("after") {
		after, err := strconv.ParseInt(q.Get("after"), 10, 64)
		if err != nil || after < 0 || !uuid.MatchString(q.Get("server")) {
			w.WriteHeader(400)
			return
		}
		var ok bool
		if err := s.db.QueryRow(r.Context(), "SELECT server_id=$1 AND cursor>=$2 FROM nodeira_pilot.feed WHERE account_id=$3", q.Get("server"), after, s.user.Account).Scan(&ok); err != nil {
			databaseFailure(w, r, err)
			return
		}
		if !ok {
			w.WriteHeader(409)
			return
		}
	}
	select {
	case transfers <- struct{}{}:
		defer func() { <-transfers }()
	default:
		w.Header().Set("Retry-After", "5")
		w.WriteHeader(503)
		return
	}
	control := http.NewResponseController(w)
	deadline := time.Now().Add(3 * time.Minute)
	_ = control.SetWriteDeadline(deadline)
	if r.Method == http.MethodPut {
		_ = control.SetReadDeadline(deadline)
	}

	var data []byte
	var err error
	switch r.Method {
	case "GET":
		err = s.db.QueryRow(r.Context(), "SELECT content FROM nodeira_pilot.assets WHERE id=$1 AND account_id=$2", id, s.user.Account).Scan(&data)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err == nil {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Length", strconv.Itoa(len(data)))
			w.Write(data)
			return
		}
	case "PUT":
		if r.ContentLength >= 0 {
			// net/http bounds the request body at Content-Length.
			data = make([]byte, r.ContentLength)
			if _, err = io.ReadFull(r.Body, data); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
		} else {
			data, err = io.ReadAll(http.MaxBytesReader(w, r.Body, maxAsset))
		}
		if err != nil {
			w.WriteHeader(413)
			return
		}
		tag, insertErr := s.db.Exec(r.Context(), `INSERT INTO nodeira_pilot.assets(id,content,account_id) VALUES($1,$2,$3)
 ON CONFLICT(account_id,id) DO NOTHING`, id, data, s.user.Account)
		err = insertErr
		// A separate statement sees a concurrent insert after the unique
		// constraint waits for it. Never rewrite an immutable asset on retry.
		if err == nil && tag.RowsAffected() == 0 {
			var identical bool
			err = s.db.QueryRow(r.Context(), "SELECT content=$2 FROM nodeira_pilot.assets WHERE id=$1 AND account_id=$3", id, data, s.user.Account).Scan(&identical)
			if err == nil && !identical {
				w.WriteHeader(409)
				return
			}
		}
		if err == nil {
			w.WriteHeader(204)
			return
		}
	default:
		w.WriteHeader(405)
		return
	}
	databaseFailure(w, r, err)
}

// Check the final accepted vault revision once per vault. A concurrent
// metadata write may have lost its revision race even if a page was accepted.
type folderRefs map[string]map[string]bool

func (refs folderRefs) validate(ctx context.Context, tx pgx.Tx, account string) error {
	for vault, required := range refs {
		var payload []byte
		if err := tx.QueryRow(ctx, "SELECT payload FROM nodeira_pilot.versions WHERE account_id=$2 AND id=$1 ORDER BY seq DESC LIMIT 1", vault, account).Scan(&payload); err != nil {
			return err
		}
		var metadata struct{ Folders []struct{ ID string } }
		if json.Unmarshal(payload, &metadata) != nil {
			return invalid
		}
		for _, folder := range metadata.Folders {
			delete(required, folder.ID)
		}
		if len(required) != 0 {
			return invalid
		}
	}
	return nil
}

func appendChange(ctx context.Context, tx pgx.Tx, account string, head *int64, refs folderRefs, c change) error {
	var obj struct {
		Vault   string
		Name    string
		Folders []json.RawMessage
		Entry   *struct {
			Folder string
			Editor struct {
				ID            string
				SchemaVersion int
				Blocks        []json.RawMessage
			}
			File *struct{}
		}
	}
	if !uuid.MatchString(c.ID) || c.Rev < 0 || len(c.Data) > 6<<20 || json.Unmarshal(c.Data, &obj) != nil || !uuid.MatchString(obj.Vault) {
		return invalid
	}
	if c.ID == obj.Vault {
		if obj.Entry != nil || obj.Name == "" || obj.Folders == nil {
			return invalid
		}
	} else {
		if obj.Entry == nil || obj.Entry.Editor.ID != c.ID || obj.Entry.Editor.SchemaVersion != 1 || len(obj.Entry.Editor.Blocks) == 0 {
			return invalid
		}
		var ok bool
		err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM nodeira_pilot.versions WHERE account_id=$4 AND id=$1 AND vault=$1)
 AND ($2 OR EXISTS(SELECT FROM nodeira_pilot.assets WHERE account_id=$4 AND id=$3))`, obj.Vault, obj.Entry.File == nil, c.ID, account).Scan(&ok)
		if err != nil {
			return err
		}
		if !ok {
			return invalid
		}
	}
	var current int64
	var vault string
	var old []byte
	err := tx.QueryRow(ctx, "SELECT seq,vault::text,payload FROM nodeira_pilot.versions WHERE account_id=$2 AND id=$1 ORDER BY seq DESC LIMIT 1", c.ID, account).Scan(&current, &vault, &old)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if vault != "" && vault != obj.Vault {
		return invalid
	}
	// A stale mutation never overwrites a newer revision. Its current value
	// is already in the feed beyond the requesting client's cursor.
	if current != c.Rev || bytes.Equal(old, c.Data) {
		return nil
	}
	if current > 0 && (!preservesTrash(old, c.Data) || (obj.Entry == nil && !preservesSettings(old, c.Data))) {
		return invalid
	}
	if obj.Entry != nil && obj.Entry.Folder != "" {
		if refs[obj.Vault] == nil {
			refs[obj.Vault] = map[string]bool{}
		}
		refs[obj.Vault][obj.Entry.Folder] = true
	}
	*head++
	_, err = tx.Exec(ctx, "INSERT INTO nodeira_pilot.versions(seq,id,vault,payload,account_id) VALUES($1,$2,$3,$4,$5)", *head, c.ID, obj.Vault, []byte(c.Data), account)
	if err == nil && obj.Entry != nil && (bytes.Contains(old, []byte("nodeiraTask")) || bytes.Contains(c.Data, []byte("nodeiraTask"))) {
		return syncTaskAlerts(ctx, tx, account, c)
	}
	return err
}

func (s server) exchange(ctx context.Context, req request) (response, error) {
	account := s.user.Account
	if account == "" && !s.remote {
		account = ownerID
	}
	out := response{Changes: []change{}}
	// Validate before taking the feed lock so a bad batch cannot block writers.
	ids := map[string]bool{}
	for _, c := range req.Changes {
		if ids[c.ID] || c.Rev > req.After || !validRecord(c) {
			return out, invalid
		}
		ids[c.ID] = true
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)
	var head int64
	query := "SELECT server_id::text,cursor FROM nodeira_pilot.feed WHERE account_id=$1"
	if len(req.Changes) > 0 {
		query += " FOR UPDATE"
	}
	if err = tx.QueryRow(ctx, query, account).Scan(&out.Server, &head); err != nil {
		return out, err
	}
	if req.After > head || req.Server != out.Server && (req.Server != "" || req.After != 0) {
		return out, mismatch
	}
	before := head
	refs := folderRefs{}
	for _, c := range req.Changes {
		if err = appendChange(ctx, tx, account, &head, refs, c); err != nil {
			return out, err
		}
	}
	if err = refs.validate(ctx, tx, account); err != nil {
		return out, err
	}
	if head > before {
		if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.feed SET cursor=$1 WHERE account_id=$2", head, account); err != nil {
			return out, err
		}
	}
	if req.After < head {
		rows, err := tx.Query(ctx, `SELECT seq,id::text,payload FROM (
 SELECT DISTINCT ON (id) seq,id,payload FROM nodeira_pilot.versions
 WHERE account_id=$3 AND seq>$1 AND seq<=$2 ORDER BY id,seq DESC
 ) latest ORDER BY seq LIMIT 129`, req.After, head, account)
		if err != nil {
			return out, err
		}
		size := 0
		for rows.Next() {
			var c change
			var data []byte
			if err = rows.Scan(&c.Rev, &c.ID, &data); err != nil {
				rows.Close()
				return out, err
			}
			if len(out.Changes) == 128 || size+len(data) > 8<<20 {
				out.More = true
				break
			}
			c.Data = data
			size += len(data)
			out.Changes = append(out.Changes, c)
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return out, err
		}
	}
	return out, tx.Commit(ctx)
}

// Import the latest v2 snapshot exactly once. Keep every old revision intact.
func migrate(ctx context.Context, db *pgxpool.Pool) error {
	account := ownerID
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, "INSERT INTO nodeira_pilot.feed DEFAULT VALUES ON CONFLICT DO NOTHING")
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	var body []byte
	err = tx.QueryRow(ctx, "SELECT payload FROM nodeira_pilot.revisions ORDER BY rev DESC LIMIT 1").Scan(&body)
	if errors.Is(err, pgx.ErrNoRows) {
		return tx.Commit(ctx)
	}
	if err != nil {
		return err
	}
	var bundle struct {
		Version int
		Vaults  []struct {
			ID, Name, Icon string
			Folders        json.RawMessage
			Entries        []json.RawMessage
		}
		Files map[string][]byte
	}
	if json.Unmarshal(body, &bundle) != nil || bundle.Version != 1 || len(bundle.Vaults) == 0 {
		return invalid
	}
	for id, data := range bundle.Files {
		if _, err = tx.Exec(ctx, "INSERT INTO nodeira_pilot.assets VALUES($1,$2)", id, data); err != nil {
			return err
		}
	}
	var head int64
	refs := folderRefs{}
	for _, v := range bundle.Vaults {
		meta, err := json.Marshal(map[string]any{"vault": v.ID, "name": v.Name, "icon": v.Icon, "folders": v.Folders})
		if err != nil {
			return err
		}
		if err = appendChange(ctx, tx, account, &head, refs, change{v.ID, 0, meta}); err != nil {
			return err
		}
		for _, raw := range v.Entries {
			var e struct{ Editor struct{ ID string } }
			if err = json.Unmarshal(raw, &e); err != nil {
				return err
			}
			data, err := json.Marshal(map[string]any{"vault": v.ID, "entry": raw})
			if err != nil {
				return err
			}
			if err = appendChange(ctx, tx, account, &head, refs, change{e.Editor.ID, 0, data}); err != nil {
				return err
			}
		}
	}
	if err = refs.validate(ctx, tx, account); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.feed SET cursor=$1 WHERE account_id=$2", head, account); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
