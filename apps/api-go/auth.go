package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"image/jpeg"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type authorization struct {
	secret, label, session string
	deadline               time.Time
}
type authService struct {
	origin      string
	setupDigest []byte
	oidc        *singleSignOn
	passwords   chan struct{}
	mu          sync.Mutex
	requests    map[string]*authorization
	attempts    map[string]int
	reset       time.Time
}

func configureAuth(ctx context.Context, origin string) (*authService, error) {
	oidc, err := configureSSO(ctx, origin)
	if err != nil {
		return nil, err
	}
	setup, err := configuredSetup()
	if err != nil {
		return nil, err
	}
	return &authService{setupDigest: setup, origin: origin, oidc: oidc, passwords: make(chan struct{}, 2), requests: map[string]*authorization{}}, nil
}

// Bound both the memory cost of Argon2 and the number of attempts per minute.
// No trust in client-supplied IP headers. This limit is per server process.
func (a *authService) allow(name string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if time.Now().After(a.reset) {
		a.reset = time.Now().Add(time.Minute)
		a.attempts = map[string]int{}
	}
	if a.attempts[""] >= 60 || a.attempts[name] >= 8 {
		return false
	}
	a.attempts[""]++
	a.attempts[name]++
	return true
}

type authRequest struct {
	Action, NewPassword                                      string
	Policy                                                   *serverPolicy
	Avatar                                                   *[]byte
	SetupToken, Username, Password, Code, Secret, Device, ID string
	Remember                                                 bool
}

func (a *authService) read(w http.ResponseWriter, r *http.Request) (authRequest, bool) {
	var req authRequest
	contentType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if r.Method != "POST" || err != nil || contentType != "application/json" || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin) {
		w.WriteHeader(403)
		return req, false
	}
	limit := int64(4096)
	if r.URL.Path == "/v3/auth/avatar" {
		limit = 180 << 10
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(&req) != nil {
		w.WriteHeader(400)
		return req, false
	}
	return req, true
}
func replyJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
func (a *authService) public(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request) bool {
	switch r.URL.Path {
	case "/v3/auth/options":
		enabled, err := a.setupAvailable(r.Context(), db)
		if err != nil {
			databaseFailure(w, r, err)
			return true
		}
		replyJSON(w, map[string]bool{"oidc": a.oidc != nil, "setup": enabled})
	case "/v3/auth/setup":
		a.setup(db, w, r)
	case "/v3/auth/oidc", "/v3/auth/callback":
		if a.oidc == nil {
			w.WriteHeader(404)
		} else {
			a.oidc.handle(db, w, r)
		}
	case "/v3/auth/login", "/v3/auth/native", "/v3/auth/start", "/v3/auth/poll":
		req, ok := a.read(w, r)
		if !ok {
			return true
		}
		switch r.URL.Path {
		case "/v3/auth/login", "/v3/auth/native":
			a.login(db, w, r, req)
		case "/v3/auth/start":
			a.start(w, req)
		case "/v3/auth/poll":
			a.poll(db, w, r, req)
		}
	default:
		return false
	}
	return true
}

func (a *authService) login(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request, req authRequest) {
	native := r.URL.Path == "/v3/auth/native"
	if native && (r.Header.Get("Origin") != "" || (req.Device != "Desktop" && req.Device != "Android")) {
		w.WriteHeader(400)
		return
	}
	if native {
		p, err := policy(r.Context(), db)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		if !p.NativeLogin {
			w.WriteHeader(403)
			return
		}
	}
	name := strings.ToLower(strings.TrimSpace(req.Username))
	if !accountName.MatchString(name) || len(req.Password) > 1024 {
		w.WriteHeader(401)
		return
	}
	if !a.allow(name) {
		w.WriteHeader(429)
		return
	}
	select {
	case a.passwords <- struct{}{}:
		defer func() { <-a.passwords }()
	default:
		w.WriteHeader(429)
		return
	}
	var hash []byte
	var id string
	err := db.QueryRow(r.Context(), "SELECT id::text,password_hash FROM nodeira_pilot.accounts WHERE username=$1", name).Scan(&id, &hash)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		databaseFailure(w, r, err)
		return
	}
	if !verifyPassword(req.Password, hash) || err != nil {
		w.WriteHeader(401)
		return
	}
	if native {
		token := rand.Text() + rand.Text()
		var feed string
		// Recheck the password verifier at issuance in case of a concurrent reset.
		err = db.QueryRow(r.Context(), `WITH issued AS (
          INSERT INTO nodeira_pilot.devices(account_id,label,kind,digest,valid_until)
          SELECT id,$2,'native',$3,now()+interval '90 days' FROM nodeira_pilot.accounts
          WHERE id=$1 AND password_hash=$4 RETURNING account_id
        ) SELECT server_id::text FROM nodeira_pilot.feed JOIN issued USING(account_id)`, id, req.Device, digest(token), hash).Scan(&feed)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(401)
			return
		}
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		replyJSON(w, map[string]string{"token": token, "server": feed})
		return
	}
	token, err := webSession(db, w, r, id, hash, req.Remember)
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	replyJSON(w, map[string]string{"token": token})
}

