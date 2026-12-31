package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Pre-register both public clients. Only the Codex loopback port varies.
const codexClient = "nodeira-codex"

func validCallback(client, redirect string) bool {
	if client == chatClient {
		return redirect == chatCallback
	}
	if client != codexClient {
		return false
	}
	port, ok := strings.CutPrefix(redirect, "http://127.0.0.1:")
	if !ok {
		return false
	}
	port, ok = strings.CutSuffix(port, "/callback")
	n, err := strconv.ParseUint(port, 10, 16)
	return ok && err == nil && n > 0 && strconv.FormatUint(n, 10) == port
}

const chatClient = "https://chatgpt.com/oauth/client.json"
const chatCallback = "https://chatgpt.com/connector_platform_oauth_redirect"
const connectorScope = "nodeira"

var challengePattern = regexp.MustCompile("^[A-Za-z0-9_-]{43}$")
var verifierPattern = regexp.MustCompile("^[A-Za-z0-9._~-]{43,128}$")

func validAuthorization(q url.Values, origin string) bool {
	for _, v := range q {
		if len(v) != 1 {
			return false
		}
	}
	return validCallback(q.Get("client_id"), q.Get("redirect_uri")) && q.Get("response_type") == "code" &&
		q.Get("resource") == origin+"/mcp" && q.Get("state") != "" && len(q.Get("state")) <= 2048 &&
		(q.Get("scope") == "" || q.Get("scope") == connectorScope) && q.Get("code_challenge_method") == "S256" && challengePattern.MatchString(q.Get("code_challenge"))
}

