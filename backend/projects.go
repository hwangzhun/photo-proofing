package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type projectInput struct {
	Name                string          `json:"name"`
	ClientName          string          `json:"clientName"`
	Description         string          `json:"description"`
	ShootDate           *string         `json:"shootDate"`
	SelectionLimit      int             `json:"selectionLimit"`
	RequireExactCount   bool            `json:"requireExactCount"`
	AllowExtraSelection bool            `json:"allowExtraSelection"`
	ExtraSelectionPrice int             `json:"extraSelectionPrice"`
	SelectionDeadline   *time.Time      `json:"selectionDeadline"`
	Settings            gallerySettings `json:"settings"`
	Status              string          `json:"status,omitempty"`
}

var projectStatuses = []string{"DRAFT", "WAITING", "SELECTING", "SUBMITTED", "RETOUCHING", "COMPLETED", "ARCHIVED"}

func validateProject(input *projectInput) (*time.Time, error) {
	input.Name = strings.TrimSpace(input.Name)
	input.ClientName = strings.TrimSpace(input.ClientName)
	input.Description = strings.TrimSpace(input.Description)
	for _, field := range []struct {
		value            string
		minimum, maximum int
	}{
		{input.Name, 1, 120}, {input.ClientName, 1, 120}, {input.Description, 0, 2000},
	} {
		length := textLength(field.value)
		if length < field.minimum || length > field.maximum || strings.ContainsRune(field.value, 0) {
			return nil, invalid("输入内容不符合要求")
		}
	}
	if input.SelectionLimit < 1 || input.SelectionLimit > 5000 || input.ExtraSelectionPrice < 0 || input.ExtraSelectionPrice > 10_000_000 {
		return nil, invalid("输入内容不符合要求")
	}
	if input.SelectionDeadline != nil {
		deadline := input.SelectionDeadline.UTC()
		input.SelectionDeadline = &deadline
	}
	if input.ShootDate == nil {
		return nil, nil
	}
	date, err := time.Parse("2006-01-02", *input.ShootDate)
	if err != nil || date.Format("2006-01-02") != *input.ShootDate {
		return nil, invalid("输入内容不符合要求")
	}
	return &date, nil
}

func queryJSON(ctx context.Context, query queryer, sql string, args ...any) (json.RawMessage, error) {
	var result json.RawMessage
	err := query.QueryRow(ctx, sql, args...).Scan(&result)
	return result, err
}

func writeQueryJSON(response http.ResponseWriter, request *http.Request, query queryer, sql string, args ...any) error {
	result, err := queryJSON(request.Context(), query, sql, args...)
	if err != nil {
		return err
	}
	jsonResponse(response, 200, result)
	return nil
}

func positivePage(raw string) (int, error) {
	if raw == "" {
		return 1, nil
	}
	page, err := strconv.Atoi(raw)
	if err != nil || page < 1 || page > 5000 {
		return 0, invalid("输入内容不符合要求")
	}
	return page, nil
}

const projectJSON = `to_jsonb(p)||jsonb_build_object(
  'shootDate',p."shootDate" AT TIME ZONE 'UTC',
  'selectionDeadline',p."selectionDeadline" AT TIME ZONE 'UTC',
  'createdAt',p."createdAt" AT TIME ZONE 'UTC',
  'updatedAt',p."updatedAt" AT TIME ZONE 'UTC')`

