package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5/pgconn"
)

type apiError struct {
	status  int
	message string
	code    string
}

func (err apiError) Error() string { return err.message }

func invalid(message string) apiError {
	return apiError{status: http.StatusBadRequest, message: message}
}

type operation func(http.ResponseWriter, *http.Request) error

func route(handler operation) http.HandlerFunc {
	return func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("Cache-Control", "private, no-store")
		response.Header().Set("Referrer-Policy", "no-referrer")
		response.Header().Set("X-Content-Type-Options", "nosniff")
		response.Header().Set("X-Robots-Tag", "noindex, nofollow")
		err := handler(response, request)
		if err == nil {
			return
		}
		var expected apiError
		var database *pgconn.PgError
		switch {
		case errors.As(err, &expected):
		case errors.As(err, &database) && (database.Code == "23505" || database.Code == "40001" || database.Code == "40P01"):
			expected = apiError{http.StatusConflict, "数据已发生变化，请刷新后重试", "CONFLICT"}
		default:
			log.Printf("API operation %s failed (%T)", request.Pattern, err)
			expected = apiError{status: http.StatusInternalServerError, message: "服务暂时不可用，请重试"}
		}
		message := map[string]string{"error": expected.message}
		if expected.code != "" {
			message["code"] = expected.code
		}
		jsonResponse(response, expected.status, message)
	}
}

func jsonResponse(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	response.WriteHeader(status)
	if err := json.NewEncoder(response).Encode(value); err != nil {
		log.Printf("API response interrupted (%T)", err)
	}
}

func readJSON(response http.ResponseWriter, request *http.Request, input any, limit int64) error {
	request.Body = http.MaxBytesReader(response, request.Body, limit)
	decoder := json.NewDecoder(request.Body)
	if err := decoder.Decode(input); err != nil {
		var oversized *http.MaxBytesError
		if errors.As(err, &oversized) {
			return apiError{http.StatusRequestEntityTooLarge, "请求内容过大", "REQUEST_TOO_LARGE"}
		}
		return invalid("请求格式无效")
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		return invalid("请求格式无效")
	}
	return nil
}

func (app *backend) sameOrigin(handler operation) operation {
	return func(response http.ResponseWriter, request *http.Request) error {
		if request.Header.Get("Origin") != app.origin {
			return apiError{status: http.StatusForbidden, message: "请求来源无效"}
		}
		return handler(response, request)
	}
}

func (app *backend) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", route(app.health))
	mux.HandleFunc("GET /api/dashboard", route(app.requireAdmin(app.dashboardPage)))
	mux.HandleFunc("GET /api/storage", route(app.requireAdmin(app.storagePage)))
	mux.HandleFunc("GET /api/auth/get-session", route(app.getSession))
	mux.HandleFunc("GET /api/auth/setup-status", route(app.setupStatus))
	mux.HandleFunc("POST /api/auth/setup", route(app.sameOrigin(app.setup)))
	mux.HandleFunc("POST /api/auth/sign-in/email", route(app.sameOrigin(app.signIn)))
	mux.HandleFunc("POST /api/auth/sign-out", route(app.sameOrigin(app.signOut)))
	mux.HandleFunc("GET /api/gallery/{token}", route(app.gallerySummary))
	mux.HandleFunc("GET /api/gallery/{token}/selections", route(app.gallerySummary))
	mux.HandleFunc("GET /api/gallery/{token}/photos", route(app.galleryPhotos))
	mux.HandleFunc("GET /api/gallery/{token}/page", route(app.galleryPage))
	mux.HandleFunc("POST /api/gallery/{token}/session", route(app.sameOrigin(app.gallerySession)))
	mux.HandleFunc("POST /api/gallery/{token}/selections", route(app.sameOrigin(app.gallerySave)))
	mux.HandleFunc("POST /api/gallery/{token}/selections/batch", route(app.sameOrigin(app.gallerySave)))
	mux.HandleFunc("POST /api/gallery/{token}/submit", route(app.sameOrigin(app.gallerySubmit)))
	mux.HandleFunc("GET /api/projects/{id}/share", route(app.requireAdmin(app.listShares)))
	mux.HandleFunc("POST /api/projects/{id}/share", route(app.sameOrigin(app.requireAdmin(app.manageShare))))
	mux.HandleFunc("POST /api/uploads", route(app.sameOrigin(app.requireAdmin(app.photoUpload))))
	mux.HandleFunc("GET /api/exports", route(app.requireAdmin(app.downloadExport)))
	mux.HandleFunc("POST /api/exports", route(app.sameOrigin(app.requireAdmin(app.requestArchive))))
	mux.HandleFunc("GET /api/jobs/{id}", route(app.requireAdmin(app.exportJob)))
	mux.HandleFunc("GET /api/projects", route(app.requireAdmin(app.listProjects)))
	mux.HandleFunc("POST /api/projects", route(app.sameOrigin(app.requireAdmin(app.createProject))))
	mux.HandleFunc("GET /api/projects/{id}", route(app.requireAdmin(app.projectDetail)))
	mux.HandleFunc("PATCH /api/projects/{id}", route(app.sameOrigin(app.requireAdmin(app.updateProject))))
	mux.HandleFunc("DELETE /api/projects/{id}", route(app.sameOrigin(app.requireAdmin(app.deleteProject))))
	mux.HandleFunc("GET /api/projects/{id}/groups", route(app.requireAdmin(app.groups)))
	mux.HandleFunc("POST /api/projects/{id}/groups", route(app.sameOrigin(app.requireAdmin(app.groups))))
	mux.HandleFunc("DELETE /api/projects/{id}/groups", route(app.sameOrigin(app.requireAdmin(app.groups))))
	mux.HandleFunc("GET /api/projects/{id}/photos", route(app.requireAdmin(app.adminPhotos)))
	mux.HandleFunc("PATCH /api/projects/{id}/photos", route(app.sameOrigin(app.requireAdmin(app.managePhotos))))
	mux.HandleFunc("GET /api/projects/{id}/results", route(app.requireAdmin(app.projectResults)))
	mux.HandleFunc("GET /api/retouch", route(app.requireAdmin(app.listRetouch)))
	mux.HandleFunc("PATCH /api/retouch", route(app.sameOrigin(app.requireAdmin(app.updateRetouch))))
	mux.HandleFunc("GET /api/projects/{id}/retouch", route(app.requireAdmin(app.listRetouch)))
	mux.HandleFunc("POST /api/projects/{id}/retouch", route(app.sameOrigin(app.requireAdmin(app.backfillRetouch))))
	mux.HandleFunc("PATCH /api/projects/{id}/retouch", route(app.sameOrigin(app.requireAdmin(app.updateRetouch))))
	mux.HandleFunc("GET /api/settings", route(app.requireAdmin(app.settingsPage)))
	mux.HandleFunc("POST /api/settings", route(app.sameOrigin(app.requireAdmin(app.updateWorkspace))))
	mux.HandleFunc("POST /api/settings/watermark-preview", route(app.sameOrigin(app.requireAdmin(app.watermarkPreview))))
	mux.HandleFunc("POST /api/settings/storage", route(app.sameOrigin(app.requireAdmin(app.configureStorage))))
	return mux
}

func (app *backend) health(response http.ResponseWriter, request *http.Request) error {
	if err := app.db.Ping(request.Context()); err != nil {
		jsonResponse(response, http.StatusServiceUnavailable, map[string]bool{"ok": false})
		return nil
	}
	jsonResponse(response, http.StatusOK, map[string]bool{"ok": true})
	return nil
}