func (s server) connectorHTTP(w http.ResponseWriter, r *http.Request) bool {
	o := s.auth.origin
	if r.URL.Path == "/mcp" || r.URL.Path == "/oauth/token" || r.URL.Path == "/oauth/authorize" {
		p, err := policy(r.Context(), s.db)
		if err != nil {
			databaseFailure(w, r, err)
			return true
		}
		if !p.MCP {
			w.WriteHeader(403)
			return true
		}
	}
	switch r.URL.Path {
	case "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource":
		replyJSON(w, object{"resource": o + "/mcp", "authorization_servers": []string{o}, "scopes_supported": []string{connectorScope}, "bearer_methods_supported": []string{"header"}})
	case "/.well-known/oauth-authorization-server":
		replyJSON(w, object{"issuer": o, "authorization_endpoint": o + "/oauth/authorize", "token_endpoint": o + "/oauth/token",
			"client_id_metadata_document_supported": true, "authorization_response_iss_parameter_supported": true,
			"scopes_supported": []string{connectorScope}, "grant_types_supported": []string{"authorization_code", "refresh_token"},
			"response_types_supported": []string{"code"}, "token_endpoint_auth_methods_supported": []string{"none"}, "code_challenge_methods_supported": []string{"S256"}})
	case "/oauth/authorize":
		if r.Method != "GET" || len(r.URL.RawQuery) > 8192 || !validAuthorization(r.URL.Query(), o) {
			w.WriteHeader(400)
			break
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		http.Redirect(w, r, "/#oauth?"+r.URL.Query().Encode(), 302)
	case "/oauth/token":
		s.exchangeCode(w, r)
	case "/mcp":
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer mcp_")
		var g grant
		err := pgx.ErrNoRows
		if ok && len(token) >= 52 && len(token) <= 256 {
			err = s.db.QueryRow(r.Context(), `SELECT id::text,account_id::text,vaults::text[],writable FROM nodeira_pilot.connectors
     WHERE access_hash=$1 AND issuer=$2 AND access_until>now() AND expires>now() AND revoked IS NULL`, digest("mcp_"+token), o).Scan(&g.ID, &g.Account, &g.Vaults, &g.Write)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			w.Header().Set("WWW-Authenticate", `Bearer resource_metadata="`+o+`/.well-known/oauth-protected-resource/mcp", scope="nodeira"`)
			w.WriteHeader(401)
			break
		}
		if err != nil {
			databaseFailure(w, r, err)
			break
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		s.serveMCP(w, r, g)
	default:
		return false
	}
	return true
}

func (s server) exchangeCode(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	fail := func(code string) { w.WriteHeader(400); replyJSON(w, object{"error": code}) }
	r.Body = http.MaxBytesReader(w, r.Body, 16384)
	if r.Method != "POST" || r.ParseForm() != nil {
		fail("invalid_request")
		return
	}
	for _, v := range r.PostForm {
		if len(v) != 1 {
			fail("invalid_request")
			return
		}
	}
	f := r.PostForm.Get
	origin := s.auth.origin
	client := f("client_id")
	if (client != chatClient && client != codexClient) || f("scope") != "" && f("scope") != connectorScope {
		fail("invalid_client")
		return
	}
	resource := f("resource")
	if resource != origin+"/mcp" && !(f("grant_type") == "refresh_token" && resource == "") {
		fail("invalid_target")
		return
	}
	access := "mcp_" + rand.Text() + rand.Text()
	refresh := "refresh_" + rand.Text() + rand.Text()
	sql := `UPDATE nodeira_pilot.connectors SET code_hash=NULL,challenge=NULL,access_hash=$1,refresh_hash=$2,
 access_until=now()+interval '1 hour',expires=now()+interval '30 days' WHERE issuer=$3 AND revoked IS NULL AND expires>now() AND `
	args := []any{digest(access), digest(refresh), origin}
	switch f("grant_type") {
	case "authorization_code":
		if !validCallback(client, f("redirect_uri")) || !verifierPattern.MatchString(f("code_verifier")) {
			fail("invalid_grant")
			return
		}
		sql += "code_hash=$4 AND challenge=$5 AND client_id=$6 AND redirect_uri=$7"
		args = append(args, digest(f("code")), oauth2.S256ChallengeFromVerifier(f("code_verifier")), client, f("redirect_uri"))
	case "refresh_token":
		sql += "refresh_hash=$4 AND client_id=$5"
		args = append(args, digest(f("refresh_token")), client)
	default:
		fail("unsupported_grant_type")
		return
	}
	// Preserve the token family so replay of a rotated credential revokes the connection.
	if f("grant_type") == "refresh_token" {
		sql = "WITH rotated AS (" + sql + " RETURNING id) INSERT INTO nodeira_pilot.spent_refresh(digest,connector) SELECT $4,id FROM rotated"
	}
	tag, err := s.db.Exec(r.Context(), sql, args...)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	if tag.RowsAffected() != 1 {
		if f("grant_type") == "refresh_token" {
			if _, err = s.db.Exec(r.Context(), "UPDATE nodeira_pilot.connectors SET revoked=now() WHERE issuer=$1 AND client_id=$3 AND id=(SELECT connector FROM nodeira_pilot.spent_refresh WHERE digest=$2)", origin, digest(f("refresh_token")), client); err != nil {
				databaseFailure(w, r, err)
				return
			}
		}
		fail("invalid_grant")
		return
	}
	replyJSON(w, object{"token_type": "Bearer", "expires_in": 3600, "access_token": access, "refresh_token": refresh, "scope": connectorScope, "resource": origin + "/mcp"})
}

func (s server) connections(r *http.Request) (any, error) {
	ctx := r.Context()
	account := s.user.Account
	origin := s.auth.origin
	if r.Method == "GET" {
		var result json.RawMessage
		err := s.db.QueryRow(ctx, `SELECT coalesce(json_agg(json_build_object('id',id,'client',client_id,'vaults',vaults,'write',writable,'created',created,'last',last_used,
 'recent',(SELECT json_agg(e) FROM (SELECT tool,at FROM nodeira_pilot.connector_events WHERE connector=c.id ORDER BY at DESC LIMIT 10)e))), '[]')
 FROM nodeira_pilot.connectors c WHERE account_id=$1 AND issuer=$2 AND revoked IS NULL AND expires>now() AND access_hash IS NOT NULL`, account, origin).Scan(&result)
		return result, err
	}
	var req struct {
		Action, ID, Query string
		Vaults            []string
		Write             bool
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		return nil, invalid
	}
	if req.Action == "revoke" && uuid.MatchString(req.ID) {
		_, err := s.db.Exec(ctx, "UPDATE nodeira_pilot.connectors SET revoked=now() WHERE id=$1 AND account_id=$2", req.ID, account)
		return object{"revoked": true}, err
	}
	if s.user.Kind != "web" {
		return nil, invalid
	}
	q, err := url.ParseQuery(req.Query)
	if err != nil || !validAuthorization(q, origin) {
		return nil, invalid
	}
	out := url.Values{"state": {q.Get("state")}, "iss": {origin}}
	switch req.Action {
	case "deny":
		out.Set("error", "access_denied")
	case "approve":
		p, err := policy(ctx, s.db)
		if err != nil {
			return nil, err
		}
		if !p.MCP {
			return nil, invalid
		}
		if len(req.Vaults) == 0 || len(req.Vaults) > 100 {
			return nil, invalid
		}
		for _, v := range req.Vaults {
			if !uuid.MatchString(v) {
				return nil, invalid
			}
		}
		code := rand.Text() + rand.Text()
		tag, err := s.db.Exec(ctx, `INSERT INTO nodeira_pilot.connectors(account_id,vaults,writable,issuer,code_hash,challenge,client_id,redirect_uri)
   SELECT $1,$2::uuid[],$3,$4,$5,$6,$8,$9 WHERE (SELECT count(DISTINCT id) FROM nodeira_pilot.versions WHERE account_id=$1 AND vault=id AND id=ANY($2))=cardinality($2)
   AND EXISTS(SELECT FROM nodeira_pilot.devices WHERE account_id=$1 AND id=$7 AND revoked_at IS NULL)`, account, req.Vaults, req.Write, origin, digest(code), q.Get("code_challenge"), s.user.ID, q.Get("client_id"), q.Get("redirect_uri"))
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() != 1 {
			return nil, invalid
		}
		out.Set("code", code)
	default:
		return nil, invalid
	}
	return object{"redirect": q.Get("redirect_uri") + "?" + out.Encode()}, nil
}
