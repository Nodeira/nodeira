package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"os"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

var errSetupClosed = errors.New("first account already provisioned")

// A migrated vault may already contain notes. Activate only its reserved
// identity, and never offer ownership when another account exists.
const setupEligible = `SELECT
 EXISTS(SELECT 1 FROM nodeira_pilot.accounts WHERE id=$1 AND username IS NULL AND password_hash IS NULL AND issuer IS NULL)
 AND NOT EXISTS(SELECT 1 FROM nodeira_pilot.accounts WHERE id<>$1)`

func configuredSetup() ([]byte, error) {
	token := os.Getenv("NODEIRA_SETUP_TOKEN")
	if token == "" {
		return nil, nil
	}
	if len(token) < 32 || len(token) > 256 || strings.ContainsAny(token, " \t\r\n") || os.Getenv("NODEIRA_BOOTSTRAP_USER") != "" || os.Getenv("NODEIRA_BOOTSTRAP_PASSWORD") != "" {
		return nil, errors.New("use a separate random NODEIRA_SETUP_TOKEN of 32 to 256 characters without bootstrap credentials")
	}
	for _, key := range []string{"NODEIRA_SYNC_TOKEN", "NODEIRA_NTFY_KEY", "NODEIRA_OIDC_CLIENT_SECRET"} {
		if token == os.Getenv(key) {
			return nil, errors.New("do not reuse another service secret as NODEIRA_SETUP_TOKEN")
		}
	}
	return digest(token), nil
}

func (a *authService) setupAvailable(ctx context.Context, db *pgxpool.Pool) (bool, error) {
	if len(a.setupDigest) == 0 {
		return false, nil
	}
	var ok bool
	err := db.QueryRow(ctx, setupEligible, ownerID).Scan(&ok)
	return ok, err
}

func (a *authService) setup(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request) {
	if len(a.setupDigest) == 0 {
		w.WriteHeader(404)
		return
	}
	if r.Header.Get("Origin") != a.origin || r.URL.RawQuery != "" {
		w.WriteHeader(403)
		return
	}
	req, ok := a.read(w, r)
	if !ok {
		return
	}
	if subtle.ConstantTimeCompare(a.setupDigest, digest(req.SetupToken)) != 1 {
		w.WriteHeader(403)
		return
	}
	name := strings.ToLower(strings.TrimSpace(req.Username))
	if !accountName.MatchString(name) || len(req.Password) < 15 || len(req.Password) > 1024 || strings.ContainsAny(req.Password, "\r\n") || req.Password == req.SetupToken {
		w.WriteHeader(400)
		return
	}
	available, err := a.setupAvailable(r.Context(), db)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	if !available {
		w.WriteHeader(409)
		return
	}
	select {
	case a.passwords <- struct{}{}:
		defer func() { <-a.passwords }()
	default:
		w.WriteHeader(429)
		return
	}
	hash := passwordHash(req.Password)
	err = provisionAccount(r.Context(), db, name, []string{"setup"}, hash)
	if errors.Is(err, errSetupClosed) {
		w.WriteHeader(409)
		return
	}
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	handle, err := webSession(db, w, r, ownerID, hash, req.Remember)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	replyJSON(w, map[string]string{"token": handle})
}
