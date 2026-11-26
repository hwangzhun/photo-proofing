package main

import (
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
)

func (app *backend) listRetouch(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	projectID := request.PathValue("id")
	if projectID != "" {
		if err := requireProject(ctx, app.db, projectID, user.ID, false); err != nil {
			return err
		}
	}
	status := request.URL.Query().Get("status")
	if !validChoice(status, "", "PENDING", "IN_PROGRESS", "DONE") {
		return invalid("输入内容不符合要求")
	}
	page, err := positivePage(request.URL.Query().Get("page"))
	if err != nil {
		return err
	}
	return writeQueryJSON(response, request, app.db, `
WITH base AS (
  SELECT t.*,p.name AS project FROM "RetouchTask" t JOIN "Project" p ON p.id=t."projectId"
  WHERE p."ownerId"=$1 AND ($2='' OR p.id=$2)
), page AS (
  SELECT * FROM base WHERE ($3='' OR status::text=$3) ORDER BY "updatedAt" DESC,id ASC LIMIT 60 OFFSET $4
)
SELECT jsonb_build_object(
  'total',(SELECT count(*) FROM base WHERE $3='' OR status::text=$3),
  'counts',COALESCE((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) n FROM base GROUP BY status) x),'{}'::jsonb),
  'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'projectId',t."projectId",'project',t.project,
    'status',t.status,'internalNote',t."internalNote",'filename',p."originalFilename",'note',COALESCE(
       (SELECT r->>'note' FROM jsonb_array_elements(s.snapshot->'rows') r WHERE r->>'photoId'=t."photoId" LIMIT 1),''))
     ORDER BY t."updatedAt" DESC,t.id ASC)
  FROM page t JOIN "Photo" p ON p.id=t."photoId" JOIN "SelectionSubmission" s ON s.id=t."selectionSubmissionId"),'[]'::jsonb)
)`, user.ID, projectID, status, (page-1)*60)
}

func (app *backend) backfillRetouch(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct{ SubmissionID string }
	if err := readJSON(response, request, &input, 8192); err != nil {
		return err
	}
	if !uuidPattern.MatchString(input.SubmissionID) {
		return invalid("输入内容不符合要求")
	}
	ctx := request.Context()
	projectID := request.PathValue("id")
	var count int64
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, projectID, user.ID, true); err != nil {
			return err
		}
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM "Project" WHERE id=$1`, projectID).Scan(&status); err != nil {
			return err
		}
		if status == "ARCHIVED" {
			return apiError{status: 409, message: "已归档项目不能生成修图任务"}
		}
		result, err := loadSubmission(ctx, tx, projectID, input.SubmissionID)
		if err != nil {
			return err
		}
		ids := make([]string, 0)
		for _, row := range result.Snapshot.Rows {
			if row.Status == "SELECTED" {
				ids = append(ids, row.PhotoID)
			}
		}
		var existing int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM "Photo" WHERE "projectId"=$1 AND id=ANY($2)`, projectID, ids).Scan(&existing); err != nil {
			return err
		}
		if existing == 0 {
			return apiError{status: 409, message: "此提交没有可用于生成任务的精修照片"}
		}
		inserted, err := tx.Exec(ctx, `
INSERT INTO "RetouchTask" (id,"projectId","photoId","selectionSubmissionId","updatedAt")
SELECT gen_random_uuid()::text,$1,id,$2,now() FROM "Photo" WHERE "projectId"=$1 AND id=ANY($3)
ON CONFLICT ("selectionSubmissionId","photoId") DO NOTHING`, projectID, input.SubmissionID, ids)
		if err != nil {
			return err
		}
		count = inserted.RowsAffected()
		if status == "SUBMITTED" || (count > 0 && status == "COMPLETED") {
			_, err = tx.Exec(ctx, `UPDATE "Project" SET status='RETOUCHING',"updatedAt"=now() WHERE id=$1`, projectID)
		}
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, map[string]int64{"count": count})
	return nil
}

func (app *backend) updateRetouch(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct {
		IDs          []string
		Status       *string
		InternalNote *string
	}
	if err := readJSON(response, request, &input, 64<<10); err != nil {
		return err
	}
	if len(input.IDs) < 1 || len(input.IDs) > 200 || (input.Status == nil && (input.InternalNote == nil || len(input.IDs) != 1)) ||
		(input.Status != nil && !validChoice(*input.Status, "PENDING", "IN_PROGRESS", "DONE")) {
		return invalid("输入内容不符合要求")
	}
	if input.InternalNote != nil {
		*input.InternalNote = strings.TrimSpace(*input.InternalNote)
		if textLength(*input.InternalNote) > 2000 || strings.ContainsRune(*input.InternalNote, 0) {
			return invalid("输入内容不符合要求")
		}
	}
	for _, id := range input.IDs {
		if !uuidPattern.MatchString(id) {
			return invalid("输入内容不符合要求")
		}
	}
	slices.Sort(input.IDs)
	ids := slices.Compact(input.IDs)
	ctx := request.Context()
	projectID := request.PathValue("id")
	var count int64
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT t."projectId" FROM "RetouchTask" t JOIN "Project" p ON p.id=t."projectId"
WHERE t.id=ANY($1) AND p."ownerId"=$2 AND ($3='' OR p.id=$3) ORDER BY t."projectId"`, ids, user.ID, projectID)
		if err != nil {
			return err
		}
		projects, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		if len(projects) != len(ids) {
			return apiError{status: 404, message: "修图任务不存在"}
		}
		projects = slices.Compact(projects)
		for _, project := range projects {
			if err := requireProject(ctx, tx, project, user.ID, true); err != nil {
				return err
			}
		}
		updated, err := tx.Exec(ctx, `
UPDATE "RetouchTask" t SET status=COALESCE($2::"RetouchStatus",t.status),"internalNote"=COALESCE($3,t."internalNote"),
"completedAt"=CASE WHEN $2::"RetouchStatus" IS NULL THEN t."completedAt" WHEN $2='DONE' THEN now() END,
"updatedAt"=now()
FROM "Project" p WHERE p.id=t."projectId" AND p."ownerId"=$4 AND p.status<>'ARCHIVED' AND ($5='' OR p.id=$5) AND t.id=ANY($1)`,
			ids, input.Status, input.InternalNote, user.ID, projectID)
		if err != nil {
			return err
		}
		count = updated.RowsAffected()
		if count != int64(len(ids)) {
			return apiError{status: 409, message: "任务已归档或删除"}
		}
		if input.Status != nil {
			_, err = tx.Exec(ctx, `
WITH states AS (SELECT id,EXISTS (SELECT 1 FROM "RetouchTask" WHERE "projectId"=p.id AND status<>'DONE') AS pending
FROM "Project" p WHERE id=ANY($1))
UPDATE "Project" p SET status=CASE WHEN s.pending THEN 'RETOUCHING'::"ProjectStatus" ELSE 'COMPLETED'::"ProjectStatus" END,"updatedAt"=now()
FROM states s WHERE p.id=s.id AND (s.pending AND p.status='COMPLETED' OR NOT s.pending AND p.status='RETOUCHING')`, projects)
		}
		return err
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: 404, message: "修图任务不存在"}
		}
		return err
	}
	jsonResponse(response, 200, map[string]int64{"count": count})
	return nil
}
