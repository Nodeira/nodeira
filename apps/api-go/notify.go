package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var deliveryFailed = errors.New("ntfy delivery failed")
var topicPattern = regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")

type notificationSettings struct {
	Origin   string `json:"origin"`
	Enabled  bool   `json:"enabled"`
	Topic    string `json:"topic"`
	Priority int    `json:"priority"`
	Title    bool   `json:"title"`
	Preview  bool   `json:"preview"`
	Token    string `json:"token,omitempty"`
	HasToken bool   `json:"hasToken"`
	Clear    bool   `json:"clear,omitempty"`
	Test     bool   `json:"test,omitempty"`
}

func ntfyOrigin() string {
	raw := strings.TrimSuffix(os.Getenv("NODEIRA_NTFY_ORIGIN"), "/")
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || raw != "https://"+u.Host {
		return ""
	}
	return raw
}
func ntfyCipher() (cipher.AEAD, error) {
	key, err := hex.DecodeString(os.Getenv("NODEIRA_NTFY_KEY"))
	if err != nil || len(key) != 32 {
		return nil, invalid
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}
func (s server) notifications(r *http.Request) (any, error) {
	a := s.user.Account
	ctx := r.Context()
	config, err := policy(ctx, s.db)
	if err != nil {
		return nil, err
	}
	n := notificationSettings{Origin: config.Origin, Priority: 3}
	var secret []byte
	err = s.db.QueryRow(ctx, "SELECT enabled,topic,priority,show_title,preview,secret FROM nodeira_pilot.notifications WHERE account_id=$1 AND origin=$2", a, n.Origin).Scan(&n.Enabled, &n.Topic, &n.Priority, &n.Title, &n.Preview, &secret)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	c, _ := ntfyCipher()
	if r.Method == "POST" {
		var next notificationSettings
		if json.NewDecoder(r.Body).Decode(&next) != nil || next.Origin != n.Origin || n.Origin == "" || !topicPattern.MatchString(next.Topic) || next.Priority < 1 || next.Priority > 5 || len(next.Token) > 4096 || strings.ContainsAny(next.Token, "\r\n") {
			return nil, invalid
		}
		if next.Clear {
			secret = nil
		}
		if next.Token != "" {
			if c == nil {
				return nil, invalid
			}
			secret = c.Seal(nil, nil, []byte(next.Token), []byte(a+n.Origin))
		}
		next.Token = ""
		if next.Test {
			if sendNtfy(ctx, http.DefaultTransport, next, secret, a, "Nodeira test notification", "", "") == 0 {
				return nil, deliveryFailed
			}
			return object{"sent": true}, nil
		}
		_, err = s.db.Exec(ctx, `INSERT INTO nodeira_pilot.notifications(account_id,origin,enabled,topic,priority,show_title,preview,secret) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
 ON CONFLICT(account_id) DO UPDATE SET origin=$2,enabled=$3,topic=$4,priority=$5,show_title=$6,preview=$7,secret=$8`, a, next.Origin, next.Enabled, next.Topic, next.Priority, next.Title, next.Preview, secret)
		if err != nil {
			return nil, err
		}
		n = next
	}
	n.HasToken = len(secret) > 0
	return object{"settings": n, "tokenSupported": c != nil}, nil
}

// Never follow redirects with note content or credentials. Only an operator can choose the destination.
func sendNtfy(ctx context.Context, transport http.RoundTripper, n notificationSettings, secret []byte, account, label, body, link string) int {
	if n.Origin == "" {
		return 0
	}
	if !n.Title {
		label = "Nodeira reminder"
	}
	if !n.Preview || body == "" {
		body = "Open Nodeira to view this reminder."
	}
	payload, _ := json.Marshal(object{"topic": n.Topic, "title": label, "message": body, "priority": n.Priority, "click": link})
	req, err := http.NewRequestWithContext(ctx, "POST", n.Origin+"/", bytes.NewReader(payload))
	if err != nil {
		return 0
	}
	req.Header.Set("Content-Type", "application/json")
	if len(secret) > 0 {
		c, err := ntfyCipher()
		if err != nil {
			return 0
		}
		raw, err := c.Open(nil, nil, secret, []byte(account+n.Origin))
		if err != nil {
			return 0
		}
		req.Header.Set("Authorization", "Bearer "+string(raw))
	}
	client := http.Client{Transport: transport, Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return 0
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return 0
	}
	return res.StatusCode
}

func scheduler(ctx context.Context, db *pgxpool.Pool) {
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	cleanup := time.NewTicker(time.Hour)
	defer cleanup.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-cleanup.C:
			if _, err := db.Exec(ctx, `DELETE FROM nodeira_pilot.delivery_log WHERE at<now()-interval '30 days';
 DELETE FROM nodeira_pilot.connector_events WHERE at<now()-interval '90 days';
 DELETE FROM nodeira_pilot.connectors WHERE expires<now() OR revoked IS NOT NULL`); err != nil {
				slog.Error("integration cleanup failed")
			}
		case <-tick.C:

			for i := 0; i < 32; i++ {
				err := dispatch(ctx, db, http.DefaultTransport)
				if err != nil {
					if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
						slog.Error("reminder scheduler failed")
					}
					break
				}
			}
		}
	}
}

