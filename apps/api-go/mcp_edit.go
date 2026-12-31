package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	spec "nodeira.local/plugin-spec"
	"strings"
	"time"
)

func dailyFields(v object) object {
	result := object{}
	for _, raw := range []string{spec.Journal, spec.Habits} {
		var plugin object
		json.Unmarshal([]byte(raw), &plugin)
		id := stringField(plugin, "id")
		fields := object{}
		for _, item := range array(plugin, "fields") {
			field := item.(object)
			fields[stringField(field, "key")] = field
		}
		settings := child(child(v, "pluginSettings"), id)
		for _, group := range []string{"fields", "checkboxes", "moods"} {
			for key, value := range child(settings, group) {
				override, _ := value.(object)
				if group == "moods" {
					continue
				}
				if override["removed"] == true {
					delete(fields, key)
					continue
				}
				if strings.HasPrefix(key, "custom_") || child(fields, key) != nil {
					field := child(fields, key)
					if field == nil {
						field = object{}
					}
					for k, x := range override {
						field[k] = x
					}
					if group == "checkboxes" {
						field["type"] = "checkbox"
					}
					fields[key] = field
				}
			}
		}
		if mood := child(fields, "mood"); mood != nil {
			choices := object{}
			for _, opt := range array(mood, "options") {
				s, _ := opt.(string)
				choices[strings.ToLower(s)] = s
			}
			for k, x := range child(settings, "moods") {
				o, _ := x.(object)
				if o["removed"] == true {
					delete(choices, k)
				} else if o["label"] != nil {
					choices[k] = o["label"]
				}
			}
			delete(mood, "options")
			mood["choices"] = choices
		}
		result[strings.TrimPrefix(id, "nodeira-")] = fields
	}
	return result
}

func paragraph(id, text string) object {
	runs := []any{}
	if text != "" {
		runs = append(runs, object{"type": "text", "text": text})
	}
	return object{"id": id, "kind": "core.paragraph", "version": 1, "props": object{}, "content": runs, "children": []any{}}
}