func (app *backend) listProjects(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	query := request.URL.Query()
	search, status, order := strings.TrimSpace(query.Get("q")), query.Get("status"), query.Get("sort")
	page, err := positivePage(query.Get("page"))
	if err != nil {
		return err
	}
	if textLength(search) > 120 || strings.ContainsRune(search, 0) || (status != "" && !validChoice(status, projectStatuses...)) ||
		!validChoice(order, "", "recent", "shoot", "old") {
		return invalid("输入内容不符合要求")
	}
	sort := `p."updatedAt" DESC,p.id ASC`
	switch order {
	case "shoot":
		sort = `p."shootDate" DESC NULLS LAST,p.id ASC`
	case "old":
		sort = `p."updatedAt" ASC,p.id ASC`
	}
	condition := `p."ownerId"=$1 AND ($2='' OR strpos(lower(p.name),lower($2))>0 OR strpos(lower(p."clientName"),lower($2))>0) AND ($3='' OR p.status::text=$3)`
	var total int
	if err := app.db.QueryRow(ctx, `SELECT count(*) FROM "Project" p WHERE `+condition, user.ID, search, status).Scan(&total); err != nil {
		return err
	}
	rows, err := app.db.Query(ctx, `
SELECT `+projectJSON+`||jsonb_build_object('_count',jsonb_build_object('photos',
  (SELECT count(*) FROM "Photo" x WHERE x."projectId"=p.id AND x."processingStatus"='READY')),
  'selected',(SELECT count(*) FROM "PhotoSelection" s JOIN "SelectionSession" c ON c.id=s."selectionSessionId"
    JOIN "ShareLink" l ON l.id=c."shareLinkId" WHERE c."projectId"=p.id AND s.status='SELECTED' AND l."revokedAt" IS NULL)),
COALESCE((SELECT "storageKey" FROM "PhotoVariant" WHERE "photoId"=p."coverPhotoId" AND type='THUMB'),
  (SELECT v."storageKey" FROM "Photo" x LEFT JOIN "PhotoVariant" v ON v."photoId"=x.id AND v.type='THUMB'
   WHERE x."projectId"=p.id AND x."processingStatus"='READY' ORDER BY x."createdAt",x.id LIMIT 1))
FROM "Project" p WHERE `+condition+` ORDER BY `+sort+` LIMIT 24 OFFSET $4`, user.ID, search, status, (page-1)*24)
	if err != nil {
		return err
	}
	type item struct {
		Fields map[string]any
		Key    *string
	}
	projects, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (item, error) {
		var result item
		err := row.Scan(&result.Fields, &result.Key)
		return result, err
	})
	if err != nil {
		return err
	}
	targets := make(map[string]storageTarget)
	payload := make([]map[string]any, 0, len(projects))
	for _, project := range projects {
		project.Fields["cover"] = nil
		if project.Key != nil {
			signed, err := app.signImage(ctx, targets, *project.Key, "")
			if err != nil {
				return err
			}
			project.Fields["cover"] = signed
		}
		payload = append(payload, project.Fields)
	}
	jsonResponse(response, 200, map[string]any{"projects": payload, "total": total})
	return nil
}

func (app *backend) projectDetail(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	id := request.PathValue("id")
	query := `SELECT ` + projectJSON
	args := []any{id, user.ID}
	if request.URL.Query().Get("view") == "page" {
		query += `||jsonb_build_object(
    '_count',jsonb_build_object(
    'photos',(SELECT count(*) FROM "Photo" WHERE "projectId"=p.id AND "processingStatus"='READY'),
    'submissions',(SELECT count(*) FROM "SelectionSubmission" WHERE "projectId"=p.id)),
    'maxSize',$3::integer,'uploadConcurrency',$4::integer)`
		args = append(args, numberEnv("UPLOAD_MAX_SIZE", 50<<20, 2_000_000_000), numberEnv("UPLOAD_CONCURRENCY", 3, 12))
	}
	query += ` FROM "Project" p WHERE p.id=$1 AND p."ownerId"=$2`
	result, err := queryJSON(ctx, app.db, query, args...)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiError{status: 404, message: "项目不存在"}
	}
	if err != nil {
		return err
	}
	jsonResponse(response, 200, result)
	return nil
}

func projectArgumentDefaults() projectInput {
	return projectInput{SelectionLimit: 20, Settings: defaultGallerySettings()}
}

func (app *backend) createProject(response http.ResponseWriter, request *http.Request, user adminUser) error {
	input := projectArgumentDefaults()
	if err := readJSON(response, request, &input, 64<<10); err != nil {
		return err
	}
	shoot, err := validateProject(&input)
	if err != nil {
		return err
	}
	return writeQueryJSON(response, request, app.db, `
INSERT INTO "Project" AS p (id,"ownerId",name,"clientName",description,"shootDate","selectionLimit","requireExactCount",
 "allowExtraSelection","extraSelectionPrice","selectionDeadline",settings,"updatedAt")
VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) RETURNING `+projectJSON,
		user.ID, input.Name, input.ClientName, input.Description, shoot, input.SelectionLimit, input.RequireExactCount,
		input.AllowExtraSelection, input.ExtraSelectionPrice, input.SelectionDeadline, input.Settings)
}

