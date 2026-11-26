package main

import (
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

func (app *backend) galleryPage(response http.ResponseWriter, request *http.Request) error {
	ctx := request.Context()
	link, err := findGallery(ctx, app.db, request.PathValue("token"))
	if err != nil {
		return err
	}
	var studio, description string
	var coverID, logo *string
	var shootDate *time.Time
	err = app.db.QueryRow(ctx, `
SELECT p.description,p."shootDate",p."coverPhotoId",COALESCE(w."studioName",'摄影工作室'),w.logo
FROM "Project" p LEFT JOIN "WorkspaceSettings" w ON w."ownerId"=p."ownerId" WHERE p.id=$1`, link.ProjectID).
		Scan(&description, &shootDate, &coverID, &studio, &logo)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiError{status: http.StatusNotFound, message: "此选片链接已失效"}
	}
	if err != nil {
		return err
	}
	targets := make(map[string]storageTarget)
	var logoURL, cover *string
	if logo != nil {
		address, err := app.signImage(ctx, targets, *logo, "")
		if err != nil {
			return err
		}
		logoURL = &address
	}
	var initial map[string]any
	if app.requireGallery(request, link) == nil {
		initial, err = selectionSummary(ctx, app.db, link)
		if err != nil {
			return err
		}
	} else if link.PasswordHash == nil {
		var key *string
		variant := "PREVIEW"
		if link.Settings.Watermark {
			variant = "WATERMARK_PREVIEW"
		}
		err = app.db.QueryRow(ctx, `
SELECT v."storageKey" FROM "Photo" p LEFT JOIN "PhotoVariant" v ON v."photoId"=p.id AND v.type=$3
WHERE p."projectId"=$1 AND p."processingStatus"='READY' AND ($2::text IS NULL OR p.id=$2)
ORDER BY p."createdAt",p.id LIMIT 1`, link.ProjectID, coverID, variant).Scan(&key)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if key != nil {
			address, err := app.signImage(ctx, targets, *key, "")
			if err != nil {
				return err
			}
			cover = &address
		}
	}
	jsonResponse(response, http.StatusOK, map[string]any{
		"project": map[string]any{
			"name": link.ProjectName, "client": link.ClientName, "studio": studio, "logoUrl": logoURL,
			"description": description, "shootDate": shootDate, "limit": link.Limit,
			"extraAllowed": link.ExtraAllowed, "price": link.Price, "exact": link.Exact, "settings": link.Settings,
		},
		"initial": initial, "passwordRequired": link.PasswordHash != nil, "cover": cover,
	})
	return nil
}
