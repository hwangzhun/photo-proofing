package main

import (
	"context"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (app *backend) initialized(ctx context.Context) (bool, error) {
	var initialized bool
	err := app.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM "User")`).Scan(&initialized)
	return initialized, err
}

func (app *backend) setupStatus(response http.ResponseWriter, request *http.Request) error {
	initialized, err := app.initialized(request.Context())
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, map[string]bool{"initialized": initialized})
	return nil
}

func (app *backend) authLimit(ctx context.Context, response http.ResponseWriter, key string, seconds, maximum int) error {
	var attempts int
	if err := app.recordAttempt(ctx, sessionDigest(key), seconds, &attempts); err != nil {
		return err
	}
	if attempts > maximum {
		response.Header().Set("Retry-After", strconv.Itoa(seconds))
		return apiError{http.StatusTooManyRequests, "尝试次数过多，请稍后重试", "TOO_MANY_REQUESTS"}
	}
	return nil
}

func (app *backend) acquirePasswordSlot(ctx context.Context) error {
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	select {
	case app.passwordSlots <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return apiError{http.StatusServiceUnavailable, "服务繁忙，请稍后重试", "AUTH_BUSY"}
	}
}

func (app *backend) setup(response http.ResponseWriter, request *http.Request) error {
	ctx := request.Context()
	if err := app.authLimit(ctx, response, "admin-setup-ip:"+app.sourceIP(request), 900, 5); err != nil {
		return err
	}
	if err := app.authLimit(ctx, response, "admin-setup-global", 900, 30); err != nil {
		return err
	}
	initialized, err := app.initialized(ctx)
	if err != nil {
		return err
	}
	if initialized {
		return apiError{http.StatusConflict, "工作室管理员已初始化，请登录", "ALREADY_INITIALIZED"}
	}
	mediaType, _, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return apiError{http.StatusUnsupportedMediaType, "请使用 JSON 请求", "INVALID_CONTENT_TYPE"}
	}
	var input struct{ Name, Email, Password string }
	if err := readJSON(response, request, &input, 4096); err != nil {
		return err
	}
	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	input.Name = strings.TrimSpace(input.Name)
	if err := validateAdmin(input.Email, input.Name, input.Password); err != nil {
		return err
	}
	if err := app.acquirePasswordSlot(ctx); err != nil {
		return err
	}
	hash, err := hashPassword(input.Password)
	<-app.passwordSlots
	if err != nil {
		return err
	}
	if err := insertAdmin(ctx, app.db, input.Email, input.Name, hash); err != nil {
		return err
	}
	jsonResponse(response, http.StatusCreated, map[string]bool{"success": true})
	return nil
}
