package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

type revision struct {
	Rev  int64  `json:"rev"`
	Date string `json:"date"`
}

// Only expose documents, never vault metadata, historical file paths or bytes.
// Clients restore by submitting an ordinary edit against their current base.
func (s server) history(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodGet {
		w.WriteHeader(405)
		return
	}
	serverID := r.URL.Query().Get("server")
	if !uuid.MatchString(serverID) {
		w.WriteHeader(400)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if value := r.URL.Query().Get("rev"); value != "" {
		rev, err := strconv.ParseInt(value, 10, 64)
		if err != nil || rev < 1 {
			w.WriteHeader(400)
			return
		}
		var body []byte
		err = s.db.QueryRow(r.Context(), `SELECT payload FROM nodeira_pilot.versions
      WHERE account_id=$4 AND id=$1 AND vault<>id AND seq=$2 AND EXISTS
      (SELECT FROM nodeira_pilot.feed WHERE account_id=$4 AND server_id=$3)`, id, rev, serverID, s.user.Account).Scan(&body)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		var data struct {
			Entry struct{ Editor json.RawMessage }
		}
		if err != nil || json.Unmarshal(body, &data) != nil || len(data.Entry.Editor) == 0 {
			w.WriteHeader(503)
			return
		}
		w.Write(data.Entry.Editor)
		return
	}
	rows, err := s.db.Query(r.Context(), `SELECT seq,created_at FROM nodeira_pilot.versions
    WHERE account_id=$3 AND id=$1 AND vault<>id AND EXISTS (SELECT FROM nodeira_pilot.feed WHERE account_id=$3 AND server_id=$2)
    ORDER BY seq DESC LIMIT 50`, id, serverID, s.user.Account)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer rows.Close()
	list := []revision{}
	for rows.Next() {
		var n int64
		var at time.Time
		if rows.Scan(&n, &at) != nil {
			w.WriteHeader(503)
			return
		}
		list = append(list, revision{n, at.UTC().Format("2006-01-02 15:04:05")})
	}
	if rows.Err() != nil {
		w.WriteHeader(503)
		return
	}
	json.NewEncoder(w).Encode(list)
}
