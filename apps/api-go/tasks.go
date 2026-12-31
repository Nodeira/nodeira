package main

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Ordinary checklists have no nodeiraTask property. Keep the label and completion
// flag on the source block so all clients can edit them through page sync.
func taskBlock(b object) bool {
	return b["kind"] == "core.check" && child(child(b, "props"), "nodeiraTask") != nil
}

func taskLabel(b object) string {
	var text strings.Builder
	for _, raw := range array(b, "content") {
		run, _ := raw.(object)
		text.WriteString(stringField(run, "text"))
	}
	return strings.TrimSpace(text.String())
}

func validTask(meta object) bool {
	for _, k := range []string{"priority", "date", "zone", "remindAt", "frequency", "anchor"} {
		if v, ok := meta[k]; ok {
			if _, ok := v.(string); !ok {
				return false
			}
		}
	}
	switch stringField(meta, "priority") {
	case "normal", "low", "high", "urgent":
	default:
		return false
	}
	date := stringField(meta, "date")
	if date != "" {
		d, e := time.Parse(time.DateOnly, date)
		if e != nil || d.Year() < 1 || d.Year() > 9900 {
			return false
		}
	}
	if _, err := zoneFor(stringField(meta, "zone")); err != nil {
		return false
	}
	if at := stringField(meta, "remindAt"); at != "" {
		t, err := time.Parse(time.RFC3339, at)
		if err != nil || t.Year() < 2000 || t.Year() > 9900 {
			return false
		}
	}
	switch stringField(meta, "frequency") {
	case "", "once":
		return true
	case "daily", "weekly", "weekdays", "monthly", "yearly":
		_, err := time.Parse(time.DateOnly, stringField(meta, "anchor"))
		return date != "" && err == nil
	}
	return false
}

// Reconcile only the derived delivery rows, in the same transaction as the
// winning page revision. Unrelated edits must not rearm an already sent alert.
func syncTaskAlerts(ctx context.Context, tx pgx.Tx, account string, c change) error {
	data, err := decodeRecord(c.Data)
	if err != nil {
		return invalid
	}
	entry := child(data, "entry")
	keep := []string{}
	batch := &pgx.Batch{}
	for _, raw := range array(child(entry, "editor"), "blocks") {
		b, _ := raw.(object)
		if !taskBlock(b) {
			continue
		}
		props := child(b, "props")
		meta := child(props, "nodeiraTask")
		if !validTask(meta) {
			return invalid
		}
		if entry["file"] != nil || stringField(meta, "remindAt") == "" {
			continue
		}
		id := stringField(b, "id")
		keep = append(keep, id)
		due, _ := time.Parse(time.RFC3339, stringField(meta, "remindAt"))
		label := strings.ReplaceAll(excerpt(taskLabel(b), 160), "\x00", "")
		if label == "" {
			label = "Task"
		}
		batch.Queue(`INSERT INTO nodeira_pilot.reminders AS prev(account_id,vault,page_id,task_block,label,due,anchor,zone,frequency,completed)
   VALUES($1,$2,$3,$4,$5,$6,$6,$7,'once',$8)
   ON CONFLICT(account_id,page_id,task_block) WHERE task_block IS NOT NULL
   DO UPDATE SET label=excluded.label,due=excluded.due,anchor=excluded.anchor,zone=excluded.zone,completed=excluded.completed,
    delivered_at=CASE WHEN prev.due=excluded.due THEN prev.delivered_at END,
    attempts=CASE WHEN prev.due=excluded.due THEN prev.attempts ELSE 0 END,
    retry_at=CASE WHEN prev.due=excluded.due THEN prev.retry_at END
    WHERE (prev.label,prev.due,prev.zone,prev.completed) IS DISTINCT FROM (excluded.label,excluded.due,excluded.zone,excluded.completed)`,
			account, stringField(data, "vault"), c.ID, id, label, due, meta["zone"], props["checked"] == true)
	}
	batch.Queue("DELETE FROM nodeira_pilot.reminders WHERE account_id=$1 AND page_id=$2 AND task_block IS NOT NULL AND NOT(task_block=ANY($3::uuid[]))", account, c.ID, keep)
	return tx.SendBatch(ctx, batch).Close()
}

func taskResult(page object, vault string, b object, revision int64) object {
	props := child(b, "props")
	return object{"vault": vault, "page": page["id"], "block": b["id"], "revision": revision, "label": taskLabel(b),
		"completed": props["checked"], "schedule": props["nodeiraTask"], "source": page["title"], "standalone": child(page, "properties")["pageType"] == "task"}
}

