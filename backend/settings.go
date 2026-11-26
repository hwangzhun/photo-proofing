package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/davidbyttow/govips/v2/vips"
	"github.com/jackc/pgx/v5"
)

type workspaceSettings struct {
	StudioName string           `json:"studioName"`
	Timezone   string           `json:"timezone"`
	Logo       *string          `json:"-"`
	UpdatedAt  *time.Time       `json:"updatedAt"`
	Watermark  watermarkOptions `json:"defaultWatermark"`
}

func loadWorkspace(ctx context.Context, query queryer, ownerID string) (workspaceSettings, error) {
	result := workspaceSettings{StudioName: "摄影工作室", Timezone: "Asia/Shanghai", Watermark: defaultWatermark()}
	var stored json.RawMessage
	err := query.QueryRow(ctx, `SELECT "studioName",timezone,logo,"updatedAt","defaultWatermark" FROM "WorkspaceSettings" WHERE "ownerId"=$1`, ownerID).
		Scan(&result.StudioName, &result.Timezone, &result.Logo, &result.UpdatedAt, &stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, nil
	}
	if err == nil && len(stored) > 0 {
		err = json.Unmarshal(stored, &result.Watermark)
	}
	return result, err
}

func (app *backend) settingsPage(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	if request.URL.Query().Get("section") == "storage" {
		return writeQueryJSON(response, request, app.db, `
SELECT jsonb_build_object('configs',COALESCE(jsonb_agg(jsonb_build_object(
'id',id,'provider',provider,'region',region,'bucket',bucket,'endpoint',endpoint,'active',active)
ORDER BY active DESC,provider,bucket),'[]'::jsonb))
FROM "StorageConfig" WHERE "ownerId"=$1`, user.ID)
	}
	workspace, err := loadWorkspace(ctx, app.db, user.ID)
	if err != nil {
		return err
	}
	var url *string
	if workspace.Logo != nil && request.URL.Query().Get("section") == "studio" {
		address, err := app.signImage(ctx, make(map[string]storageTarget), *workspace.Logo, "")
		if err != nil {
			return err
		}
		url = &address
	}
	jsonResponse(response, 200, map[string]any{"workspace": workspace, "logo": url, "hasLogo": workspace.Logo != nil})
	return nil
}

func (app *backend) updateWorkspace(response http.ResponseWriter, request *http.Request, user adminUser) error {
	if request.ContentLength > 6<<20 {
		return apiError{status: 413, message: "设置文件最多 5 MB"}
	}
	request.Body = http.MaxBytesReader(response, request.Body, 6<<20)
	if err := request.ParseMultipartForm(6 << 20); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return apiError{status: 413, message: "设置文件最多 5 MB"}
		}
		return invalid("请求格式无效")
	}
	defer request.MultipartForm.RemoveAll()
	scope := request.FormValue("scope")
	if !validChoice(scope, "", "studio", "watermark") {
		return invalid("设置分类无效")
	}
	studio, timezone := strings.TrimSpace(request.FormValue("studioName")), request.FormValue("timezone")
	if scope != "watermark" {
		_, err := time.LoadLocation(timezone)
		if studio == "" || textLength(studio) > 100 || strings.ContainsRune(studio, 0) || timezone == "" || textLength(timezone) > 100 || err != nil {
			return invalid("输入内容不符合要求")
		}
	}
	var watermark watermarkOptions
	if scope != "studio" {
		watermark.Mode = request.FormValue("mode")
		watermark.Text = request.FormValue("text")
		watermark.Position = request.FormValue("position")
		watermark.Opacity, _ = strconv.Atoi(request.FormValue("opacity"))
		watermark.Size, _ = strconv.Atoi(request.FormValue("size"))
		var err error
		watermark.Rotation, err = strconv.Atoi(request.FormValue("rotation"))
		if err != nil || !watermark.valid() {
			return invalid("输入内容不符合要求")
		}
	}
	ctx, cancel := context.WithTimeout(request.Context(), 30*time.Second)
	defer cancel()
	var newLogo *string
	var destination storageTarget
	var physicalKey string
	if scope != "watermark" {
		logo, info, err := request.FormFile("logo")
		if err != nil && !errors.Is(err, http.ErrMissingFile) {
			return invalid("请求格式无效")
		}
		if err == nil {
			defer logo.Close()
		}
		if err == nil && info.Size > 0 {
			if info.Size > 5<<20 {
				return apiError{status: 413, message: "Logo 不能超过 5 MB"}
			}
			source, err := io.ReadAll(io.LimitReader(logo, (5<<20)+1))
			if err != nil {
				return err
			}
			data, err := resizeLogo(source)
			if err != nil {
				return apiError{status: 422, message: "请选择有效的静态 PNG 文件"}
			}
			physicalKey = "workspaces/" + user.ID + "/" + hex.EncodeToString(randBytes(16)) + ".png"
			var storageID string
			if err := app.db.QueryRow(ctx, `SELECT COALESCE((SELECT id FROM "StorageConfig" WHERE "ownerId"=$1 AND active LIMIT 1),'')`, user.ID).Scan(&storageID); err != nil {
				return err
			}
			destination, err = app.resolveStorage(ctx, storageID)
			if err != nil {
				return err
			}
			_, err = destination.Client.PutObject(ctx, &s3.PutObjectInput{
				Bucket: &destination.Bucket, Key: &physicalKey, Body: bytes.NewReader(data), ContentType: aws.String("image/png"),
			})
			if err != nil {
				return err
			}
			key := physicalKey
			if storageID != "" {
				key = "storage/" + storageID + "/" + physicalKey
			}
			newLogo = &key
		}
	}
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM "User" WHERE id=$1 FOR UPDATE`, user.ID); err != nil {
			return err
		}
		previous, err := loadWorkspace(ctx, tx, user.ID)
		if err != nil {
			return err
		}
		next := previous
		if scope != "watermark" {
			next.StudioName, next.Timezone = studio, timezone
			if newLogo != nil {
				next.Logo = newLogo
			} else if request.FormValue("clearLogo") == "on" {
				next.Logo = nil
			}
		}
		if scope != "studio" {
			next.Watermark = watermark
		}
		if next.Watermark.Mode == "logo" && next.Logo == nil {
			return apiError{status: 422, message: "请先上传 PNG Logo 或切换为文字水印"}
		}
		if _, err := tx.Exec(ctx, `
