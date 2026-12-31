package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/jackc/pgx/v5"
)

type reminder struct {
	ID        string     `json:"id"`
	Vault     string     `json:"vault"`
	Page      string     `json:"page"`
	Label     string     `json:"label"`
	Due       time.Time  `json:"due"`
	Anchor    time.Time  `json:"anchor"`
	Zone      string     `json:"zone"`
	Frequency string     `json:"frequency"`
	Completed bool       `json:"completed"`
	Version   int64      `json:"version"`
	Delivered *time.Time `json:"delivered"`
	Attempts  int        `json:"attempts"`
}

const reminderFields = "r.id::text,r.vault::text,coalesce(r.page_id::text,''),r.label,r.due,r.anchor,r.zone,r.frequency,r.completed,r.version,r.delivered_at,r.attempts"

func listReminders(ctx context.Context, tx pgx.Tx, account string, vaults []string) ([]reminder, error) {
	rows, err := tx.Query(ctx, "SELECT "+reminderFields+" FROM nodeira_pilot.reminders r WHERE task_block IS NULL AND account_id=$1 AND ($2::uuid[] IS NULL OR vault=ANY($2)) ORDER BY due", account, vaults)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[reminder])
}

func zoneFor(zone string) (*time.Location, error) {
	if zone == "" || zone == "Local" || len(zone) > 80 {
		return nil, invalid
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return nil, invalid
	}
	return loc, nil
}

// Advance from the original wall clock, retaining the preferred day across short months and snoozes.
func (r reminder) next(after time.Time) time.Time {
	loc, err := zoneFor(r.Zone)
	if err != nil {
		return time.Time{}
	}
	a := r.Anchor.In(loc)
	b := after.In(loc)
	if b.Before(a) {
		b = a
	}
	for i := 0; i <= 8; i++ {
		y, m, d := b.Date()
		switch r.Frequency {
		case "daily", "weekdays":
			d += i
		case "weekly":
			d += (int(a.Weekday())-int(b.Weekday())+7)%7 + 7*i
		case "monthly", "yearly":
			if r.Frequency == "yearly" {
				m = a.Month()
				y += i
			} else {
				m += time.Month(i)
			}
			d = min(a.Day(), time.Date(y, m+1, 0, 12, 0, 0, 0, loc).Day())
		default:
			return time.Time{}
		}
		v := time.Date(y, m, d, a.Hour(), a.Minute(), a.Second(), a.Nanosecond(), loc)
		if r.Frequency == "weekdays" && (v.Weekday() == time.Saturday || v.Weekday() == time.Sunday) {
			continue
		}
		if v.After(b) {
			return v
		}
	}
	return time.Time{}
}

type reminderEdit struct {
	Action   string   `json:"action"`
	Reminder reminder `json:"reminder"`
}

