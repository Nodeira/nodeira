package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"golang.org/x/oauth2"
)

func TestReminderCalendar(t *testing.T) {
	loc, _ := time.LoadLocation("America/New_York")
	for _, c := range []struct{ date, frequency, want string }{
		{"2026-03-07", "daily", "2026-03-08"}, {"2026-01-31", "monthly", "2026-02-28"}, {"2024-02-29", "yearly", "2025-02-28"}, {"2026-03-06", "weekdays", "2026-03-09"},
	} {
		a, _ := time.ParseInLocation("2006-01-02 15:04", c.date+" 09:00", loc)
		r := reminder{Anchor: a, Zone: loc.String(), Frequency: c.frequency}
		if got := r.next(a).Format("2006-01-02 15:04"); got != c.want+" 09:00" {
			t.Error(got)
		}
	}
}

func TestIntegrations(t *testing.T) {
	db := isolatedPool(t)
	ctx := context.Background()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	check(upgrade(ctx, db))
	check(provisionAccount(ctx, db, "sam", []string{"owner", "sam"}, passwordHash(passwordFixture)))
	origin := "https://notes.example.org"
	api := server{db: db, remote: true, auth: &authService{origin: origin, passwords: make(chan struct{}, 2)}}
	var cookie *http.Cookie
	call := func(path, token string, data any, status int) string {
		t.Helper()
		body := ""
		method := "GET"
		mime := "application/json"
		if data != nil {
			method = "POST"
			if form, ok := data.(url.Values); ok {
				mime = "application/x-www-form-urlencoded"
				body = form.Encode()
			} else {
				raw, _ := json.Marshal(data)
				body = string(raw)
			}
		}
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		r.Header.Set("Content-Type", mime)
		r.Header.Set("Accept", "application/json, text/event-stream")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if strings.HasPrefix(token, "web_") {
			r.AddCookie(cookie)
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %d: %s", path, w.Code, w.Body.String())
		}
		if path == "/v3/auth/login" {
			cookie = w.Result().Cookies()[0]
		}
		return w.Body.String()
	}
	parse := func(s string) object { t.Helper(); var obj object; check(json.Unmarshal([]byte(s), &obj)); return obj }
	web := parse(call("/v3/auth/login", "", object{"username": "sam", "password": passwordFixture}, 200))["token"].(string)
	var vault string
	check(db.QueryRow(ctx, "select id::text from nodeira_pilot.versions where account_id=$1", ownerID).Scan(&vault))
	call("/mcp", "", nil, 401)
	call("/mcp", web, nil, 401)
	call("/.well-known/oauth-protected-resource/mcp", "", nil, 200)
	verifier := oauth2.GenerateVerifier()
	auth := url.Values{"response_type": {"code"}, "resource": {origin + "/mcp"}, "state": {"abc"}, "client_id": {chatClient}, "redirect_uri": {chatCallback}, "code_challenge": {oauth2.S256ChallengeFromVerifier(verifier)}, "code_challenge_method": {"S256"}}
	call("/oauth/authorize?"+auth.Encode(), "", nil, 302)
	call("/oauth/authorize?"+auth.Encode()+"&redirect_uri=https://example.org", "", nil, 400)
	const localCallback = "http://127.0.0.1:43729/callback"
	auth.Set("client_id", codexClient)
	for _, bad := range []string{chatCallback, "http://127.0.0.1:4321/callback?next=bad", "http://127.0.0.1:4321@site.example/callback", "http://localhost:4321/callback", "http://127.0.0.1:65536/callback"} {
		auth.Set("redirect_uri", bad)
		call("/oauth/authorize?"+auth.Encode(), "", nil, 400)
	}
	auth.Set("redirect_uri", localCallback)
	call("/oauth/authorize?"+auth.Encode(), "", nil, 302)
	var rotated url.Values
	grantToken := func(write bool) string {
		res := parse(call("/v3/connectors", web, object{"action": "approve", "query": auth.Encode(), "vaults": []string{vault}, "write": write}, 200))
		u, err := url.Parse(res["redirect"].(string))
		check(err)
		if !strings.HasPrefix(u.String(), auth.Get("redirect_uri")+"?") || u.Query().Get("iss") != origin || u.Query().Get("state") != "abc" {
			t.Fatal("callback")
		}
		f := url.Values{"client_id": {chatClient}, "code": {u.Query().Get("code")}, "resource": {origin + "/mcp"}, "grant_type": {"authorization_code"}, "redirect_uri": {chatCallback}, "code_verifier": {oauth2.GenerateVerifier()}}
		call("/oauth/token", "", f, 400)
		f.Set("code_verifier", verifier)
		if auth.Get("client_id") == codexClient {
			call("/oauth/token", "", f, 400)
			f.Set("client_id", codexClient)
			f.Set("redirect_uri", "http://127.0.0.1:4321/callback")
			call("/oauth/token", "", f, 400)
			f.Set("redirect_uri", localCallback)
		}
		result := parse(call("/oauth/token", "", f, 200))
		call("/oauth/token", "", f, 400)
		refresh := url.Values{"client_id": {chatClient}, "grant_type": {"refresh_token"}, "refresh_token": {result["refresh_token"].(string)}}
		if auth.Get("client_id") == codexClient {
			call("/oauth/token", "", refresh, 400)
			refresh.Set("client_id", codexClient)
		}
		next := parse(call("/oauth/token", "", refresh, 200))
		rotated = refresh
		call("/mcp", result["access_token"].(string), nil, 401)
		return next["access_token"].(string)
	}
	token := grantToken(false)
	auth.Set("client_id", chatClient)
	auth.Set("redirect_uri", chatCallback)
	rpc := func(method string, params object) string {
		return call("/mcp", token, object{"jsonrpc": "2.0", "method": method, "id": 1, "params": params}, 200)
	}
	init := rpc("initialize", object{"protocolVersion": "2025-06-18", "clientInfo": object{"name": "integration", "version": "1"}, "capabilities": object{}})
	if !strings.Contains(init, "Nodeira") {
		t.Fatal(init)
	}
	tools := rpc("tools/list", object{})
	if !strings.Contains(tools, "read_note") || strings.Contains(tools, "edit_note") || strings.Contains(tools, "create_task") || !strings.Contains(tools, "list_tasks") {
		t.Fatal(tools)
	}
	if raw := rpc("tools/call", object{"name": "create_note", "arguments": object{"vault": vault, "title": "Forbidden", "text": "read only"}}); parse(raw)["error"] == nil {
		t.Fatal(raw)
	}
	call("/oauth/token", "", rotated, 400)
	call("/mcp", token, nil, 401)
	token = grantToken(true)
	invoke := func(name string, args object, fail bool) string {
		t.Helper()
		raw := rpc("tools/call", object{"name": name, "arguments": args})
		result := child(parse(raw), "result")
		if (result["isError"] == true) != fail || len(array(result, "content")) == 0 {
			t.Fatal(raw)
		}
		return array(result, "content")[0].(object)["text"].(string)
	}
	invoke("list_vaults", object{}, false)
	invoke("create_note", object{"vault": vault, "title": "Example", "text": "A second note"}, false)
	invoke("create_note", object{"vault": vault, "title": "Missing body"}, true)
	invoke("search_notes", object{"vault": vault, "extra": "unsupported"}, true)
	invoke("search_notes", object{"vault": recordID("", "")}, true)
	note := parse(invoke("capture_quick_note", object{"vault": vault, "text": "Hello from ChatGPT"}, false))
	id := note["page"].(string)
	if !strings.Contains(invoke("search_notes", object{"kind": "quick"}, false), id) {
		t.Fatal("missing capture")
	}
	edit := object{"vault": vault, "page": id, "revision": note["revision"], "text": "second paragraph"}
	invoke("edit_note", edit, false)
	invoke("edit_note", edit, true)
	invoke("read_note", object{"vault": vault, "page": id}, false)
	invoke("read_attachment", object{"vault": vault, "page": id}, true)
	invoke("save_daily_entry", object{"vault": vault, "kind": "journal", "date": "2026-03-07", "fields": object{"mood": "good"}, "revision": 0}, false)
	invoke("save_daily_entry", object{"vault": vault, "kind": "habits", "date": "2026-03-07", "fields": object{"walk": true}, "revision": 0}, false)
	stats := parse(invoke("daily_stats", object{"vault": vault, "start": "2026-03-01", "end": "2026-03-31"}, false))
	if child(stats, "habits")["walk"] != float64(1) || child(stats, "moods")["good"] != float64(1) {
		t.Fatal(stats)
	}
	invoke("create_reminder", object{"vault": vault, "page": id, "due": time.Now().Add(-time.Minute), "zone": "UTC", "label": "Don't leak this"}, false)
	clicks := make(chan string, 8)
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body object
		if json.NewDecoder(r.Body).Decode(&body) != nil || body["title"] != "Nodeira reminder" || body["topic"] != "test" || r.Header.Get("Authorization") != "Bearer private" {
			t.Error("bad ntfy request")
		}
		clicks <- stringField(body, "click")
		w.WriteHeader(200)
	}))
	defer target.Close()
	t.Setenv("NODEIRA_NTFY_ORIGIN", target.URL)
	t.Setenv("NODEIRA_NTFY_KEY", strings.Repeat("ab", 32))
	t.Setenv("NODEIRA_PUBLIC_HOST", "notes.example.org")
	if strings.Contains(call("/v3/notifications", web, object{"origin": target.URL, "topic": "test", "priority": 3, "token": "private", "enabled": true}, 200), "private") {
		t.Fatal("leaked token")
	}
	// A TLS failure must leave a retryable occurrence and no delivery timestamp.
	check(dispatch(ctx, db, http.DefaultTransport))
	var attempts int
	check(db.QueryRow(ctx, "SELECT attempts FROM nodeira_pilot.reminders WHERE retry_at>now() AND delivered_at IS NULL").Scan(&attempts))
	if attempts != 1 {
		t.Fatal(attempts)
	}
	_, err := db.Exec(ctx, "UPDATE nodeira_pilot.reminders SET retry_at=NULL")
	check(err)
	check(dispatch(ctx, db, target.Client().Transport))
	if click := <-clicks; !strings.Contains(click, id) {
		t.Fatal(click)
	}
	if dispatch(ctx, db, target.Client().Transport) == nil {
		t.Fatal("duplicate")
	}
	var items []reminder
	check(json.Unmarshal([]byte(call("/v3/reminders", web, nil, 200)), &items))
	if len(items) != 1 || items[0].Delivered == nil {
		t.Fatal(items)
	}
	invoke("update_reminder", object{"vault": vault, "action": "snooze", "id": items[0].ID, "version": items[0].Version, "due": time.Now().Add(time.Hour)}, false)
	check(json.Unmarshal([]byte(invoke("list_reminders", object{}, false)), &items))
	if len(items) != 1 || items[0].Delivered != nil || items[0].Version != 2 {
		t.Fatal(items)
	}
	e := reminderEdit{"complete", items[0]}
	call("/v3/reminders", web, e, 200)
	call("/v3/reminders", web, e, 409)
	// A promoted item is the same synced block, with a separate, derived alert.
	pageID := recordID("", "")
	item := paragraph(recordID("", ""), "Pick up milk")
	item["kind"] = "core.check"
	item["props"] = object{"checked": false}
	src := object{"vault": vault, "entry": object{"folder": nil, "file": nil, "editor": object{"id": pageID, "schemaVersion": 1, "title": "Shopping", "properties": object{}, "blocks": []any{item}}}}
	raw, err := json.Marshal(src)
	check(err)
	var feed string
	var cursor int64
	check(db.QueryRow(ctx, "SELECT server_id::text,cursor FROM nodeira_pilot.feed WHERE account_id=$1", ownerID).Scan(&feed, &cursor))
	owner := api
	owner.user.Account = ownerID
	pushed, err := owner.exchange(ctx, request{Server: feed, After: cursor, Changes: []change{{ID: pageID, Data: raw}}})
	check(err)
	if len(pushed.Changes) != 1 {
		t.Fatal(pushed)
	}
	if invoke("list_tasks", object{}, false) != "[]" {
		t.Fatal("plain checklist leaked into tasks")
	}
	details := object{"vault": vault, "page": pageID, "block": item["id"], "revision": pushed.Changes[0].Rev, "priority": "high", "taskDate": "2030-03-01", "remindAt": time.Now().Add(-time.Minute).Format(time.RFC3339)}
	promoted := parse(invoke("promote_task", details, false))
	invoke("promote_task", details, true)
	checkAlert := func(want int) {
		t.Helper()
		var count int
		check(db.QueryRow(ctx, "SELECT count(*) FROM nodeira_pilot.reminders WHERE task_block=$1 AND account_id=$2 AND NOT completed", item["id"], ownerID).Scan(&count))
		if count != want {
			t.Fatalf("task alerts %d, want %d", count, want)
		}
	}
	checkAlert(1)
	check(dispatch(ctx, db, target.Client().Transport))
	if click := <-clicks; click != origin+"/#/tasks/"+pageID+"/"+item["id"].(string) {
		t.Fatal(click)
	}
	rename := parse(invoke("edit_note", object{"vault": vault, "page": pageID, "title": "Grocery run", "revision": promoted["revision"]}, false))
	if dispatch(ctx, db, target.Client().Transport) == nil {
		t.Fatal("unrelated edit rearmed the reminder")
	}
	if !strings.Contains(invoke("list_tasks", object{"state": "open"}, false), "Pick up milk") {
		t.Fatal("missing task")
	}
	changeTask := object{"vault": vault, "page": pageID, "block": item["id"], "revision": rename["revision"], "action": "complete"}
	done := parse(invoke("update_task", changeTask, false))
	checkAlert(0)
	if done["completed"] != true {
		t.Fatal(done)
	}
	back, err := owner.exchange(ctx, request{Server: feed, After: cursor})
	check(err)
	if !strings.Contains(string(back.Changes[0].Data), `"checked":true`) {
		t.Fatal("source checkbox not synced")
	}
	changeTask["action"] = "reopen"
	changeTask["revision"] = done["revision"]
	reopened := parse(invoke("update_task", changeTask, false))
	checkAlert(1)
	if dispatch(ctx, db, target.Client().Transport) == nil {
		t.Fatal("reopening resent a delivered alert")
	}
	changeTask["action"] = "demote"
	changeTask["revision"] = reopened["revision"]
	invoke("update_task", changeTask, false)
	checkAlert(0)
	if invoke("list_tasks", object{}, false) != "[]" {
		t.Fatal("demotion failed")
	}
	invoke("create_task", object{"vault": recordID("", ""), "label": "outside grant"}, true)
	invoke("create_task", object{"vault": vault, "label": "invalid", "taskDate": "bad date"}, true)
	created := parse(invoke("create_task", object{"vault": vault, "label": "Recurring", "frequency": "monthly", "taskDate": "2096-01-31", "remindAt": "2096-01-30T08:00:00Z"}, false))
	completed := parse(invoke("update_task", object{"vault": vault, "page": created["page"], "block": created["block"], "revision": created["revision"], "action": "complete", "label": "Renamed"}, false))
	if completed["label"] != "Renamed" {
		t.Fatal(completed)
	}
	if child(completed, "schedule")["date"] != "2096-02-29" || completed["completed"] != false {
		t.Fatal(completed)
	}
	var links []object
	check(json.Unmarshal([]byte(call("/v3/connectors", web, nil, 200)), &links))
	for _, v := range links {
		call("/v3/connectors", web, object{"action": "revoke", "id": v["id"]}, 200)
	}
	call("/mcp", token, nil, 401)
}