// A public handle identifies the local replica. Only the cookie completes it.
func webSession(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request, id string, hash []byte, remember bool) (string, error) {
	handle, proof := "web_"+rand.Text()+rand.Text(), rand.Text()+rand.Text()
	tag, err := db.Exec(r.Context(), `INSERT INTO nodeira_pilot.devices(account_id,label,kind,digest,valid_until)
 SELECT id,'Browser','web',$2,now()+interval '30 days' FROM nodeira_pilot.accounts WHERE id=$1 AND password_hash=$3`, id, digest(handle+"."+proof), hash)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() != 1 {
		return "", errors.New("sign-in changed")
	}
	age := 0
	if remember {
		age = 30 * 86400
	}
	http.SetCookie(w, &http.Cookie{Name: "__Host-nodeira", Value: proof, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode, MaxAge: age})
	return handle, nil
}

func (a *authService) start(w http.ResponseWriter, req authRequest) {
	if req.Device != "Desktop" && req.Device != "Android" {
		w.WriteHeader(400)
		return
	}
	a.mu.Lock()
	for code, p := range a.requests {
		if time.Now().After(p.deadline) {
			delete(a.requests, code)
		}
	}
	if len(a.requests) >= 256 {
		a.mu.Unlock()
		w.WriteHeader(429)
		return
	}
	code := strings.ToUpper(rand.Text()[:10])
	for a.requests[code] != nil {
		code = strings.ToUpper(rand.Text()[:10])
	}
	secret := rand.Text() + rand.Text()
	a.requests[code] = &authorization{secret: secret, label: req.Device, deadline: time.Now().Add(5 * time.Minute)}
	a.mu.Unlock()
	replyJSON(w, map[string]string{"code": code, "secret": secret})
}
func (a *authService) poll(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request, req authRequest) {
	a.mu.Lock()
	p := a.requests[req.Code]
	if p == nil || p.secret != req.Secret || time.Now().After(p.deadline) {
		a.mu.Unlock()
		w.WriteHeader(410)
		return
	}
	if p.session == "" {
		a.mu.Unlock()
		w.WriteHeader(202)
		return
	}
	delete(a.requests, req.Code)
	a.mu.Unlock()
	token := rand.Text() + rand.Text()
	var feed string
	err := db.QueryRow(r.Context(), `WITH issued AS (
 INSERT INTO nodeira_pilot.devices(account_id,label,kind,digest,valid_until)
 SELECT account_id,$2,'native',$3,now()+interval '90 days' FROM nodeira_pilot.devices
 WHERE id=$1 AND revoked_at IS NULL AND valid_until>now() AND kind='web' RETURNING account_id)
 SELECT server_id::text FROM nodeira_pilot.feed JOIN issued USING(account_id)`, p.session, p.label, digest(token)).Scan(&feed)
	if errors.Is(err, pgx.ErrNoRows) {
		w.WriteHeader(410)
		return
	}
	if err != nil {
		databaseFailure(w, r, err)
		return
	}
	replyJSON(w, map[string]string{"token": token, "server": feed})
}