INSERT INTO "WorkspaceSettings" (id,"ownerId","studioName",timezone,logo,"defaultWatermark","updatedAt")
VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,now())
ON CONFLICT ("ownerId") DO UPDATE SET "studioName"=EXCLUDED."studioName",timezone=EXCLUDED.timezone,logo=EXCLUDED.logo,
"defaultWatermark"=EXCLUDED."defaultWatermark","updatedAt"=now()`, user.ID, next.StudioName, next.Timezone, next.Logo, next.Watermark); err != nil {
			return err
		}
		if previous.Logo != nil && previous.Logo != next.Logo {
			if err := app.planCleanup(ctx, tx, user.ID, []string{*previous.Logo}, nil); err != nil {
				return err
			}
		}
		if previous.Logo != next.Logo || previous.StudioName != next.StudioName || previous.Watermark != next.Watermark {
			rows, err := tx.Query(ctx, `SELECT id FROM "Project" WHERE "ownerId"=$1 AND settings->>'watermark'='true' ORDER BY id FOR UPDATE`, user.ID)
			if err != nil {
				return err
			}
			projects, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				return err
			}
			for _, id := range projects {
				if err := app.enqueue(ctx, tx, proofingJob{Task: "watermark", ID: id}); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		if newLogo != nil {
			recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			var saved bool
			check := app.db.QueryRow(recovery, `SELECT EXISTS (SELECT 1 FROM "WorkspaceSettings" WHERE "ownerId"=$1 AND logo=$2)`, user.ID, *newLogo).Scan(&saved)
			if check == nil && !saved {
				_, cleanup := destination.Client.DeleteObject(recovery, &s3.DeleteObjectInput{Bucket: &destination.Bucket, Key: &physicalKey})
				err = errors.Join(err, cleanup)
			}
		}
		return err
	}
	jsonResponse(response, 200, map[string]bool{"ok": true})
	return nil
}

func resizeLogo(data []byte) ([]byte, error) {
	if vips.DetermineImageType(data) != vips.ImageTypePNG {
		return nil, errors.New("invalid PNG logo")
	}
	logo, err := vips.NewImageFromBuffer(data)
	if err != nil {
		return nil, err
	}
	defer logo.Close()
	if logo.Pages() > 1 || int64(logo.Width())*int64(logo.Height()) > 12_000_000 {
		return nil, errors.New("invalid PNG logo dimensions")
	}
	if err := resizeInside(logo, 1024, 1024, false); err != nil {
		return nil, err
	}
	data, _, err = logo.ExportPng(&vips.PngExportParams{StripMetadata: true})
	return data, err
}

func (app *backend) watermarkPreview(response http.ResponseWriter, request *http.Request, user adminUser) error {
	if request.ContentLength > 8192 {
		return apiError{status: 413, message: "预览设置大小无效"}
	}
	options := defaultWatermark()
	if err := readJSON(response, request, &options, 8192); err != nil {
		return err
	}
	if !options.valid() {
		return invalid("输入内容不符合要求")
	}
	ctx := request.Context()
	workspace, err := loadWorkspace(ctx, app.db, user.ID)
	if err != nil {
		return err
	}
	if options.Mode == "logo" && workspace.Logo == nil {
		return apiError{status: 422, message: "请先在工作室设置上传 PNG Logo"}
	}
	stamp, err := app.watermarkSource(ctx, options, workspace.StudioName, workspace.Logo)
	if err != nil {
		return err
	}
	defer stamp.Close()
	const width, height = 840, 520
	pixels := make([]byte, width*height)
	for index := range pixels {
		horizontal, vertical := float64(index%width)/(width-1), float64(index/width)/(height-1)
		pixels[index] = byte(math.Round(34 + 184*(0.68*horizontal+0.32*vertical)))
	}
	background, err := vips.NewImageFromMemory(pixels, width, height, 1, vips.BandFormatUchar, vips.InterpretationBW)
	if err != nil {
		return err
	}
	defer background.Close()
	if err := background.ToColorSpace(vips.InterpretationSRGB); err != nil {
		return err
	}
	if err := composeWatermark(background, stamp, options); err != nil {
		return err
	}
	payload, _, err := background.ExportWebp(&vips.WebpExportParams{Quality: 82, StripMetadata: true})
	if err != nil {
		return err
	}
	response.Header().Set("Content-Type", "image/webp")
	_, _ = response.Write(payload)
	return nil
}
