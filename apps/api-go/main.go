// Personal sync service. Remote access is optional and always uses TLS.
package main

import (
	"context"
	"crypto/tls"
	_ "embed"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"regexp"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

//go:embed integrations.sql
var integrationsSchema string

//go:embed tasks.sql
var tasksSchema string

//go:embed codex.sql
var codexSchema string

//go:embed avatar.sql
var avatarSchema string

//go:embed admin.sql
var adminSchema string

//go:embed openapi.yaml
var apiContract string
var serverVersion = regexp.MustCompile(`(?m)^  version: (.+)$`).FindStringSubmatch(apiContract)[1]

type server struct {
	auth     *authService
	user     session
	releases releases
	db       *pgxpool.Pool
	token    string
	remote   bool
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, nil)))
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx); err != nil {
		slog.Error("service stopped", "error", err)
		os.Exit(1)
	}
}

func localAddress() (string, error) {
	addr := os.Getenv("NODEIRA_LOCAL_ADDR")
	if addr == "" {
		addr = "127.0.0.1:17451"
	}
	ip, err := netip.ParseAddrPort(addr)
	if err != nil || !ip.Addr().IsLoopback() || ip.Port() == 0 {
		return "", errors.New("NODEIRA_LOCAL_ADDR must use a loopback address and nonzero port")
	}
	return addr, nil
}

func run(ctx context.Context) error {
	if len(os.Args) == 2 && os.Args[1] == "tls-check" {
		return checkTLS(ctx)
	}
	if len(os.Args) == 2 && os.Args[1] == "provision" {
		return provision("/state/private", os.Getenv("NODEIRA_LISTEN_TLS"))
	}
	local, err := localAddress()
	if err != nil {
		return err
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		client := http.Client{Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		resp, err := client.Get("http://" + local + "/readyz")
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent {
			return errors.New("not ready")
		}
		return nil
	}
	token := os.Getenv("NODEIRA_SYNC_TOKEN")
	url := os.Getenv("NODEIRA_DATABASE_URL")
	publicHost := os.Getenv("NODEIRA_PUBLIC_HOST")
	if url == "" {
		return errors.New("set NODEIRA_DATABASE_URL")
	}
	if len(token) < 32 && (publicHost == "" || token != "") {
		return errors.New("set a random NODEIRA_SYNC_TOKEN of at least 32 characters")
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return errors.New("invalid database configuration")
	}
	if cfg.MaxConns > 16 {
		cfg.MaxConns = 16
	}
	if cfg.MinConns > cfg.MaxConns {
		return errors.New("pool_min_conns exceeds connection limit")
	}
	db, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return errors.New("cannot start database pool")
	}
	defer db.Close()
	listeners := []*http.Server{endpoint(local, probes(server{db: db, token: token, releases: configuredReleases()}))}
	individual := os.Getenv("NODEIRA_INDIVIDUAL_DEVICES")
	if host := publicHost; host != "" {
		if !validPublicHost(host) || os.Getenv("NODEIRA_LISTEN_TLS") != "" || (individual != "" && individual != "1") || os.Getenv("NODEIRA_REMOTE_TOKEN") != "" {
			return errors.New("Caddy requires a DNS hostname, individual devices and no other remote listener")
		}
		var auth *authService
		if len(os.Args) == 1 {
			auth, err = configureAuth(ctx, "https://"+host)
			if err != nil {
				return err
			}
		}
		public := server{auth: auth, db: db, remote: true, releases: configuredReleases()}
		listeners = append(listeners, endpoint(":3001", caddyHandler(host, public)))
	} else if addr := os.Getenv("NODEIRA_LISTEN_TLS"); addr != "" {
		remote, err := remoteEndpoint(addr, db)
		if err != nil {
			return err
		}
		listeners = append(listeners, remote)
	}
	startup, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if err = upgrade(startup, db); err != nil {
		return fmt.Errorf("database startup: %w", err)
	}
	if len(os.Args) > 1 {
		if os.Args[1] == "accounts" {
			return manageAccount(startup, db, os.Args[2:])
		}
		if os.Args[1] != "devices" || len(listeners) != 2 || (publicHost == "" && individual != "1") {
			return errors.New("expected devices command with individual remote access enabled")
		}
		return manage(startup, db, os.Args[2:])
	}
	if os.Getenv("NODEIRA_PUBLIC_HOST") != "" {
		if err := bootstrapOwner(startup, db, os.Getenv("NODEIRA_BOOTSTRAP_USER"), os.Getenv("NODEIRA_BOOTSTRAP_PASSWORD")); err != nil {
			return fmt.Errorf("owner initialization: %w", err)
		}
	}
	worker, stopWorker := context.WithCancel(ctx)
	defer stopWorker()
	go scheduler(worker, db)
	return serve(ctx, listeners)
}