func changeReminder(ctx context.Context, tx pgx.Tx, account string, e reminderEdit) (string, error) {
	r := e.Reminder
	if !uuid.MatchString(r.Vault) || r.Page != "" && !uuid.MatchString(r.Page) {
		return "", invalid
	}
	var old reminder
	if r.ID != "" {
		if !uuid.MatchString(r.ID) {
			return "", invalid
		}
		rows, err := tx.Query(ctx, "SELECT "+reminderFields+" FROM nodeira_pilot.reminders r WHERE task_block IS NULL AND account_id=$1 AND vault=$2 AND id=$3 FOR UPDATE", account, r.Vault, r.ID)
		if err != nil {
			return "", err
		}
		old, err = pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[reminder])
		if err != nil || old.Version != r.Version {
			return "", mismatch
		}
		r.Page = old.Page
		switch e.Action {
		case "remove":
			_, err = tx.Exec(ctx, "DELETE FROM nodeira_pilot.reminders WHERE account_id=$1 AND id=$2", account, r.ID)
			return r.ID, err
		case "snooze":
			due := r.Due
			r = old
			r.Due = due
		case "complete":
			r = old
			if r.Frequency == "once" {
				r.Completed = true
			} else {
				after := time.Now()
				if r.Due.After(after) {
					after = r.Due
				}
				r.Due = r.next(after)
			}
		case "save":
			r.Anchor = r.Due
		default:
			return "", invalid
		}
	} else if e.Action != "save" || r.Version != 0 {
		return "", invalid
	} else {
		r.Anchor = r.Due
	}
	if e.Action != "complete" {
		r.Completed = false
	}
	r.Label = strings.TrimSpace(r.Label)
	if _, err := zoneFor(r.Zone); err != nil || r.Label == "" || len(r.Label) > 512 || strings.ContainsRune(r.Label, 0) || r.Due.Year() < 2000 || r.Due.Year() > 9900 || r.Frequency != "once" && r.next(r.Due).IsZero() {
		return "", invalid
	}
	if _, err := reminderTarget(ctx, tx, account, r); err != nil {
		return "", err
	}
	if r.ID == "" {
		err := tx.QueryRow(ctx, `INSERT INTO nodeira_pilot.reminders(account_id,vault,page_id,label,due,anchor,zone,frequency)
    VALUES($1,$2,nullif($3,'')::uuid,$4,$5,$5,$6,$7) RETURNING id::text`, account, r.Vault, r.Page, r.Label, r.Due, r.Zone, r.Frequency).Scan(&r.ID)
		return r.ID, err
	}
	_, err := tx.Exec(ctx, `UPDATE nodeira_pilot.reminders SET due=$3,anchor=$4,label=$5,zone=$6,frequency=$7,completed=$8,version=version+1,
 delivered_at=NULL,attempts=0,retry_at=NULL WHERE account_id=$1 AND id=$2`, account, r.ID, r.Due, r.Anchor, r.Label, r.Zone, r.Frequency, r.Completed)
	return r.ID, err
}

func reminderTarget(ctx context.Context, tx pgx.Tx, account string, r reminder) (object, error) {
	v, _, err := readRecord(ctx, tx, account, r.Vault, r.Vault)
	if err != nil {
		return nil, err
	}
	if r.Page == "" {
		return nil, nil
	}
	p, _, err := readRecord(ctx, tx, account, r.Vault, r.Page)
	if err != nil {
		return nil, err
	}
	entry := child(p, "entry")
	if entry == nil || entry["trashed"] == true || !activeFolder(v, stringField(entry, "folder")) {
		return nil, invalid
	}
	return child(entry, "editor"), nil
}

func (s server) integrationHTTP(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	switch path {
	case "/v3/connectors", "/v3/reminders", "/v3/notifications":
	default:
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if r.Method != "GET" && r.Method != "POST" {
		w.WriteHeader(405)
		return true
	}
	if r.Method == "POST" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		w.WriteHeader(415)
		return true
	}
	var result any
	var err error
	switch path {
	case "/v3/connectors":
		if s.auth == nil || (s.user.Kind != "web" && s.user.Kind != "native") || r.Method == "POST" && s.user.Kind == "web" && r.Header.Get("Origin") != s.auth.origin {
			w.WriteHeader(403)
			return true
		}
		result, err = s.connections(r)
	case "/v3/notifications":
		result, err = s.notifications(r)
	default:
		err = pgx.BeginFunc(r.Context(), s.db, func(tx pgx.Tx) error {
			var e error
			if r.Method == "POST" {
				var edit reminderEdit
				if json.NewDecoder(r.Body).Decode(&edit) != nil {
					return invalid
				}
				if _, e = changeReminder(r.Context(), tx, s.user.Account, edit); e != nil {
					return e
				}
			}
			result, e = listReminders(r.Context(), tx, s.user.Account, nil)
			return e
		})
	}
	switch {
	case err == nil:
		replyJSON(w, result)
	case errors.Is(err, invalid), errors.Is(err, pgx.ErrNoRows):
		w.WriteHeader(400)
	case errors.Is(err, mismatch):
		w.WriteHeader(409)
	case errors.Is(err, deliveryFailed):
		w.WriteHeader(502)
	default:
		databaseFailure(w, r, err)
	}
	return true
}
