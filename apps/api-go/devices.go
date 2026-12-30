package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/skip2/go-qrcode"
)

//go:embed devices.sql
var devicesSchema string

type credentials struct {
	URL   string `json:"url"`
	CA    string `json:"ca,omitempty"`
	Token string `json:"token"`
}

func digest(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func issue(ctx context.Context, db *pgxpool.Pool, label string, temporary bool) (string, string, error) {
	label = strings.TrimSpace(label)
	if len(label) == 0 || len(label) > 100 || strings.IndexFunc(label, unicode.IsControl) >= 0 {
		return "", "", errors.New("invalid device name")
	}
	token := rand.Text() + rand.Text()
	if temporary {
		token = "invite_" + token
	}
	var id string
	err := db.QueryRow(ctx, `INSERT INTO nodeira_pilot.devices(label,digest,expires_at)
        VALUES($1,$2,CASE WHEN $3 THEN now()+interval '10 minutes' END) RETURNING id::text`, label, digest(token), temporary).Scan(&id)
	return id, token, err
}

// Enrollment grants are single-use. Atomic replacement ensures that two scans
// racing for the same invitation cannot both receive access.
func enroll(db *pgxpool.Pool, w http.ResponseWriter, r *http.Request, invitation string) {
	if r.Method != http.MethodPost || !strings.HasPrefix(invitation, "invite_") {
		w.WriteHeader(401)
		return
	}
	token := rand.Text() + rand.Text()
	tag, err := db.Exec(r.Context(), `UPDATE nodeira_pilot.devices
        SET digest=$2,expires_at=NULL,last_seen_at=now()
        WHERE digest=$1 AND expires_at>now() AND revoked_at IS NULL`, digest(invitation), digest(token))
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if tag.RowsAffected() != 1 {
		w.WriteHeader(401)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"token": token})
}

type session struct{ Account, ID, Kind string }

func authorize(ctx context.Context, db *pgxpool.Pool, token string) (session, error) {
	var u session
	var update bool
	err := db.QueryRow(ctx, `SELECT account_id::text,id::text,kind,last_seen_at IS NULL OR last_seen_at<now()-interval '1 minute'
 FROM nodeira_pilot.devices WHERE digest=$1 AND revoked_at IS NULL AND expires_at IS NULL AND (valid_until IS NULL OR valid_until>now())`, digest(token)).Scan(&u.Account, &u.ID, &u.Kind, &update)
	if errors.Is(err, pgx.ErrNoRows) {
		return session{}, nil
	}
	if err == nil && update {
		tag, e := db.Exec(ctx, `UPDATE nodeira_pilot.devices SET last_seen_at=now(),
          valid_until=CASE WHEN kind='native' AND valid_until IS NOT NULL THEN now()+interval '90 days' ELSE valid_until END
          WHERE id=$1 AND revoked_at IS NULL AND (valid_until IS NULL OR valid_until>now())`, u.ID)
		if e != nil || tag.RowsAffected() != 1 {
			return session{}, e
		}
	}
	return u, err
}

// Administration runs inside the sync container. No HTTP route mints invites.
func manage(ctx context.Context, db *pgxpool.Pool, args []string) error {
	if len(args) == 1 && args[0] == "list" {
		rows, err := db.Query(ctx, `SELECT id::text,label,created_at,last_seen_at,
          CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=now() OR valid_until<=now() THEN 'expired'
          WHEN expires_at IS NOT NULL THEN 'invited' ELSE 'active' END
          FROM nodeira_pilot.devices WHERE account_id=$1 ORDER BY created_at`, ownerID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			values, err := rows.Values()
			if err != nil {
				return err
			}
			if err = json.NewEncoder(os.Stdout).Encode(map[string]any{"id": values[0], "name": values[1], "created": values[2], "lastSeen": values[3], "status": values[4]}); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	if len(args) == 2 {
		switch args[0] {
		case "revoke":
			if !uuid.MatchString(args[1]) {
				return errors.New("expected a device ID")
			}
			tag, err := db.Exec(ctx, "UPDATE nodeira_pilot.devices SET revoked_at=coalesce(revoked_at,now()) WHERE id=$1", args[1])
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return errors.New("unknown device")
			}
			return nil
		case "issue", "invite", "qr":
			host := os.Getenv("NODEIRA_PUBLIC_HOST")
			var ca []byte
			if host == "" {
				host = os.Getenv("NODEIRA_LISTEN_TLS")
				var err error
				ca, err = os.ReadFile(os.Getenv("NODEIRA_TLS_CA"))
				if err != nil || len(ca) == 0 {
					return errors.New("configure NODEIRA_TLS_CA for device enrollment")
				}
			}
			_, token, err := issue(ctx, db, args[1], args[0] != "issue")
			if err != nil {
				return err
			}
			encoded, err := json.Marshal(credentials{"https://" + host, string(ca), token})
			if err != nil {
				return err
			}
			if args[0] == "qr" {
				png, err := pairingPNG(encoded)
				if err != nil {
					return err
				}
				_, err = os.Stdout.Write(png)
				return err
			}
			_, err = fmt.Println(string(encoded))
			return err
		}
	}
	return errors.New("devices list | revoke ID | issue NAME | invite NAME | qr NAME")
}

func pairingPNG(data []byte) ([]byte, error) {
	return qrcode.Encode(string(data), qrcode.Medium, 1024)
}
