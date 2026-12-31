package main

import (
	"context"
	"crypto/rand"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFirstOwner(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	key := rand.Text() + rand.Text()
	const origin = "https://notes.example.org"
	service := func() *authService {
		a, err := configureAuth(ctx, origin)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	submit := func(a *authService, site, token, user, pw string) int {
		r := httptest.NewRequest("POST", "/v3/auth/setup", strings.NewReader(fmt.Sprintf(`{"setupToken":%q,"username":%q,"password":%q}`, token, user, pw)))
		r.Header.Set("Origin", site)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		server{db: db, remote: true, auth: a}.ServeHTTP(w, r)
		if strings.Contains(w.Body.String(), key) {
			t.Error("setup token leaked")
		}
		return w.Code
	}
	t.Setenv("NODEIRA_SETUP_TOKEN", "")
	if submit(service(), origin, key, "first", passwordFixture) != 404 {
		t.Fatal("setup enabled without key")
	}
	t.Setenv("NODEIRA_SETUP_TOKEN", "short")
	if _, err := configuredSetup(); err == nil {
		t.Fatal("accepted short secret")
	}
	t.Setenv("NODEIRA_SETUP_TOKEN", key)
	a, b := service(), service()
	if submit(a, origin, "", "first", passwordFixture) != 403 || submit(a, origin, "incorrect", "first", passwordFixture) != 403 || submit(a, "https://other.example", key, "first", passwordFixture) != 403 || submit(a, "", key, "first", passwordFixture) != 403 || submit(a, origin, key, "first", "weak") != 400 {
		t.Fatal("invalid attempt accepted")
	}
	results := make(chan int, 2)
	go func() { results <- submit(a, origin, key, "first", passwordFixture) }()
	go func() { results <- submit(b, origin, key, "second", passwordFixture) }()
	statuses := map[int]int{}
	for range 2 {
		statuses[<-results]++
	}
	if statuses[200] != 1 || statuses[409] != 1 {
		t.Fatalf("concurrent results %v", statuses)
	}
	if submit(service(), origin, key, "third", passwordFixture) != 409 {
		t.Fatal("setup reopened on restart")
	}
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM nodeira_pilot.versions WHERE account_id=$1", ownerID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("seeded %d rows: %v", count, err)
	}
}
func TestFirstOwnerBrowser(t *testing.T) { testAccountUI(t, "ops/test-setup.cjs") }

func TestSetupClosedWithOtherAccount(t *testing.T) {
	ctx := context.Background()
	db := isolatedPool(t)
	if err := upgrade(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := provisionAccount(ctx, db, "member", []string{"create"}, passwordHash(passwordFixture)); err != nil {
		t.Fatal(err)
	}
	a := authService{setupDigest: digest(rand.Text() + rand.Text())}
	if available, err := a.setupAvailable(ctx, db); err != nil || available {
		t.Fatalf("unexpected setup availability %v: %v", available, err)
	}
	if err := provisionAccount(ctx, db, "late", []string{"setup"}, passwordHash(passwordFixture)); err != errSetupClosed {
		t.Fatalf("setup on existing installation: %v", err)
	}
}