func (app *backend) updateProject(response http.ResponseWriter, request *http.Request, user adminUser) error {
	input := projectArgumentDefaults()
	if err := readJSON(response, request, &input, 64<<10); err != nil {
		return err
	}
	ctx := request.Context()
	id := request.PathValue("id")
	var result json.RawMessage
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, id, user.ID, true); err != nil {
			return err
		}
		if input.Status != "" {
			var err error
			result, err = changeProjectStatus(ctx, tx, user.ID, id, input.Status)
			return err
		}
		shoot, err := validateProject(&input)
		if err != nil {
			return err
		}
		if !input.AllowExtraSelection {
			var tooMany bool
			err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM "PhotoSelection" p JOIN "SelectionSession" s ON s.id=p."selectionSessionId"
JOIN "ShareLink" l ON l.id=s."shareLinkId" WHERE s."projectId"=$1 AND s.status='OPEN' AND p.status='SELECTED'
AND l."revokedAt" IS NULL GROUP BY s.id HAVING count(*)>$2)`, id, input.SelectionLimit).Scan(&tooMany)
			if err != nil {
				return err
			}
			if tooMany {
				return apiError{status: 409, message: "当前已选精修数量超过新的项目上限"}
			}
		}
		var priorWatermark bool
		if err := tx.QueryRow(ctx, `SELECT COALESCE((settings->>'watermark')::bool,false) FROM "Project" WHERE id=$1`, id).Scan(&priorWatermark); err != nil {
			return err
		}
		result, err = queryJSON(ctx, tx, `
UPDATE "Project" AS p SET name=$2,"clientName"=$3,description=$4,"shootDate"=$5,"selectionLimit"=$6,"requireExactCount"=$7,
 "allowExtraSelection"=$8,"extraSelectionPrice"=$9,"selectionDeadline"=$10,settings=$11,"updatedAt"=now()
WHERE id=$1 RETURNING `+projectJSON, id, input.Name, input.ClientName, input.Description, shoot, input.SelectionLimit,
			input.RequireExactCount, input.AllowExtraSelection, input.ExtraSelectionPrice, input.SelectionDeadline, input.Settings)
		if err != nil {
			return err
		}
		if input.Settings.Watermark && !priorWatermark {
			return app.enqueue(ctx, tx, proofingJob{Task: "watermark", ID: id})
		}
		return nil
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, result)
	return nil
}

func changeProjectStatus(ctx context.Context, tx pgx.Tx, ownerID, id, status string) (json.RawMessage, error) {
	if !validChoice(status, projectStatuses...) {
		return nil, invalid("输入内容不符合要求")
	}
	var previous string
	if err := tx.QueryRow(ctx, `SELECT status FROM "Project" WHERE id=$1`, id).Scan(&previous); err != nil {
		return nil, err
	}
	transitions := map[string][]string{"DRAFT": {"ARCHIVED"}, "WAITING": {"ARCHIVED"}, "SELECTING": {"ARCHIVED"},
		"SUBMITTED": {"RETOUCHING", "ARCHIVED"}, "RETOUCHING": {"COMPLETED", "ARCHIVED"}, "COMPLETED": {"ARCHIVED"}, "ARCHIVED": {"DRAFT"}}
	if !validChoice(status, transitions[previous]...) {
		return nil, apiError{status: 409, message: "当前项目无法切换到该状态"}
	}
	result, err := queryJSON(ctx, tx, `UPDATE "Project" AS p SET status=$2,"updatedAt"=now() WHERE id=$1 RETURNING `+projectJSON, id, status)
	if err != nil {
		return nil, err
	}
	if status == "ARCHIVED" {
		if _, err := tx.Exec(ctx, `UPDATE "ShareLink" SET "revokedAt"=now() WHERE "projectId"=$1 AND "revokedAt" IS NULL`, id); err != nil {
			return nil, err
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO "ActivityLog" (id,"actorId","projectId",action,"resourceType") VALUES (gen_random_uuid()::text,$1,$2,$3,'project')`, ownerID, id, status)
	return result, err
}

