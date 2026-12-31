package main

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/go-jose/go-jose/v4"
	"golang.org/x/oauth2"
)

// A local token endpoint signs short-lived fixture identities. Exercise the
// real code exchange and ID token verifier without contacting an IdP.
func TestOIDCSignIn(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	const issuer = "https://identity.example.org"
	if err := provisionAccount(ctx, db, "test", []string{"create", "test"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	if err := manageAccount(ctx, db, []string{"link", "test", issuer, "linked"}); err != nil {
		t.Fatal(err)
	}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, nil)
	if err != nil {
		t.Fatal(err)
	}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v := r.FormValue("code_verifier")
		if v == "" {
			t.Error("missing PKCE")
			w.WriteHeader(400)
			return
		}
		sub, nonce := "linked", binding("nonce", v)
		switch r.FormValue("code") {
		case "unknown":
			sub = "unknown"
		case "wrong":
			nonce = "incorrect"
		}
		claims, _ := json.Marshal(map[string]any{"iss": issuer, "aud": "nodeira", "exp": time.Now().Add(time.Minute).Unix(), "sub": sub, "nonce": nonce, "email": "test"})
		signed, err := signer.Sign(claims)
		if err != nil {
			t.Error(err)
			return
		}
		token, err := signed.CompactSerialize()
		if err != nil {
			t.Error(err)
			return
		}
		replyJSON(w, map[string]string{"id_token": token, "access_token": "test-only", "token_type": "Bearer"})
	}))
	defer provider.Close()
	sso := singleSignOn{config: oauth2.Config{ClientID: "nodeira", ClientSecret: "fixture", Endpoint: oauth2.Endpoint{AuthURL: issuer + "/login", TokenURL: provider.URL}, RedirectURL: "https://notes.example.org/v3/auth/callback"},
		verifier: oidc.NewVerifier(issuer, &oidc.StaticKeySet{PublicKeys: []crypto.PublicKey{&key.PublicKey}}, &oidc.Config{ClientID: "nodeira"})}
	for _, code := range []string{"unknown", "wrong", "state", "valid"} {
		start := httptest.NewRecorder()
		sso.handle(db, start, httptest.NewRequest("GET", "/v3/auth/oidc", nil))
		u, err := url.Parse(start.Header().Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		c := start.Result().Cookies()[0]
		if u.Query().Get("code_challenge") != oauth2.S256ChallengeFromVerifier(c.Value) || u.Query().Get("nonce") == "" {
			t.Fatal("bad authorization parameters")
		}
		state := u.Query().Get("state")
		if code == "state" {
			state = "bad"
		}
		req := httptest.NewRequest("GET", "/v3/auth/callback?code="+code+"&state="+state, nil)
		req.AddCookie(c)
		out := httptest.NewRecorder()
		sso.handle(db, out, req)
		if code != "valid" {
			if out.Code != 401 {
				t.Fatalf("accepted invalid %s", code)
			}
		} else if out.Code != 303 || !strings.HasPrefix(out.Header().Get("Location"), "/#signed=web_") {
			t.Fatalf("SSO failed %d", out.Code)
		}
	}
}
