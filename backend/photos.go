package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type photoQuery struct {
	Cursor, Search, Sort, Group, Filter, Session string
	HideRejected                                 bool
}

func photoParameters(values url.Values) (photoQuery, error) {
	query := photoQuery{
		Cursor: values.Get("cursor"), Search: strings.TrimSpace(values.Get("q")), Sort: values.Get("sort"),
		Group: values.Get("group"), Filter: values.Get("filter"), Session: values.Get("session"),
		HideRejected: values.Get("hideRejected") == "1",
	}
	if !validChoice(query.Sort, "", "name", "capture", "upload") ||
		!validChoice(query.Filter, "", "all", "recommended", "favorite", "selected", "maybe", "rejected", "notes") ||
		!validChoice(values.Get("hideRejected"), "", "0", "1") || textLength(query.Search) > 240 || strings.ContainsRune(query.Search, 0) {
		return query, invalid("输入内容不符合要求")
	}
	for _, id := range []string{query.Cursor, query.Group, query.Session} {
		if id != "" && !uuidPattern.MatchString(id) {
			return query, invalid("输入内容不符合要求")
		}
	}
	return query, nil
}

func validChoice(value string, choices ...string) bool {
	for _, choice := range choices {
		if value == choice {
			return true
		}
	}
	return false
}

type photoResult struct {
	ID          string          `json:"id"`
	Filename    *string         `json:"filename"`
	GroupID     *string         `json:"groupId"`
	Group       *string         `json:"group"`
	Width       int             `json:"width"`
	Height      int             `json:"height"`
	Thumb       *string         `json:"thumb"`
	Recommended bool            `json:"recommended"`
	Status      string          `json:"status"`
	Error       *string         `json:"error"`
	CapturedAt  *time.Time      `json:"capturedAt"`
	Selection   json.RawMessage `json:"selection"`
}

type photoPage struct {
	Items      []photoResult `json:"items"`
	NextCursor *string       `json:"nextCursor"`
}

