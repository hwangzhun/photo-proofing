package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

type jobWorker struct {
	river.WorkerDefaults[proofingJob]
	app *backend
}

func (worker *jobWorker) Work(ctx context.Context, job *river.Job[proofingJob]) error {
	args := job.Args
	switch args.Task {
	case "image":
		return worker.app.processImage(ctx, args.ID, args.Regenerate, job.Attempt >= job.MaxAttempts)
	case "watermark":
		return worker.app.regenerateWatermarks(ctx, args.ID)
	case "cleanup":
		return worker.app.cleanupStorage(ctx, args.ID)
	case "export":
		return worker.app.runArchive(ctx, args.ID, job.Attempt >= job.MaxAttempts)
	case "sweep":
		return worker.app.sweep(ctx)
	default:
		return river.JobCancel(errors.New("unknown job task"))
	}
}

func (worker *jobWorker) Timeout(job *river.Job[proofingJob]) time.Duration {
	if validChoice(job.Args.Task, "watermark", "export") {
		return time.Hour
	}
	return 5 * time.Minute
}

func (worker *jobWorker) NextRetry(job *river.Job[proofingJob]) time.Time {
	return time.Now().Add(5 * time.Second * time.Duration(1<<min(8, job.Attempt-1)))
}

func (app *backend) work(ctx context.Context) error {
	workers := river.NewWorkers()
	river.AddWorker(workers, &jobWorker{app: app})
	scheduled := river.NewPeriodicJob(river.PeriodicInterval(10*time.Minute), func() (river.JobArgs, *river.InsertOpts) {
		return proofingJob{Task: "sweep"}, &river.InsertOpts{Queue: "sweep", MaxAttempts: 4}
	}, nil)
	worker, err := river.NewClient(riverpgxv5.New(app.db), &river.Config{
		Logger: slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})),
		Queues: map[string]river.QueueConfig{
			"image":   {MaxWorkers: numberEnv("IMAGE_WORKER_CONCURRENCY", 2, 8)},
			"cleanup": {MaxWorkers: 1}, "watermark": {MaxWorkers: 1}, "sweep": {MaxWorkers: 1}, "export": {MaxWorkers: 1},
		}, Workers: workers, PeriodicJobs: []*river.PeriodicJob{scheduled},
	})
	if err != nil {
		return err
	}
	if err := worker.Start(context.WithoutCancel(ctx)); err != nil {
		return err
	}
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		if ctx.Err() == nil {
			heartbeat, bounded := context.WithTimeout(ctx, 5*time.Second)
			if err := app.db.Ping(heartbeat); err == nil && app.workerHealth != "" {
				_ = os.WriteFile(app.workerHealth, []byte("healthy\n"), 0600)
			}
			bounded()
		}
		select {
		case <-ctx.Done():
			shutdown, cancel := context.WithTimeout(context.Background(), 25*time.Second)
			defer cancel()
			return worker.Stop(shutdown)
		case <-ticker.C:
		}
	}
}

func (app *backend) regenerateWatermarks(ctx context.Context, projectID string) error {
	cursor := ""
	for {
		exhausted := false
		err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `
SELECT p.id FROM "Photo" p JOIN "Project" pr ON pr.id=p."projectId"
WHERE p."projectId"=$1 AND p."processingStatus"='READY' AND p.id>$2 AND pr.settings->>'watermark'='true'
ORDER BY p.id LIMIT 200`, projectID, cursor)
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return err
			}
			for _, id := range ids {
				if err := app.enqueue(ctx, tx, proofingJob{Task: "image", ID: id, Regenerate: true}); err != nil {
					return err
				}
				cursor = id
			}
			exhausted = len(ids) < 200
			return nil
		})
		if err != nil || exhausted {
			return err
		}
	}
}

