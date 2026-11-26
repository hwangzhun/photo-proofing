package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

const prismaLedger = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    id varchar(36) PRIMARY KEY NOT NULL,
    checksum varchar(64) NOT NULL,
    finished_at timestamptz,
    migration_name varchar(255) NOT NULL,
    logs text,
    rolled_back_at timestamptz,
    started_at timestamptz NOT NULL DEFAULT now(),
    applied_steps_count integer NOT NULL DEFAULT 0
)`

type migration struct {
	name string
	sql  []byte
}

var migrationName = regexp.MustCompile(`^\d{14}_[a-z][a-z0-9_]*$`)

func migrationsFrom(directory string) ([]migration, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return nil, err
	}
	var migrations []migration
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if !migrationName.MatchString(entry.Name()) {
			return nil, fmt.Errorf("invalid migration directory: %s", entry.Name())
		}
		sql, err := os.ReadFile(filepath.Join(directory, entry.Name(), "migration.sql"))
		if err != nil {
			return nil, err
		}
		migrations = append(migrations, migration{name: entry.Name(), sql: sql})
	}
	if len(migrations) == 0 {
		return nil, fmt.Errorf("no migrations found in %s", directory)
	}
	sort.Slice(migrations, func(left, right int) bool { return migrations[left].name < migrations[right].name })
	return migrations, nil
}

func checksum(sql []byte) string {
	digest := sha256.Sum256(sql)
	return hex.EncodeToString(digest[:])
}

func checksumMatches(sql []byte, stored string) bool {
	unix := bytes.ReplaceAll(sql, []byte("\r\n"), []byte("\n"))
	windows := bytes.ReplaceAll(unix, []byte("\n"), []byte("\r\n"))
	return checksum(sql) == stored || checksum(unix) == stored || checksum(windows) == stored
}

func migrate(ctx context.Context, database *pgxpool.Pool, directory string) error {
	migrations, err := migrationsFrom(directory)
	if err != nil {
		return err
	}
	connection, err := database.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("connect migration database: %w", err)
	}
	defer connection.Release()
	if _, err := connection.Exec(ctx, "SELECT pg_advisory_lock(981742306)"); err != nil {
		return err
	}
	defer func() {
		if _, err := connection.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock(981742306)"); err != nil {
			_ = connection.Conn().Close(context.WithoutCancel(ctx))
		}
	}()
	if err := pgx.BeginFunc(ctx, connection, func(tx pgx.Tx) error {
		return applyApplicationMigrations(ctx, tx, migrations)
	}); err != nil {
		return err
	}
	river, err := rivermigrate.New(riverpgxv5.New(database), nil)
	if err != nil {
		return err
	}
	if _, err := river.Migrate(ctx, rivermigrate.DirectionUp, nil); err != nil {
		return fmt.Errorf("apply River migrations: %w", err)
	}
	return nil
}

func applyApplicationMigrations(ctx context.Context, tx pgx.Tx, migrations []migration) error {
	if _, err := tx.Exec(ctx, prismaLedger); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, `
SELECT migration_name, checksum, finished_at IS NOT NULL
FROM "_prisma_migrations" WHERE rolled_back_at IS NULL`)
	if err != nil {
		return err
	}
	defer rows.Close()
	applied := make(map[string]string)
	for rows.Next() {
		var name, digest string
		var finished bool
		if err := rows.Scan(&name, &digest, &finished); err != nil {
			return err
		}
		if _, exists := applied[name]; !finished || exists {
			return fmt.Errorf("incomplete or duplicate migration: %s", name)
		}
		applied[name] = digest
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for index, migration := range migrations {
		stored, exists := applied[migration.name]
		if exists != (index < len(applied)) {
			return fmt.Errorf("unexpected migration history at %s", migration.name)
		}
		if exists && !checksumMatches(migration.sql, stored) {
			return fmt.Errorf("migration checksum mismatch: %s", migration.name)
		}
	}
	if len(applied) > len(migrations) {
		return fmt.Errorf("database has migrations absent from this version")
	}
	for _, migration := range migrations[len(applied):] {
		if _, err := tx.Exec(ctx, string(migration.sql), pgx.QueryExecModeSimpleProtocol); err != nil {
			return fmt.Errorf("apply migration %s: %w", migration.name, err)
		}
		if _, err := tx.Exec(ctx, `
INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count)
VALUES (gen_random_uuid()::text, $1, $2, now(), 1)`, checksum(migration.sql), migration.name); err != nil {
			return err
		}
	}
	return nil
}
