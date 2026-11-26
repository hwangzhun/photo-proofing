package main

import (
	"context"
	"encoding/json"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

type proofingJob struct {
	Task       string `json:"task"`
	ID         string `json:"id"`
	Regenerate bool   `json:"regenerate,omitempty"`
}

func (proofingJob) Kind() string { return "photo_proofing" }

func numberEnv(key string, fallback, max int) int {
	number, err := strconv.Atoi(env(key, ""))
	if err != nil || number < 1 || number > max {
		return fallback
	}
	return number
}

func (app *backend) enqueue(ctx context.Context, tx pgx.Tx, job proofingJob) error {
	_, err := app.queue.InsertTx(ctx, tx, job, &river.InsertOpts{Queue: job.Task, MaxAttempts: 4})
	return err
}

type multipartCleanup struct {
	Key      string `json:"key"`
	UploadID string `json:"uploadId"`
}

func (app *backend) planCleanup(ctx context.Context, tx pgx.Tx, projectID string, keys []string, multipart []multipartCleanup) error {
	if len(keys) == 0 {
		return nil
	}
	if multipart == nil {
		multipart = []multipartCleanup{}
	}
	payload, err := json.Marshal(multipart)
	if err != nil {
		return err
	}
	var id string
	if err := tx.QueryRow(ctx, `
INSERT INTO "StorageCleanup" (id,"projectId",keys,multipart) VALUES (gen_random_uuid()::text,$1,$2,$3) RETURNING id`,
		projectID, keys, payload).Scan(&id); err != nil {
		return err
	}
	return app.enqueue(ctx, tx, proofingJob{Task: "cleanup", ID: id})
}

func (app *backend) initQueue() error {
	var err error
	app.queue, err = river.NewClient(riverpgxv5.New(app.db), &river.Config{JobTimeout: 5 * time.Minute})
	return err
}