func (app *backend) deleteProject(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx, cancel := context.WithTimeout(request.Context(), 30*time.Second)
	defer cancel()
	id := request.PathValue("id")
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, id, user.ID, true); err != nil {
			return err
		}
		if err := app.cleanupPhotos(ctx, tx, id, nil, true); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM "ActivityLog" WHERE "projectId"=$1`, id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM "Project" WHERE id=$1`, id)
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, map[string]bool{"ok": true})
	return nil
}

func (app *backend) cleanupPhotos(ctx context.Context, tx pgx.Tx, projectID string, ids []string, includeExports bool) error {
	var keys []string
	var items json.RawMessage
	err := tx.QueryRow(ctx, `
WITH originals AS (SELECT id,"storageKey","uploadId" FROM "Photo" WHERE "projectId"=$1 AND ($2::text[] IS NULL OR id=ANY($2))),
keys AS (SELECT "storageKey" FROM originals UNION ALL SELECT v."storageKey" FROM "PhotoVariant" v JOIN originals o ON o.id=v."photoId"
UNION ALL SELECT COALESCE("storageKey",'projects/'||"projectId"||'/exports/'||id||'.zip') FROM "ExportJob" WHERE $3 AND "projectId"=$1)
SELECT ARRAY(SELECT "storageKey" FROM keys),
  COALESCE((SELECT jsonb_agg(jsonb_build_object('key',"storageKey",'uploadId',"uploadId"))
  FROM originals WHERE "uploadId" IS NOT NULL),'[]'::jsonb)`, projectID, ids, includeExports).Scan(&keys, &items)
	if err != nil {
		return err
	}
	var multipart []multipartCleanup
	if err := json.Unmarshal(items, &multipart); err != nil {
		return err
	}
	return app.planCleanup(ctx, tx, projectID, keys, multipart)
}

func (app *backend) groups(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	id := request.PathValue("id")
	if err := requireProject(ctx, app.db, id, user.ID, false); err != nil {
		return err
	}
	if request.Method == http.MethodGet {
		return writeQueryJSON(response, request, app.db, `SELECT COALESCE(jsonb_agg(g ORDER BY g."sortOrder",g.name),'[]'::jsonb)
FROM "AlbumGroup" g WHERE g."projectId"=$1`, id)
	}
	var input struct{ Name, ID string }
	if err := readJSON(response, request, &input, 8192); err != nil {
		return err
	}
	input.Name = strings.TrimSpace(input.Name)
	if (input.ID != "" && !uuidPattern.MatchString(input.ID)) ||
		(request.Method == http.MethodDelete && input.ID == "") ||
		(request.Method == http.MethodPost && (input.Name == "" || textLength(input.Name) > 80 || strings.ContainsRune(input.Name, 0))) {
		return invalid("输入内容不符合要求")
	}
	var result json.RawMessage
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, id, user.ID, true); err != nil {
			return err
		}
		var err error
		switch {
		case request.Method == http.MethodDelete:
			result, err = queryJSON(ctx, tx, `DELETE FROM "AlbumGroup" WHERE "projectId"=$1 AND id=$2 RETURNING '{"ok":true}'::jsonb`, id, input.ID)
		case input.ID != "":
			result, err = queryJSON(ctx, tx, `UPDATE "AlbumGroup" SET name=$3,"updatedAt"=now() WHERE "projectId"=$1 AND id=$2 RETURNING to_jsonb("AlbumGroup")`, id, input.ID, input.Name)
		default:
			result, err = queryJSON(ctx, tx, `INSERT INTO "AlbumGroup" (id,"projectId",name,"updatedAt") VALUES (gen_random_uuid()::text,$1,$2,now()) RETURNING to_jsonb("AlbumGroup")`, id, input.Name)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: 404, message: "分组不存在"}
		}
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, result)
	return nil
}