func editFromTool(ctx context.Context, tx pgx.Tx, account string, a toolArgs, tool string) (any, error) {
	var head int64
	if err := tx.QueryRow(ctx, "SELECT cursor FROM nodeira_pilot.feed WHERE account_id=$1 FOR UPDATE", account).Scan(&head); err != nil {
		return nil, err
	}
	v, vrev, err := readRecord(ctx, tx, account, a.Vault, a.Vault)
	if err != nil {
		return nil, err
	}
	refs := folderRefs{}
	save := func(id string, rev int64, o object) error {
		data, err := json.Marshal(o)
		if err != nil {
			return err
		}
		c := change{id, rev, data}
		if !validRecord(c) {
			return invalid
		}
		return appendChange(ctx, tx, account, &head, refs, c)
	}
	daily := tool == "save_daily_entry"
	id := recordID("", "")
	folderName, folderKey := "", ""
	props := object{}
	switch tool {
	case "save_daily_entry":
		if _, err = time.Parse(time.DateOnly, a.Date); err != nil || a.Kind != "journal" && a.Kind != "habits" {
			return nil, invalid
		}
		plugin := "nodeira-" + a.Kind
		for _, disabled := range array(v, "disabledPlugins") {
			if disabled == plugin {
				return nil, invalid
			}
		}
		id = recordID(a.Vault, plugin+"/"+a.Date)
		folderName = "Journal"
		name := "Journal"
		kind := "journal"
		if a.Kind == "habits" {
			folderName = "Habits"
			name = "Habit Tracker"
			kind = plugin
		}
		name += " · " + a.Date
		folderKey = plugin + "/folder"
		props = object{"pluginId": plugin, "kind": kind, "kindMeta": object{"date": a.Date}}
		if a.Revision != nil && *a.Revision == 0 {
			a.Title = &name
		}
	case "capture_quick_note":
		if strings.TrimSpace(a.Text) == "" {
			return nil, invalid
		}
		folderName = "Inbox"
		folderKey = "nodeira/inbox"
		props["quickCapturedAt"] = time.Now().UnixMilli()
	case "edit_note":
		id = a.Page
	case "create_note":
	default:
		return nil, invalid
	}
	page := object{"id": id, "schemaVersion": 1, "properties": props, "title": "", "blocks": []any{}}
	entry := object{"file": nil, "folder": nil, "editor": page}
	data := object{"vault": a.Vault, "entry": entry}
	var rev int64
	if daily || tool == "edit_note" {
		if a.Revision == nil {
			return nil, invalid
		}
		old, revision, e := readRecord(ctx, tx, account, a.Vault, id)
		if e != nil && !(daily && errors.Is(e, pgx.ErrNoRows)) {
			return nil, e
		}
		if revision != *a.Revision {
			return nil, mismatch
		}
		if revision != 0 {
			rev = revision
			data = old
			entry = child(data, "entry")
			page = child(entry, "editor")
			props = child(page, "properties")
			if entry == nil || entry["file"] != nil || entry["trashed"] == true || !activeFolder(v, stringField(entry, "folder")) || props == nil {
				return nil, invalid
			}
			if daily && (props["pluginId"] != "nodeira-"+a.Kind || child(props, "kindMeta")["date"] != a.Date) {
				return nil, invalid
			}
			if props["pageType"] == "canvas" && (a.Text != "" || a.Block != "") {
				return nil, invalid
			}
		}
	}
	if daily {
		fields := child(dailyFields(v), a.Kind)
		for key, value := range a.Fields {
			f := child(fields, key)
			if f == nil || key == "date" {
				return nil, invalid
			}
			if f["type"] == "checkbox" {
				if _, ok := value.(bool); !ok {
					return nil, invalid
				}
			} else {
				str, ok := value.(string)
				if !ok || len(str) > 4096 {
					return nil, invalid
				}
				if c := child(f, "choices"); c != nil && c[str] == nil {
					return nil, invalid
				}
				if options := array(f, "options"); len(options) > 0 {
					valid := false
					for _, o := range options {
						s, _ := o.(string)
						if strings.ToLower(s) == str {
							valid = true
						}
					}
					if !valid {
						return nil, invalid
					}
				}
			}
			child(props, "kindMeta")[key] = value
		}
	}
	if folderName != "" && rev == 0 {
		fid := recordID(a.Vault, folderKey)
		found := false
		for _, f := range array(v, "folders") {
			folder := f.(object)
			if folder["id"] == fid || folder["parent"] == nil && folder["name"] == folderName {
				fid = stringField(folder, "id")
				found = true
				break
			}
		}
		if !found {
			v["folders"] = append(array(v, "folders"), object{"id": fid, "name": folderName, "parent": nil})
			if err = save(a.Vault, vrev, v); err != nil {
				return nil, err
			}
		}
		a.Folder = &fid
	}
	if a.Folder != nil {
		if !activeFolder(v, *a.Folder) {
			return nil, invalid
		}
		entry["folder"] = nil
		if *a.Folder != "" {
			entry["folder"] = *a.Folder
		}
		delete(props, "treePosition")
	}
	if a.Title != nil {
		page["title"] = *a.Title
	}
	if a.Pinned != nil {
		props["pinned"] = *a.Pinned
	}
	blocks := array(page, "blocks")
	if a.Block != "" {
		found := false
		for _, raw := range blocks {
			b, _ := raw.(object)
			if b["id"] != a.Block {
				continue
			}
			if b["kind"] != "core.paragraph" || len(array(b, "children")) > 0 || len(array(b, "content")) > 1 || strings.Contains(a.Text, "\n") || strings.TrimSpace(a.Text) == "" {
				return nil, invalid
			}
			for _, run := range array(b, "content") {
				o, _ := run.(object)
				if len(o) != 2 || o["type"] != "text" {
					return nil, invalid
				}
			}
			b["content"] = paragraph(a.Block, a.Text)["content"]
			found = true
		}
		if !found {
			return nil, invalid
		}
	} else if a.Text != "" || rev == 0 {
		if strings.Count(a.Text, "\n")+len(blocks) >= 10000 {
			return nil, invalid
		}
		for _, line := range strings.Split(a.Text, "\n") {
			bid := recordID("", "")
			if daily && len(blocks) == 0 {
				bid = recordID(id, "body")
			}
			blocks = append(blocks, paragraph(bid, line))
		}
		page["blocks"] = blocks
	}
	before := head
	if err = save(id, rev, data); err != nil {
		return nil, err
	}
	if err = refs.validate(ctx, tx, account); err != nil {
		return nil, err
	}
	if head > before {
		if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.feed SET cursor=$1 WHERE account_id=$2", head, account); err != nil {
			return nil, err
		}
		rev = head
	}
	return object{"page": id, "revision": rev}, nil
}
