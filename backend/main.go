package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/davidbyttow/govips/v2/vips"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
)

type backend struct {
	db             *pgxpool.Pool
	origin         string
	secure         bool
	secret         string
	storage        storageTarget
	queue          *river.Client[pgx.Tx]
	workerHealth   string
	passwordSlots  chan struct{}
	trustedProxies []string
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: proofing api | worker | migrate | admin:create EMAIL [NAME]")
	}
	switch args[0] {
	case "health":
		ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:8080/api/health", nil)
		if err != nil {
			return err
		}
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		_, _ = io.Copy(io.Discard, response.Body)
		if response.StatusCode != http.StatusOK {
			return errors.New("API is unavailable")
		}
		return nil
	case "worker:health":
		info, err := os.Stat(os.Getenv("WORKER_HEALTH_FILE"))
		if err != nil || time.Since(info.ModTime()) > 30*time.Second {
			return errors.New("worker heartbeat is unavailable")
		}
		return nil
	case "api", "worker", "migrate", "admin:create":
	default:
		return errors.New("unknown command")
	}
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return errors.New("invalid DATABASE_URL")
	}
	config.MaxConns = 12
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"
	database, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return errors.New("cannot configure PostgreSQL connection")
	}
	defer database.Close()
	switch args[0] {
	case "migrate":
		return migrate(ctx, database, env("MIGRATIONS_DIR", "../prisma/migrations"))
	case "admin:create":
		return createAdmin(ctx, database, args[1:], os.Stdin)
	}
	site, err := url.Parse(env("APP_URL", env("BETTER_AUTH_URL", "http://localhost:3000")))
	if err != nil || site.Host == "" || site.User != nil || (site.Scheme != "http" && site.Scheme != "https") {
		return errors.New("invalid APP_URL")
	}
	app := &backend{
		db:            database,
		origin:        site.Scheme + "://" + strings.ToLower(site.Host),
		secure:        site.Scheme == "https",
		secret:        os.Getenv("BETTER_AUTH_SECRET"),
		passwordSlots: make(chan struct{}, 2),
		workerHealth:  env("WORKER_HEALTH_FILE", ""),
	}
	for _, trusted := range strings.Split(os.Getenv("TRUSTED_PROXIES"), ",") {
		if trusted = strings.TrimSpace(trusted); trusted != "" {
			app.trustedProxies = append(app.trustedProxies, trusted)
		}
	}
	if textLength(app.secret) < 32 {
		return errors.New("BETTER_AUTH_SECRET must contain at least 32 characters")
	}
	app.storage, err = loadDefaultStorage(ctx)
	if err != nil {
		return fmt.Errorf("configure object storage: %w", err)
	}
	if err := app.initQueue(); err != nil {
		return fmt.Errorf("configure queue: %w", err)
	}
	vips.Startup(&vips.Config{ConcurrencyLevel: 2, MaxCacheFiles: 10, MaxCacheMem: 64 << 20, MaxCacheSize: 64})
	defer vips.Shutdown()
	if args[0] == "worker" {
		return app.work(ctx)
	}
	server := &http.Server{
		Addr:              env("GO_BIND", "127.0.0.1:8080"),
		Handler:           app.routes(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		log.Print(fmt.Errorf("proofing: %w", err))
		os.Exit(1)
	}
}