func (app *backend) cleanupStorage(ctx context.Context, id string) error {
	var keys []string
	var stored json.RawMessage
	err := app.db.QueryRow(ctx, `SELECT keys,multipart FROM "StorageCleanup" WHERE id=$1`, id).Scan(&keys, &stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var multipart []multipartCleanup
	if err := json.Unmarshal(stored, &multipart); err != nil {
		return err
	}
	targets := make(map[string]storageTarget)
	resolve := func(id string) (storageTarget, error) {
		if target, exists := targets[id]; exists {
			return target, nil
		}
		target, err := app.resolveStorage(ctx, id)
		if err == nil {
			targets[id] = target
		}
		return target, err
	}
	for _, item := range multipart {
		storageID, key := splitObjectKey(item.Key)
		target, err := resolve(storageID)
		if err != nil {
			return err
		}
		_, err = target.Client.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: &target.Bucket, Key: &key, UploadId: &item.UploadID})
		if err != nil && !storageError(err, "NoSuchUpload", "NotFound", "404") {
			return err
		}
	}
	groups := make(map[string][]types.ObjectIdentifier)
	for _, stored := range keys {
		storageID, key := splitObjectKey(stored)
		groups[storageID] = append(groups[storageID], types.ObjectIdentifier{Key: aws.String(key)})
	}
	for storageID, objects := range groups {
		target, err := resolve(storageID)
		if err != nil {
			return err
		}
		for start := 0; start < len(objects); start += 1000 {
			result, err := target.Client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
				Bucket: &target.Bucket, Delete: &types.Delete{Objects: objects[start:min(len(objects), start+1000)], Quiet: aws.Bool(true)},
			})
			if err != nil {
				return err
			}
			if len(result.Errors) > 0 {
				return errors.New("storage object deletion rejected")
			}
		}
	}
	_, err = app.db.Exec(ctx, `DELETE FROM "StorageCleanup" WHERE id=$1`, id)
	return err
}

func (app *backend) sweep(ctx context.Context) error {
	if _, err := app.db.Exec(ctx, `DELETE FROM "GalleryRateLimit" WHERE "expiresAt"<=now()`); err != nil {
		return err
	}
	if _, err := app.db.Exec(ctx, `DELETE FROM "Session" WHERE "expiresAt"<=now() AND token LIKE 'go:%'`); err != nil {
		return err
	}
	type expiredItem struct {
		ID, ProjectID, Key string
		UploadID           *string
		Export             bool
	}
	rows, err := app.db.Query(ctx, `
(SELECT id,"projectId",COALESCE("storageKey",'projects/'||"projectId"||'/exports/'||id||'.zip'),NULL::text,true
 FROM "ExportJob" WHERE "expiresAt"<=now() ORDER BY "expiresAt" LIMIT 200)
UNION ALL
(SELECT id,"projectId","storageKey","uploadId",false FROM "Photo"
 WHERE "processingStatus"='UPLOADING' AND "updatedAt"<now()-interval '24 hours' ORDER BY "updatedAt" LIMIT 200)`)
	if err != nil {
		return err
	}
	expired, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (expiredItem, error) {
		var item expiredItem
		err := row.Scan(&item.ID, &item.ProjectID, &item.Key, &item.UploadID, &item.Export)
		return item, err
	})
	if err != nil {
		return err
	}
	for _, item := range expired {
		err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT id FROM "Project" WHERE id=$1 FOR UPDATE`, item.ProjectID); err != nil {
				return err
			}
			query := `DELETE FROM "Photo" WHERE id=$1 AND "processingStatus"='UPLOADING' AND "updatedAt"<now()-interval '24 hours'`
			if item.Export {
				query = `DELETE FROM "ExportJob" WHERE id=$1 AND "expiresAt"<=now()`
			}
			deleted, err := tx.Exec(ctx, query, item.ID)
			if err != nil || deleted.RowsAffected() == 0 {
				return err
			}
			var multipart []multipartCleanup
			if item.UploadID != nil {
				multipart = []multipartCleanup{{Key: item.Key, UploadID: *item.UploadID}}
			}
			return app.planCleanup(ctx, tx, item.ProjectID, []string{item.Key}, multipart)
		})
		if err != nil {
			return err
		}
	}
	return nil
}