func (s server) privateAuth(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v3/auth/profile" && r.Method == "GET" && s.user.Kind == "native" {
		var username string
		var admin bool
		var avatar []byte
		if err := s.db.QueryRow(r.Context(), "SELECT coalesce(username,''), administrator,avatar FROM nodeira_pilot.accounts WHERE id=$1", s.user.Account).Scan(&username, &admin, &avatar); err != nil {
			databaseFailure(w, r, err)
			return
		}
		replyJSON(w, object{"username": username, "admin": admin, "avatar": avatar})
		return
	}
	req, ok := s.auth.read(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	u := s.user
	if r.URL.Path == "/v3/auth/logout" {
		_, err := s.db.Exec(ctx, "UPDATE nodeira_pilot.devices SET revoked_at=now() WHERE id=$1", u.ID)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		if u.Kind == "web" {
			http.SetCookie(w, &http.Cookie{Name: "__Host-nodeira", Path: "/", MaxAge: -1, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode})
		}
		w.WriteHeader(204)
		return
	}
	if u.Kind != "web" && !(u.Kind == "native" && r.URL.Path == "/v3/auth/avatar") {
		w.WriteHeader(403)
		return
	}
	switch r.URL.Path {
	case "/v3/auth/approve":
		code := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(req.Code), "-", ""))
		s.auth.mu.Lock()
		p := s.auth.requests[code]
		if p == nil || p.session != "" || time.Now().After(p.deadline) {
			s.auth.mu.Unlock()
			w.WriteHeader(410)
			return
		}
		p.session = u.ID
		s.auth.mu.Unlock()
		w.WriteHeader(204)
	case "/v3/auth/avatar":
		if req.Avatar == nil || len(*req.Avatar) > 128<<10 {
			w.WriteHeader(400)
			return
		}
		var photo []byte
		if len(*req.Avatar) > 0 {
			// Only keep a re-encoded thumbnail, without original file metadata.
			src := bytes.NewReader(*req.Avatar)
			cfg, err := jpeg.DecodeConfig(src)
			if err != nil || cfg.Width != 256 || cfg.Height != 256 {
				w.WriteHeader(400)
				return
			}
			img, err := jpeg.Decode(bytes.NewReader(*req.Avatar))
			var buf bytes.Buffer
			if err != nil || jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}) != nil {
				w.WriteHeader(400)
				return
			}
			photo = buf.Bytes()
		}
		if _, err := s.db.Exec(ctx, "UPDATE nodeira_pilot.accounts SET avatar=$1 WHERE id=$2", photo, u.Account); err != nil {
			databaseFailure(w, r, err)
			return
		}
		replyJSON(w, object{"avatar": photo})
	case "/v3/auth/sessions":
		rows, err := s.db.Query(ctx, `SELECT id::text,label,id=$2,last_seen_at,valid_until,
 (SELECT username FROM nodeira_pilot.accounts WHERE id=$1),(SELECT administrator FROM nodeira_pilot.accounts WHERE id=$1), CASE WHEN id=$2 THEN (SELECT avatar FROM nodeira_pilot.accounts WHERE id=$1) END FROM nodeira_pilot.devices
 WHERE account_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now()) AND (valid_until IS NULL OR valid_until>now()) ORDER BY created_at DESC`, u.Account, u.ID)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		defer rows.Close()
		var list []map[string]any
		for rows.Next() {
			var id, name, username string
			var current, admin bool
			var avatar []byte
			var seen, until *time.Time
			if err = rows.Scan(&id, &name, &current, &seen, &until, &username, &admin, &avatar); err != nil {
				databaseFailure(w, r, err)
				return
			}
			list = append(list, map[string]any{"id": id, "name": name, "username": username, "admin": admin, "avatar": avatar, "current": current, "seen": seen, "until": until})
		}
		if rows.Err() != nil {
			databaseFailure(w, r, rows.Err())
			return
		}
		replyJSON(w, list)
	case "/v3/auth/revoke":
		if !uuid.MatchString(req.ID) {
			w.WriteHeader(400)
			return
		}
		_, err := s.db.Exec(ctx, "UPDATE nodeira_pilot.devices SET revoked_at=now() WHERE account_id=$1 AND id=$2", u.Account, req.ID)
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		w.WriteHeader(204)
	case "/v3/auth/qr":
		grant := "invite_" + rand.Text() + rand.Text()
		_, err := s.db.Exec(ctx, `INSERT INTO nodeira_pilot.devices(account_id,label,kind,digest,expires_at,valid_until) VALUES($1,'Android QR','native',$2,now()+interval '10 minutes',now()+interval '90 days')`, u.Account, digest(grant))
		if err != nil {
			databaseFailure(w, r, err)
			return
		}
		raw, _ := json.Marshal(credentials{URL: s.auth.origin, Token: grant})
		image, err := pairingPNG(raw)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(image)
	default:
		w.WriteHeader(404)
	}
}