func (app *backend) listPhotos(ctx context.Context, projectID string, query photoQuery, customer, watermark, showFilename bool, offset int) (photoPage, error) {
	page := photoPage{Items: make([]photoResult, 0, 60)}
	if query.Cursor != "" {
		var exists bool
		err := app.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM "Photo" WHERE id=$1 AND "projectId"=$2)`, query.Cursor, projectID).Scan(&exists)
		if err != nil {
			return page, err
		}
		if !exists {
			return page, apiError{status: http.StatusConflict, message: "照片列表已更改，请重新加载"}
		}
		offset = 0
	}
	order := `p."originalFilename" ASC, p.id ASC`
	pastCursor := `(p."originalFilename",p.id)>(c."originalFilename",c.id)`
	switch query.Sort {
	case "capture":
		order = `p."capturedAt" ASC NULLS LAST, p.id ASC`
		pastCursor = `(COALESCE(p."capturedAt",'infinity'::timestamp),p.id)>(COALESCE(c."capturedAt",'infinity'::timestamp),c.id)`
	case "upload":
		order = `p."createdAt" DESC, p.id ASC`
		pastCursor = `(p."createdAt"<c."createdAt" OR (p."createdAt"=c."createdAt" AND p.id>c.id))`
	}
	variant := "THUMB"
	if watermark {
		variant = "WATERMARK_THUMB"
	}
	rows, err := app.db.Query(ctx, `
SELECT p.id,p."originalFilename",p."groupId",g.name,COALESCE(v.width,p.width,4),COALESCE(v.height,p.height,3),
       v."storageKey",p."isRecommended",p."processingStatus",p."processingError",p."capturedAt",
       jsonb_build_object('status',COALESCE(s.status,'UNDECIDED'),'isFavorite',COALESCE(s."isFavorite",false),'note',COALESCE(s.note,''))
FROM "Photo" p
LEFT JOIN "Photo" c ON c.id=NULLIF($2,'') AND c."projectId"=$1
LEFT JOIN "AlbumGroup" g ON g.id=p."groupId"
LEFT JOIN "PhotoVariant" v ON v."photoId"=p.id AND v.type=$3
LEFT JOIN "PhotoSelection" s ON s."photoId"=p.id AND s."selectionSessionId"=NULLIF($4,'')
WHERE p."projectId"=$1 AND (NULLIF($2,'') IS NULL OR `+pastCursor+`)
AND ($5='' OR p."groupId"=$5)
AND (NOT $6 OR p."processingStatus"='READY')
AND (NOT $7 OR v."storageKey" IS NOT NULL)
AND ($8='' OR strpos(lower(p."originalFilename"),lower($8))>0)
AND CASE $9 WHEN 'recommended' THEN p."isRecommended" WHEN 'favorite' THEN s."isFavorite"
  WHEN 'selected' THEN s.status='SELECTED' WHEN 'maybe' THEN s.status='MAYBE'
  WHEN 'rejected' THEN s.status='REJECTED' WHEN 'notes' THEN s.note<>'' ELSE true END
AND (NOT $10 OR $9='rejected' OR s.status IS DISTINCT FROM 'REJECTED')
ORDER BY `+order+` LIMIT 61 OFFSET $11`, projectID, query.Cursor, variant, query.Session, query.Group,
		customer, watermark, query.Search, query.Filter, query.HideRejected, offset)
	if err != nil {
		return page, err
	}
	type foundPhoto struct {
		Item photoResult
		Key  *string
	}
	photos, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (foundPhoto, error) {
		var photo foundPhoto
		item := &photo.Item
		err := row.Scan(&item.ID, &item.Filename, &item.GroupID, &item.Group, &item.Width, &item.Height, &photo.Key,
			&item.Recommended, &item.Status, &item.Error, &item.CapturedAt, &item.Selection)
		return photo, err
	})
	if err != nil {
		return page, err
	}
	if len(photos) > 60 {
		page.NextCursor = &photos[59].Item.ID
		photos = photos[:60]
	}
	targets := make(map[string]storageTarget)
	for _, photo := range photos {
		item := photo.Item
		if !showFilename {
			item.Filename = nil
		}
		if customer {
			item.Error = nil
		}
		if photo.Key != nil {
			thumb, err := app.signImage(ctx, targets, *photo.Key, "")
			if err != nil {
				return page, err
			}
			item.Thumb = &thumb
		}
		page.Items = append(page.Items, item)
	}
	return page, nil
}

func (app *backend) servePhoto(response http.ResponseWriter, request *http.Request, projectID, photoID, variant, filename string, downloadOriginal bool) error {
	ctx := request.Context()
	var originalKey, originalName, stem string
	var selectedKey *string
	err := app.db.QueryRow(ctx, `
SELECT p."storageKey",p."originalFilename",p."filenameStem",v."storageKey" FROM "Photo" p
LEFT JOIN "PhotoVariant" v ON v."photoId"=p.id AND v.type::text=$3
WHERE p.id=$1 AND p."projectId"=$2 AND p."processingStatus"='READY'`, photoID, projectID, variant).
		Scan(&originalKey, &originalName, &stem, &selectedKey)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiError{status: http.StatusNotFound, message: "照片不存在"}
	}
	if err != nil {
		return err
	}
	switch {
	case variant == "ORIGINAL" && downloadOriginal:
		selectedKey = &originalKey
		filename = originalName
	case selectedKey == nil:
		return apiError{status: http.StatusNotFound, message: "图片版本暂不可用"}
	}
	if filename == "*" {
		filename = stem + ".webp"
	}
	address, err := app.signImage(ctx, make(map[string]storageTarget), *selectedKey, filename)
	if err != nil {
		return err
	}
	response.Header().Set("Location", address)
	response.WriteHeader(http.StatusTemporaryRedirect)
	return nil
}

func (app *backend) galleryPhotos(response http.ResponseWriter, request *http.Request) error {
	ctx := request.Context()
	link, err := findGallery(ctx, app.db, request.PathValue("token"))
	if err != nil {
		return err
	}
	if err := app.requireGallery(request, link); err != nil {
		return err
	}
	values := request.URL.Query()
	if values.Has("photo") {
		id, variant, download := values.Get("photo"), values.Get("v"), values.Get("download")
		if !uuidPattern.MatchString(id) || !validChoice(variant, "", "THUMB", "PREVIEW", "HD") || !validChoice(download, "", "1") {
			return invalid("输入内容不符合要求")
		}
		if download == "1" && !link.Settings.Download {
			return apiError{status: http.StatusForbidden, message: "此相册未开放下载"}
		}
		if variant == "" {
			variant = "PREVIEW"
		}
		if link.Settings.Watermark {
			variant = "WATERMARK_" + variant
		}
		filename := ""
		if download == "1" {
			filename = "照片.webp"
		}
		if download == "1" && link.Settings.Filename {
			filename = "*"
		}
		return app.servePhoto(response, request, link.ProjectID, id, variant, filename, false)
	}
	query, err := photoParameters(values)
	if err != nil {
		return err
	}
	query.Session = link.SessionID
	if !link.Settings.Filename {
		query.Search = ""
		if query.Sort == "name" || query.Sort == "" {
			query.Sort = "upload"
		}
	}
	result, err := app.listPhotos(ctx, link.ProjectID, query, true, link.Settings.Watermark, link.Settings.Filename, 0)
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, result)
	return nil
}

func (app *backend) adminPhotos(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	projectID := request.PathValue("id")
	if err := requireProject(ctx, app.db, projectID, user.ID, false); err != nil {
		return err
	}
	values := request.URL.Query()
	if values.Has("photo") {
		id, variant := values.Get("photo"), values.Get("v")
		if !uuidPattern.MatchString(id) || !validChoice(variant, "", "THUMB", "PREVIEW", "HD", "ORIGINAL") {
			return invalid("输入内容不符合要求")
		}
		if variant == "" {
			variant = "HD"
		}
		return app.servePhoto(response, request, projectID, id, variant, "", true)
	}
	query, err := photoParameters(values)
	if err != nil {
		return err
	}
	if query.Session != "" {
		var id string
		err := app.db.QueryRow(ctx, `SELECT id FROM "SelectionSession" WHERE id=$1 AND "projectId"=$2`, query.Session, projectID).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: 404, message: "客户会话不存在"}
		}
		if err != nil {
			return err
		}
	}
	page, err := app.listPhotos(ctx, projectID, query, false, false, true, 0)
	if err != nil {
		return err
	}
	jsonResponse(response, 200, page)
	return nil
}

func (app *backend) managePhotos(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct {
		Action, PhotoID   string
		IDs               []string
		GroupID           *string
		ConfirmSelections bool
		Recommend         *bool
	}
	if err := readJSON(response, request, &input, 64<<10); err != nil {
		return err
	}
	if input.Action == "cover" {
		input.IDs = []string{input.PhotoID}
	}
	if !validChoice(input.Action, "cover", "delete", "group", "recommend") || len(input.IDs) < 1 || len(input.IDs) > 500 ||
		(input.Action == "recommend" && input.Recommend == nil) || (input.GroupID != nil && !uuidPattern.MatchString(*input.GroupID)) {
		return invalid("输入内容不符合要求")
	}
	for _, id := range input.IDs {
		if !uuidPattern.MatchString(id) {
			return invalid("输入内容不符合要求")
		}
	}
	slices.Sort(input.IDs)
	ids := slices.Compact(input.IDs)
	projectID := request.PathValue("id")
	ctx, cancel := context.WithTimeout(request.Context(), 20*time.Second)
	defer cancel()
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, projectID, user.ID, true); err != nil {
			return err
		}
		var count, ready, pending, linked int
		if err := tx.QueryRow(ctx, `SELECT count(*),count(*) FILTER (WHERE p."processingStatus"='READY'),
count(*) FILTER (WHERE p."processingStatus" IN ('UPLOADING','QUEUED')),
count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "PhotoSelection" s WHERE s."photoId"=p.id))
FROM "Photo" p WHERE p."projectId"=$1 AND p.id=ANY($2)`, projectID, ids).Scan(&count, &ready, &pending, &linked); err != nil {
			return err
		}
		if count != len(ids) {
			return apiError{status: 404, message: "所选照片不存在"}
		}
		switch input.Action {
		case "delete":
			if pending > 0 {
				return apiError{status: 409, message: "请等待上传及处理完成后删除"}
			}
			if linked > 0 && !input.ConfirmSelections {
				return apiError{409, fmt.Sprintf("有 %d 张照片含客户标记。删除会移除现有标记和修图任务，历史提交保留文件名及备注。", linked), "CONFIRM_SELECTIONS"}
			}
			if err := app.cleanupPhotos(ctx, tx, projectID, ids, false); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM "Photo" WHERE "projectId"=$1 AND id=ANY($2)`, projectID, ids); err != nil {
				return err
			}
			if linked > 0 {
				if _, err := tx.Exec(ctx, `UPDATE "SelectionSession" SET revision=revision+1,"updatedAt"=now() WHERE "projectId"=$1 AND status='OPEN'`, projectID); err != nil {
					return err
				}
			}
		case "cover":
			if ready != 1 {
				return apiError{status: 409, message: "请先等待照片处理完成"}
			}
			if _, err := tx.Exec(ctx, `UPDATE "Project" SET "coverPhotoId"=$2,"updatedAt"=now() WHERE id=$1`, projectID, input.PhotoID); err != nil {
				return err
			}
		case "group":
			if input.GroupID != nil {
				var group string
				err := tx.QueryRow(ctx, `SELECT id FROM "AlbumGroup" WHERE "projectId"=$1 AND id=$2`, projectID, input.GroupID).Scan(&group)
				if errors.Is(err, pgx.ErrNoRows) {
					return apiError{status: 404, message: "分组不存在"}
				}
				if err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE "Photo" SET "groupId"=$3,"updatedAt"=now() WHERE "projectId"=$1 AND id=ANY($2)`, projectID, ids, input.GroupID); err != nil {
				return err
			}
		case "recommend":
			if _, err := tx.Exec(ctx, `UPDATE "Photo" SET "isRecommended"=$3,"updatedAt"=now() WHERE "projectId"=$1 AND id=ANY($2)`, projectID, ids, input.Recommend); err != nil {
				return err
			}
		}
		var item *string
		if len(ids) == 1 {
			item = &ids[0]
		}
		_, err := tx.Exec(ctx, `INSERT INTO "ActivityLog" (id,"actorId","projectId",action,"resourceType","resourceId")
VALUES (gen_random_uuid()::text,$1,$2,$3,'photo',$4)`, user.ID, projectID, input.Action, item)
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, map[string]bool{"ok": true})
	return nil
}
