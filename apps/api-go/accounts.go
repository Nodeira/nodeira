package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	_ "embed"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/argon2"
)

//go:embed accounts.sql
var accountsSchema string

const ownerID = "00000000-0000-0000-0000-000000000001"

var accountName = regexp.MustCompile(`^[a-z0-9][a-z0-9._+@-]{0,127}$`)

// Format 1: version byte, 16-byte salt and 32-byte Argon2id verifier.
func passwordHash(password string) []byte {
	salt := make([]byte, 16)
	rand.Read(salt)
	return append(append([]byte{1}, salt...), argon2.IDKey([]byte(password), salt, 3, 64*1024, 1, 32)...)
}
func verifyPassword(password string, hash []byte) bool {
	valid := len(hash) == 49 && hash[0] == 1
	if !valid {
		hash = make([]byte, 49)
	}
	actual := argon2.IDKey([]byte(password), hash[1:17], 3, 64*1024, 1, 32)
	return subtle.ConstantTimeCompare(actual, hash[17:]) == 1 && valid
}

func manageAccount(ctx context.Context, db *pgxpool.Pool, args []string) error {
	if len(args) < 2 || (args[0] != "owner" && args[0] != "create" && args[0] != "reset" && args[0] != "link") {
		return errors.New("accounts owner|create|reset USERNAME (password on stdin), or accounts link USERNAME ISSUER SUBJECT")
	}
	name := strings.ToLower(args[1])
	if !accountName.MatchString(name) {
		return errors.New("invalid username")
	}
	var hash []byte
	if args[0] == "link" {
		if len(args) != 4 || !strings.HasPrefix(args[2], "https://") || args[3] == "" {
			return errors.New("supply exact OIDC issuer and subject")
		}
	} else {
		if len(args) != 2 {
			return errors.New("read the password from stdin")
		}
		raw, err := io.ReadAll(io.LimitReader(os.Stdin, 1027))
		if err != nil {
			return err
		}
		pw := strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r")
		if len(pw) < 15 || len(pw) > 1024 || strings.ContainsAny(pw, "\r\n") {
			return errors.New("use a single password of 15 to 1024 bytes")
		}
		hash = passwordHash(pw)
	}
	return provisionAccount(ctx, db, name, args, hash)
}

var errAccountChange = errors.New("account operation failed, check username, identity or owner status")

func provisionAccount(ctx context.Context, db *pgxpool.Pool, name string, args []string, hash []byte) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	if args[0] == "setup" {
		// Serialize first use across replicas and concurrent CLI account creation.
		if _, err = tx.Exec(ctx, "LOCK TABLE nodeira_pilot.accounts IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		var available bool
		if err = tx.QueryRow(ctx, setupEligible, ownerID).Scan(&available); err != nil {
			return err
		}
		if !available {
			return errSetupClosed
		}
	}
	switch args[0] {
	case "owner", "setup":
		err = tx.QueryRow(ctx, `UPDATE nodeira_pilot.accounts SET username=$1,password_hash=$2 WHERE id=$3 AND username IS NULL RETURNING id::text`, name, hash, ownerID).Scan(&id)
	case "create":
		err = tx.QueryRow(ctx, `INSERT INTO nodeira_pilot.accounts(username,password_hash) VALUES($1,$2) RETURNING id::text`, name, hash).Scan(&id)
		if err == nil {
			_, err = tx.Exec(ctx, "INSERT INTO nodeira_pilot.feed(account_id) VALUES($1)", id)
		}
	case "promote", "demote":
		err = tx.QueryRow(ctx, "UPDATE nodeira_pilot.accounts SET administrator=$1 WHERE username=$2 AND id<>$3 AND administrator<>$1 RETURNING id::text", args[0] == "promote", name, ownerID).Scan(&id)
	case "reset", "reset-other", "reset-member":
		// Check the target's role in the UPDATE so simultaneous promotion cannot bypass it.
		err = tx.QueryRow(ctx, `UPDATE nodeira_pilot.accounts SET password_hash=$1 WHERE username=$2
 AND ($3 OR id<>$4) AND ($5 OR NOT administrator) RETURNING id::text`, hash, name, args[0] == "reset", ownerID, args[0] != "reset-member").Scan(&id)
	case "link":
		err = tx.QueryRow(ctx, `UPDATE nodeira_pilot.accounts SET issuer=$1,subject=$2 WHERE username=$3 RETURNING id::text`, args[2], args[3], name).Scan(&id)
	default:
		return errors.New("unknown account operation")
	}
	if err != nil {
		return errAccountChange
	}
	// A phone can be the first client. Seed only a completely empty account.
	if args[0] == "create" || args[0] == "owner" || args[0] == "setup" {
		_, err = tx.Exec(ctx, `WITH seeded AS (
          UPDATE nodeira_pilot.feed SET cursor=1 WHERE account_id=$1 AND cursor=0
          RETURNING account_id, gen_random_uuid() AS vault)
          INSERT INTO nodeira_pilot.versions(account_id,seq,id,vault,payload)
          SELECT account_id,1,vault,vault,convert_to(json_build_object('vault',vault,'name','Personal','icon','star','folders',json_build_array())::text,'UTF8')
          FROM seeded`, id)
		if err != nil {
			return err
		}
	}
	switch args[0] {
	case "reset", "reset-other", "reset-member", "link", "promote", "demote":
		if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.connectors SET revoked=now() WHERE account_id=$1 AND revoked IS NULL", id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE nodeira_pilot.devices SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL", id); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// Bootstrap only the reserved owner on a managed installation without an
// interactive shell. Redeploying must never reset an existing password.
func bootstrapOwner(ctx context.Context, db *pgxpool.Pool, username, password string) error {
	if username == "" && password == "" {
		return nil
	}
	name := strings.ToLower(username)
	if !accountName.MatchString(name) || len(password) < 15 || len(password) > 1024 || strings.ContainsAny(password, "\r\n") {
		return errors.New("supply a valid bootstrap username and password together")
	}
	var existing string
	if err := db.QueryRow(ctx, "SELECT coalesce(username,'') FROM nodeira_pilot.accounts WHERE id=$1", ownerID).Scan(&existing); err != nil {
		return err
	}
	if existing != "" && existing != name {
		return errors.New("the owner is already registered with a different name")
	}
	if existing == "" {
		if err := provisionAccount(ctx, db, name, []string{"owner"}, passwordHash(password)); err != nil {
			return err
		}
	}
	var hash []byte
	if err := db.QueryRow(ctx, "SELECT password_hash FROM nodeira_pilot.accounts WHERE id=$1 AND username=$2", ownerID, name).Scan(&hash); err != nil {
		return err
	}
	if !verifyPassword(password, hash) {
		return errors.New("owner password differs, remove the bootstrap settings")
	}
	return nil
}
