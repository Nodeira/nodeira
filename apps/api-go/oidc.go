package main

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"
)

type singleSignOn struct {
	config   oauth2.Config
	verifier *oidc.IDTokenVerifier
}

func configureSSO(ctx context.Context, origin string) (*singleSignOn, error) {
	issuer, id, secret := os.Getenv("NODEIRA_OIDC_ISSUER"), os.Getenv("NODEIRA_OIDC_CLIENT_ID"), os.Getenv("NODEIRA_OIDC_CLIENT_SECRET")
	if issuer == "" && id == "" && secret == "" {
		return nil, nil
	}
	parsed, err := url.Parse(issuer)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" || id == "" || secret == "" {
		return nil, errors.New("supply HTTPS OIDC issuer, client ID and secret together")
	}
	timeout, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	provider, err := oidc.NewProvider(timeout, issuer)
	if err != nil {
		return nil, errors.New("OIDC discovery failed")
	}
	endpoint := provider.Endpoint()
	var meta struct {
		Keys string `json:"jwks_uri"`
	}
	if err := provider.Claims(&meta); err != nil {
		return nil, errors.New("invalid discovery document")
	}
	for _, raw := range []string{endpoint.AuthURL, endpoint.TokenURL, meta.Keys} {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			return nil, errors.New("invalid OIDC endpoint")
		}
	}
	return &singleSignOn{config: oauth2.Config{ClientID: id, ClientSecret: secret, Endpoint: endpoint, RedirectURL: origin + "/v3/auth/callback", Scopes: []string{oidc.ScopeOpenID}}, verifier: provider.Verifier(&oidc.Config{ClientID: id})}, nil
}
func binding(label, verifier string) string {
	return base64.RawURLEncoding.EncodeToString(digest(label + ":" + verifier))
}
func (s *singleSignOn) handle(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		w.WriteHeader(405)
		return
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	cookie := &http.Cookie{Name: "__Host-nodeira-sso", Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode, MaxAge: 300}
	if r.URL.Path == "/v3/auth/oidc" {
		v := oauth2.GenerateVerifier()
		cookie.Value = v
		http.SetCookie(w, cookie)
		location := s.config.AuthCodeURL(binding("state", v), oidc.Nonce(binding("nonce", v)), oauth2.S256ChallengeOption(v))
		http.Redirect(w, r, location, 302)
		return
	}
	c, err := r.Cookie(cookie.Name)
	cookie.MaxAge = -1
	http.SetCookie(w, cookie)
	fail := func() { http.Error(w, "SSO failed. Check your linked identity and try again.", 401) }
	if err != nil || c.Value == "" || subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("state")), []byte(binding("state", c.Value))) != 1 || r.URL.Query().Get("code") == "" {
		fail()
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	tokens, err := s.config.Exchange(ctx, r.URL.Query().Get("code"), oauth2.VerifierOption(c.Value))
	if err != nil {
		fail()
		return
	}
	raw, _ := tokens.Extra("id_token").(string)
	claims, err := s.verifier.Verify(ctx, raw)
	if err != nil || claims.Nonce != binding("nonce", c.Value) || claims.Subject == "" {
		fail()
		return
	}
	var id string
	var hash []byte
	err = db.QueryRow(ctx, `SELECT id::text,password_hash FROM nodeira_pilot.accounts WHERE issuer=$1 AND subject=$2`, claims.Issuer, claims.Subject).Scan(&id, &hash)
	if errors.Is(err, pgx.ErrNoRows) {
		fail()
		return
	}
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	handle, err := webSession(db, w, r, id, hash, false)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	http.Redirect(w, r, "/#signed="+handle, 303)
}