func remoteEndpoint(addr string, db *pgxpool.Pool) (*http.Server, error) {
	if _, err := tailnetAddress(addr); err != nil {
		return nil, err
	}
	remoteToken := os.Getenv("NODEIRA_REMOTE_TOKEN")
	individual := os.Getenv("NODEIRA_INDIVIDUAL_DEVICES") == "1"
	if !individual && (len(remoteToken) < 32 || remoteToken == os.Getenv("NODEIRA_SYNC_TOKEN")) {
		return nil, errors.New("set a separate remote credential")
	}
	cert, err := tls.LoadX509KeyPair(os.Getenv("NODEIRA_TLS_CERT"), os.Getenv("NODEIRA_TLS_KEY"))
	if err != nil {
		return nil, fmt.Errorf("load TLS credentials: %w", err)
	}
	remote := endpoint(addr, server{db: db, token: remoteToken, remote: individual, releases: configuredReleases()})
	remote.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}}
	return remote, nil
}

func endpoint(addr string, handler http.Handler) *http.Server {
	return &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 30 * time.Second}
}

func probes(s server) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var cursor int64
		if err := s.db.QueryRow(ctx, "SELECT cursor FROM nodeira_pilot.feed WHERE account_id=$1", ownerID).Scan(&cursor); err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	if s.token != "" {
		mux.Handle("/", s)
	}
	return mux
}

func serve(ctx context.Context, endpoints []*http.Server) error {
	sockets := make([]net.Listener, len(endpoints))
	for i, api := range endpoints {
		ln, err := net.Listen("tcp", api.Addr)
		if err != nil {
			return err
		}
		defer ln.Close()
		if api.TLSConfig != nil {
			ln = tls.NewListener(ln, api.TLSConfig)
		}
		sockets[i] = ln
	}
	failed := make(chan error, len(endpoints))
	for i, api := range endpoints {
		slog.Info("sync listening", "address", api.Addr, "tls", api.TLSConfig != nil)
		go func() { failed <- api.Serve(sockets[i]) }()
	}
	var err error
	select {
	case err = <-failed:
	case <-ctx.Done():
	}
	deadline, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	done := make(chan error, len(endpoints))
	for _, api := range endpoints {
		go func() {
			e := api.Shutdown(deadline)
			if e != nil {
				api.Close()
			}
			done <- e
		}()
	}
	for range endpoints {
		err = errors.Join(err, <-done)
	}
	return err
}

// Apply each numbered schema change once, serializing competing server startups.
// The original pilot tables can already exist in a database without a ledger.
func upgrade(ctx context.Context, db *pgxpool.Pool) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(17181001);
        CREATE SCHEMA IF NOT EXISTS nodeira_pilot;
        CREATE TABLE IF NOT EXISTS nodeira_pilot.migrations (
          version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
        )`); err != nil {
		return err
	}
	migrations := []string{schema, devicesSchema, accountsSchema, integrationsSchema, tasksSchema, codexSchema, avatarSchema, adminSchema}
	var version, count int
	if err = tx.QueryRow(ctx, "SELECT coalesce(max(version),0),count(*) FROM nodeira_pilot.migrations").Scan(&version, &count); err != nil {
		return err
	}
	if version != count || version > len(migrations) {
		return errors.New("unsupported database schema version")
	}
	for i := version; i < len(migrations); i++ {
		if _, err = tx.Exec(ctx, migrations[i]); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO nodeira_pilot.migrations(version) VALUES ($1)", i+1); err != nil {
			return err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	return migrate(ctx, db)
}
