package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
)

func (app *backend) projectResults(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	id := request.PathValue("id")
	if err := requireProject(ctx, app.db, id, user.ID, false); err != nil {
		return err
	}
	values := request.URL.Query()
	sessionID, submissionID := values.Get("session"), values.Get("submission")
	filter, search := values.Get("filter"), strings.TrimSpace(values.Get("q"))
	page, err := positivePage(values.Get("page"))
	if err != nil {
		return err
	}
	if (sessionID != "" && !uuidPattern.MatchString(sessionID)) || (submissionID != "" && !uuidPattern.MatchString(submissionID)) ||
		!validChoice(filter, "", "all", "selected", "favorite", "maybe", "rejected", "notes") || textLength(search) > 240 || strings.ContainsRune(search, 0) {
		return invalid("输入内容不符合要求")
	}
	offset := (page - 1) * 60
	if sessionID != "" && submissionID == "" {
		var key string
		err := app.db.QueryRow(ctx, `SELECT id FROM "SelectionSession" WHERE id=$1 AND "projectId"=$2`, sessionID, id).Scan(&key)
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: 404, message: "客户会话不存在"}
		}
		if err != nil {
			return err
		}
		photos, err := app.listPhotos(ctx, id, photoQuery{Session: sessionID, Search: search, Filter: filter}, true, false, true, offset)
		if err != nil {
			return err
		}
		var total int
		var filenames []string
		err = app.db.QueryRow(ctx, `
SELECT count(*) FILTER (WHERE ($3='' OR strpos(lower(p."originalFilename"),lower($3))>0)
AND CASE $4 WHEN 'favorite' THEN s."isFavorite" WHEN 'selected' THEN s.status='SELECTED' WHEN 'maybe' THEN s.status='MAYBE'
WHEN 'rejected' THEN s.status='REJECTED' WHEN 'notes' THEN s.note<>'' ELSE true END),
COALESCE(array_agg(p."originalFilename" ORDER BY p."originalFilename",p.id) FILTER (WHERE s.status='SELECTED'),ARRAY[]::text[])
FROM "Photo" p LEFT JOIN "PhotoSelection" s ON s."photoId"=p.id AND s."selectionSessionId"=$2
WHERE p."projectId"=$1 AND p."processingStatus"='READY'`, id, sessionID, search, filter).Scan(&total, &filenames)
		if err != nil {
			return err
		}
		results := make([]map[string]any, 0, len(photos.Items))
		for _, photo := range photos.Items {
			var entry map[string]any
			if err := json.Unmarshal(photo.Selection, &entry); err != nil {
				return err
			}
			entry["photoId"], entry["filename"], entry["group"], entry["thumbnail"] = photo.ID, photo.Filename, photo.Group, photo.Thumb
			entry["statusRetouch"], entry["submittedAt"] = nil, nil
			results = append(results, entry)
		}
		jsonResponse(response, 200, map[string]any{"total": total, "items": results, "filenameList": filenames})
		return nil
	}
	var submissions, sessions, jobs json.RawMessage
	err = app.db.QueryRow(ctx, `
SELECT
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'selectionSessionId',s."selectionSessionId",
    'version',s.version,'submittedAt',s."submittedAt" AT TIME ZONE 'UTC','selectionSession',jsonb_build_object('clientName',c."clientName")) ORDER BY s."submittedAt" DESC)
    FROM "SelectionSubmission" s JOIN "SelectionSession" c ON c.id=s."selectionSessionId" WHERE s."projectId"=$1),'[]'::jsonb),
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'clientName',"clientName",'status',status))
    FROM "SelectionSession" WHERE "projectId"=$1),'[]'::jsonb),
  COALESCE((SELECT jsonb_agg(j) FROM (SELECT id,type,status,error FROM "ExportJob"
    WHERE "projectId"=$1 AND "expiresAt">now() ORDER BY "createdAt" DESC LIMIT 6) j),'[]'::jsonb)`, id).Scan(&submissions, &sessions, &jobs)
	if err != nil {
		return err
	}
	payload := map[string]any{"submissions": submissions, "sessions": sessions, "jobs": jobs}
	if submissionID != "" {
		result, err := loadSubmission(ctx, app.db, id, submissionID)
		if err != nil {
			return err
		}
		filtered := make([]snapshotRow, 0)
		for _, row := range result.Snapshot.Rows {
			matches := filter == "" || filter == "all" || filter == "favorite" && row.IsFavorite || filter == "notes" && row.Note != "" || row.Status == strings.ToUpper(filter)
			if matches && strings.Contains(strings.ToLower(row.Filename), strings.ToLower(search)) {
				filtered = append(filtered, row)
			}
		}
		window := filtered[min(offset, len(filtered)):min(offset+60, len(filtered))]
		ids := make([]string, 0, len(window))
		for _, row := range window {
			ids = append(ids, row.PhotoID)
		}
		rows, err := app.db.Query(ctx, `SELECT v."photoId",v."storageKey" FROM "PhotoVariant" v JOIN "Photo" p ON p.id=v."photoId"
WHERE v.type='THUMB' AND p."projectId"=$1 AND p.id=ANY($2)`, id, ids)
		if err != nil {
			return err
		}
		keys := make(map[string]string)
		for rows.Next() {
			var photo, key string
			if err := rows.Scan(&photo, &key); err != nil {
				rows.Close()
				return err
			}
			keys[photo] = key
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		targets := make(map[string]storageTarget)
		items := make([]map[string]any, 0, len(window))
		for _, row := range window {
			entry := map[string]any{"photoId": row.PhotoID, "filename": row.Filename, "stem": row.Stem, "group": row.Group,
				"status": row.Status, "isFavorite": row.IsFavorite, "note": row.Note, "submittedAt": result.SubmittedAt,
				"statusRetouch": nil, "thumbnail": nil}
			if status, exists := result.Tasks[row.PhotoID]; exists {
				entry["statusRetouch"] = status
			}
			if key, exists := keys[row.PhotoID]; exists {
				url, err := app.signImage(ctx, targets, key, "")
				if err != nil {
					return err
				}
				entry["thumbnail"] = url
			}
			items = append(items, entry)
		}
		payload["items"], payload["total"], payload["filenameList"] = items, len(filtered), selectedNames(result.Snapshot, false)
	}
	jsonResponse(response, 200, payload)
	return nil
}