func advanceTask(meta object, now time.Time) error {
	zone := stringField(meta, "zone")
	loc, err := zoneFor(zone)
	if err != nil {
		return err
	}
	date, err := time.Parse(time.DateOnly, stringField(meta, "date"))
	if err != nil {
		return invalid
	}
	anchor, err := time.Parse(time.DateOnly, stringField(meta, "anchor"))
	if err != nil {
		return invalid
	}
	today, _ := time.Parse(time.DateOnly, now.In(loc).Format(time.DateOnly))
	after := date
	if today.After(date) {
		after = today
	}
	next := (reminder{Anchor: anchor, Zone: "UTC", Frequency: stringField(meta, "frequency")}).next(after)
	if next.IsZero() {
		return invalid
	}
	meta["date"] = next.Format(time.DateOnly)
	if at := stringField(meta, "remindAt"); at != "" {
		t, err := time.Parse(time.RFC3339, at)
		if err != nil {
			return invalid
		}
		days := (next.Unix() - date.Unix()) / 86400
		meta["remindAt"] = t.In(loc).AddDate(0, 0, int(days)).UTC().Format(time.RFC3339)
	}
	return nil
}

func writeTask(ctx context.Context, tx pgx.Tx, account string, a toolArgs, tool string) (any, error) {
	var head int64
	if err := tx.QueryRow(ctx, "SELECT cursor FROM nodeira_pilot.feed WHERE account_id=$1 FOR UPDATE", account).Scan(&head); err != nil {
		return nil, err
	}
	v, _, err := readRecord(ctx, tx, account, a.Vault, a.Vault)
	if err != nil {
		return nil, err
	}
	var data, page, b object
	var rev int64
	if tool == "create_task" || a.Label != "" {
		if strings.TrimSpace(a.Label) == "" || len(a.Label) > 1024 || strings.ContainsAny(a.Label, "\r\n") {
			return nil, invalid
		}
	}
	if tool == "create_task" {
		a.Page = recordID("", "")
		b = paragraph(recordID("", ""), strings.TrimSpace(a.Label))
		b["kind"] = "core.check"
		b["props"] = object{"checked": false}
		page = object{"schemaVersion": 1, "id": a.Page, "title": "", "properties": object{"pageType": "task"}, "blocks": []any{b}}
		data = object{"vault": a.Vault, "entry": object{"editor": page, "folder": nil, "file": nil}}
	} else {
		data, rev, err = readRecord(ctx, tx, account, a.Vault, a.Page)
		if err != nil {
			return nil, err
		}
		if a.Revision == nil || *a.Revision != rev {
			return nil, mismatch
		}
		entry := child(data, "entry")
		if entry == nil || entry["trashed"] == true || entry["file"] != nil || !activeFolder(v, stringField(entry, "folder")) {
			return nil, invalid
		}
		page = child(entry, "editor")
		for _, raw := range array(page, "blocks") {
			x, _ := raw.(object)
			if x["id"] == a.Block && x["kind"] == "core.check" && x["version"] == json.Number("1") {
				b = x
				break
			}
		}
		if b == nil || taskBlock(b) == (tool == "promote_task") {
			return nil, invalid
		}
		if a.Label != "" {
			if child(page, "properties")["pageType"] != "task" {
				return nil, invalid
			}
			b["content"] = paragraph(a.Block, strings.TrimSpace(a.Label))["content"]
		}
	}
	props := child(b, "props")
	meta := child(props, "nodeiraTask")
	if meta == nil {
		meta = object{"priority": "normal", "zone": "UTC", "frequency": "once"}
		props["nodeiraTask"] = meta
	}
	if a.Action == "demote" {
		if child(page, "properties")["pageType"] == "task" {
			return nil, invalid
		}
		delete(props, "nodeiraTask")
	} else {
		if a.Priority != nil {
			meta["priority"] = *a.Priority
		}
		if a.TaskDate != nil {
			meta["date"] = *a.TaskDate
			meta["anchor"] = *a.TaskDate
		}
		if a.RemindAt != nil {
			meta["remindAt"] = *a.RemindAt
		}
		if a.Zone != "" {
			meta["zone"] = a.Zone
		}
		if a.Frequency != "" {
			meta["frequency"] = a.Frequency
		}
		if !validTask(meta) {
			return nil, invalid
		}
		switch a.Action {
		case "", "edit":
		case "complete":
			if meta["frequency"] != "once" && stringField(meta, "frequency") != "" {
				if err = advanceTask(meta, time.Now()); err != nil {
					return nil, err
				}
				props["checked"] = false
			} else {
				props["checked"] = true
			}
		case "reopen":
			props["checked"] = false
		default:
			return nil, invalid
		}
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	c := change{a.Page, rev, encoded}
	if !validRecord(c) {
		return nil, invalid
	}
	before := head
	refs := folderRefs{}
	if err = appendChange(ctx, tx, account, &head, refs, c); err != nil {
		return nil, err
	}
	if err = refs.validate(ctx, tx, account); err != nil {
		return nil, err
	}
	if before != head {
		if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.feed SET cursor=$1 WHERE account_id=$2", head, account); err != nil {
			return nil, err
		}
		rev = head
	}
	return taskResult(page, a.Vault, b, rev), nil
}