// A row lock prevents competing workers from sending or editing the same occurrence.
// ntfy acceptance followed by a crash before commit can still result in a duplicate.
func dispatch(ctx context.Context, db *pgxpool.Pool, transport http.RoundTripper) error {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	config, err := policy(ctx, db)
	if err != nil {
		return err
	}
	if config.Origin == "" {
		return pgx.ErrNoRows
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var r reminder
		var account, taskBlock string
		var n notificationSettings
		var secret []byte
		err := tx.QueryRow(ctx, `SELECT r.account_id::text,r.id::text,r.vault::text,coalesce(page_id::text,''),label,due,anchor,zone,frequency,attempts,coalesce(task_block::text,''),
 n.origin,n.topic,n.priority,n.show_title,n.preview,n.secret FROM nodeira_pilot.reminders r JOIN nodeira_pilot.notifications n USING(account_id)
 WHERE n.enabled AND n.origin=$1 AND NOT completed AND delivered_at IS NULL AND due<=now() AND (retry_at IS NULL OR retry_at<=now())
 ORDER BY due LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, config.Origin).Scan(&account, &r.ID, &r.Vault, &r.Page, &r.Label, &r.Due, &r.Anchor, &r.Zone, &r.Frequency, &r.Attempts, &taskBlock, &n.Origin, &n.Topic, &n.Priority, &n.Title, &n.Preview, &secret)
		if err != nil {
			return err
		}
		p, err := reminderTarget(ctx, tx, account, r)
		if errors.Is(err, invalid) || errors.Is(err, pgx.ErrNoRows) {
			_, err = tx.Exec(ctx, "UPDATE nodeira_pilot.reminders SET retry_at=now()+interval '5 minutes' WHERE id=$1", r.ID)
			return err
		}
		if err != nil {
			return err
		}
		link := ""
		if h := os.Getenv("NODEIRA_PUBLIC_HOST"); validPublicHost(h) {
			link = "https://" + h + "/"
			if taskBlock != "" {
				link += "#/tasks/" + r.Page + "/" + taskBlock
			} else if r.Page != "" {
				link += "#/note/" + r.Page
			} else {
				link += "#/reminders"
			}
		}
		body := ""
		if n.Preview {
			body = excerpt(pageText(p), 280)
		}
		status := sendNtfy(ctx, transport, n, secret, account, r.Label, body, link)
		if _, err = tx.Exec(ctx, "INSERT INTO nodeira_pilot.delivery_log(account_id,reminder_id,status) VALUES($1,$2,$3)", account, r.ID, status); err != nil {
			return err
		}
		if status == 0 {
			_, err = tx.Exec(ctx, "UPDATE nodeira_pilot.reminders SET attempts=attempts+1,retry_at=now()+$2*interval '1 minute' WHERE id=$1", r.ID, 1<<min(6, r.Attempts))
		} else if r.Frequency == "once" {
			_, err = tx.Exec(ctx, "UPDATE nodeira_pilot.reminders SET delivered_at=now(),attempts=0,retry_at=NULL WHERE id=$1", r.ID)
		} else {
			_, err = tx.Exec(ctx, "UPDATE nodeira_pilot.reminders SET due=$2,version=version+1,attempts=0,retry_at=NULL WHERE id=$1", r.ID, r.next(time.Now()))
		}
		return err
	})
}
