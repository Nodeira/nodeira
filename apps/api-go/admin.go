package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type serverPolicy struct {
	Origin      string `json:"origin"`
	MCP         bool   `json:"mcp"`
	NativeLogin bool   `json:"nativeLogin"`
}

func policy(ctx context.Context, db *pgxpool.Pool) (serverPolicy, error) {
	var p serverPolicy
	err := db.QueryRow(ctx, "SELECT coalesce(ntfy_origin,$1),mcp,native_login FROM nodeira_pilot.server_settings", ntfyOrigin()).Scan(&p.Origin, &p.MCP, &p.NativeLogin)
	return p, err
}

func (s server) administration(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	backup := r.URL.Path == "/v3/backup"
	if s.user.Kind != "web" && s.user.Kind != "native" {
		w.WriteHeader(403)
		return
	}
	if r.Method != "POST" && (backup || r.Method != "GET") {
		w.WriteHeader(405)
		return
	}
	var hash []byte
	var admin bool
	err := s.db.QueryRow(ctx, "SELECT administrator,password_hash FROM nodeira_pilot.accounts WHERE id=$1", s.user.Account).Scan(&admin, &hash)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	if !admin {
		w.WriteHeader(403)
		return
	}
	if r.Method == "GET" {
		var users json.RawMessage
		var size int64
		var migration int
		err = s.db.QueryRow(ctx, `SELECT pg_database_size(current_database()),(SELECT max(version) FROM nodeira_pilot.migrations),
  coalesce(json_agg(json_build_object('username',username,'admin',administrator,'owner',id=$1,'current',id=$2) ORDER BY username),'[]')
  FROM nodeira_pilot.accounts WHERE username IS NOT NULL`, ownerID, s.user.Account).Scan(&size, &migration, &users)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		p, err := policy(ctx, s.db)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		_, keyErr := ntfyCipher()
		replyJSON(w, object{"users": users, "owner": s.user.Account == ownerID, "policy": p, "bytes": size, "schema": migration, "version": serverVersion, "desktop": s.releases.desktop, "android": s.releases.android, "oidc": s.auth.oidc != nil, "tokenStorage": keyErr == nil})
		return
	}
	if (s.user.Kind == "web" && r.Header.Get("Origin") != s.auth.origin) || (s.user.Kind == "native" && r.Header.Get("Origin") != "") || r.URL.RawQuery != "" {
		w.WriteHeader(403)
		return
	}
	req, ok := s.auth.read(w, r)
	if !ok {
		return
	}
	if req.Password == "" || len(req.Password) > 1024 {
		w.WriteHeader(403)
		return
	}
	if !s.auth.allow("admin:" + s.user.Account) {
		w.WriteHeader(429)
		return
	}
	select {
	case s.auth.passwords <- struct{}{}:
	default:
		w.WriteHeader(429)
		return
	}
	verified := verifyPassword(req.Password, hash)
	<-s.auth.passwords
	if !verified {
		w.WriteHeader(403)
		return
	}
	var allowed bool
	err = s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM nodeira_pilot.accounts a JOIN nodeira_pilot.devices d ON a.id=d.account_id
 WHERE a.id=$1 AND a.administrator AND a.password_hash=$2 AND d.id=$3 AND d.revoked_at IS NULL AND d.valid_until>now())`, s.user.Account, hash, s.user.ID).Scan(&allowed)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	if !allowed {
		w.WriteHeader(403)
		return
	}
	if backup {
		serveDatabase(w, r)
		return
	}
	if s.user.Account != ownerID && req.Action != "create" && req.Action != "reset" {
		w.WriteHeader(403)
		return
	}
	name := strings.ToLower(strings.TrimSpace(req.Username))
	switch req.Action {
	case "settings":
		if req.Policy == nil {
			w.WriteHeader(400)
			return
		}
		p := req.Policy
		p.Origin = strings.TrimSuffix(strings.TrimSpace(p.Origin), "/")
		if p.Origin != "" && (!strings.HasPrefix(p.Origin, "https://") || !validPublicHost(strings.TrimPrefix(p.Origin, "https://"))) {
			w.WriteHeader(400)
			return
		}
		_, err = s.db.Exec(ctx, "UPDATE nodeira_pilot.server_settings SET ntfy_origin=$1,mcp=$2,native_login=$3", p.Origin, p.MCP, p.NativeLogin)
	case "create", "reset", "promote", "demote":
		if !accountName.MatchString(name) {
			w.WriteHeader(400)
			return
		}
		var newHash []byte
		if req.Action == "create" || req.Action == "reset" {
			if len(req.NewPassword) < 15 || len(req.NewPassword) > 1024 || strings.ContainsAny(req.NewPassword, "\r\n") {
				w.WriteHeader(400)
				return
			}
			select {
			case s.auth.passwords <- struct{}{}:
			default:
				w.WriteHeader(429)
				return
			}
			newHash = passwordHash(req.NewPassword)
			<-s.auth.passwords
		}
		action := req.Action
		if action == "reset" {
			if s.user.Account != ownerID {
				action = "reset-member"
			} else {
				action = "reset-other"
			}
		}
		err = provisionAccount(ctx, s.db, name, []string{action}, newHash)
		if errors.Is(err, errAccountChange) && action == "reset-member" {
			w.WriteHeader(403)
			return
		}
	default:
		w.WriteHeader(400)
		return
	}
	if errors.Is(err, errAccountChange) || errors.Is(err, pgx.ErrNoRows) {
		w.WriteHeader(409)
		return
	}
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	replyJSON(w, object{"ok": true})
}
