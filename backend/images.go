package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"html"
	"io"
	"math"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/davidbyttow/govips/v2/vips"
	"github.com/jackc/pgx/v5"
)

type watermarkOptions struct {
	Mode     string `json:"mode"`
	Text     string `json:"text"`
	Position string `json:"position"`
	Opacity  int    `json:"opacity"`
	Size     int    `json:"size"`
	Rotation int    `json:"rotation"`
}

func defaultWatermark() watermarkOptions {
	return watermarkOptions{Mode: "text", Position: "bottom-right", Opacity: 40, Size: 28}
}

func (options *watermarkOptions) valid() bool {
	options.Text = strings.TrimSpace(options.Text)
	return validChoice(options.Mode, "text", "logo") &&
		validChoice(options.Position, "center", "top-left", "top-right", "bottom-left", "bottom-right", "corners", "tile") &&
		textLength(options.Text) <= 64 && !strings.ContainsRune(options.Text, 0) &&
		options.Opacity >= 5 && options.Opacity <= 95 && options.Size >= 10 && options.Size <= 75 && options.Rotation >= -60 && options.Rotation <= 60
}

func (app *backend) watermarkSource(ctx context.Context, options watermarkOptions, studio string, logo *string) (*vips.ImageRef, error) {
	if options.Mode == "logo" {
		if logo == nil {
			return nil, errors.New("missing PNG logo")
		}
		storageID, key := splitObjectKey(*logo)
		target, err := app.resolveStorage(ctx, storageID)
		if err != nil {
			return nil, err
		}
		object, err := target.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key})
		if err != nil {
			return nil, err
		}
		defer object.Body.Close()
		const limit = 6 << 20
		data, err := io.ReadAll(io.LimitReader(object.Body, limit+1))
		if err != nil {
			return nil, err
		}
		if len(data) > limit || vips.DetermineImageType(data) != vips.ImageTypePNG {
			return nil, errors.New("invalid PNG logo")
		}
		image, err := vips.NewImageFromBuffer(data)
		if err != nil {
			return nil, err
		}
		if int64(image.Width())*int64(image.Height()) > 20_000_000 || image.Pages() > 1 {
			image.Close()
			return nil, errors.New("invalid PNG logo dimensions")
		}
		return image, nil
	}
	label := options.Text
	if label == "" {
		label = studio
	}
	if label == "" {
		label = "Photo Proofing"
	}
	return vips.Text(&vips.TextParams{
		Text: `<span foreground="#ffffff" weight="bold">` + html.EscapeString(label) + `</span>`,
		Font: "Noto Sans CJK SC 64", DPI: 110, RGBA: true,
	})
}

func resizeInside(image *vips.ImageRef, width, height int, enlarge bool) error {
	scale := min(float64(width)/float64(image.Width()), float64(height)/float64(image.Height()))
	if !enlarge {
		scale = min(1, scale)
	}
	if scale == 1 {
		return nil
	}
	return image.Resize(scale, vips.KernelLanczos3)
}

func composeWatermark(image, source *vips.ImageRef, options watermarkOptions) error {
	stamp, err := source.Copy()
	if err != nil {
		return err
	}
	defer stamp.Close()
	width, height := image.Width(), image.Height()
	padding := max(1, int(math.Round(float64(min(width, height))*0.035)))
	if err := stamp.ToColorSpace(vips.InterpretationSRGB); err != nil {
		return err
	}
	if err := stamp.Cast(vips.BandFormatUchar); err != nil {
		return err
	}
	if !stamp.HasAlpha() {
		if err := stamp.AddAlpha(); err != nil {
			return err
		}
	}
	if err := resizeInside(stamp, max(1, width*options.Size/100), max(1, int(math.Round(float64(height)*0.28))), true); err != nil {
		return err
	}
	if options.Rotation != 0 {
		if err := stamp.Similarity(1, float64(options.Rotation), &vips.ColorRGBA{}, 0, 0, 0, 0); err != nil {
			return err
		}
	}
	if err := stamp.Linear([]float64{1, 1, 1, float64(options.Opacity) / 100}, []float64{0, 0, 0, 0}); err != nil {
		return err
	}
	if err := stamp.Cast(vips.BandFormatUchar); err != nil {
		return err
	}
	if err := resizeInside(stamp, max(1, width-padding*2), max(1, height-padding*2), false); err != nil {
		return err
	}
	stampWidth, stampHeight := stamp.Width(), stamp.Height()
	left, right := padding, width-stampWidth-padding
	top, bottom := padding, height-stampHeight-padding
	overlays := make([]*vips.ImageComposite, 0, 4)
	place := func(x, y int) {
		overlays = append(overlays, &vips.ImageComposite{Image: stamp, BlendMode: vips.BlendModeOver,
			X: max(0, min(width-stampWidth, x)), Y: max(0, min(height-stampHeight, y))})
	}
	switch options.Position {
	case "center":
		place((width-stampWidth+1)/2, (height-stampHeight+1)/2)
	case "top-left":
		place(left, top)
	case "top-right":
		place(right, top)
	case "bottom-left":
		place(left, bottom)
	case "bottom-right":
		place(right, bottom)
	case "corners":
		place(left, top)
		place(right, top)
		place(left, bottom)
		place(right, bottom)
	case "tile":
		stepX := max(1, (width+3)/6, int(math.Round(float64(stampWidth)*1.5)))
		stepY := max(1, (height+3)/6, int(math.Round(float64(stampHeight)*2.1)))
		for row := top; row < height; row += stepY {
			for column := left; column < width; column += stepX {
				place(column, row)
			}
		}
	}
	return image.CompositeMulti(overlays)
}

var exifTimestamp = regexp.MustCompile(`\b\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}\b`)
var derivativeKey = regexp.MustCompile(`original\.[^.]+$`)
var imageVariants = []struct {
	Kind          string
	Size, Quality int
}{
	{"THUMB", 480, 75}, {"PREVIEW", 1600, 82}, {"HD", 2560, 85},
}

func (app *backend) processImage(ctx context.Context, id string, regenerate, finalAttempt bool) (failure error) {
	status := "QUEUED"
	if regenerate {
		status = "READY"
	}
	var projectID, storedKey, contentType, studio string
	var fileSize int64
	var logo *string
	var settingsJSON, watermarkJSON json.RawMessage
	var workspaceUpdated *time.Time
	err := app.db.QueryRow(ctx, `
SELECT p."projectId",p."storageKey",p."contentType",p."fileSize",pr.settings,
  COALESCE(w."studioName",'Photo Proofing'),w.logo,w."defaultWatermark",w."updatedAt"
FROM "Photo" p JOIN "Project" pr ON pr.id=p."projectId" LEFT JOIN "WorkspaceSettings" w ON w."ownerId"=pr."ownerId"
WHERE p.id=$1 AND p."processingStatus"=$2`, id, status).Scan(&projectID, &storedKey, &contentType, &fileSize, &settingsJSON, &studio, &logo, &watermarkJSON, &workspaceUpdated)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if finalAttempt && !regenerate {
		defer func() {
			if failure != nil {
				recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
				defer cancel()
				_, err := app.db.Exec(recovery, `UPDATE "Photo" SET "processingStatus"='FAILED',
"processingError"='无法处理照片，请确认图片完整且像素未超出限制',"updatedAt"=now()
WHERE id=$1 AND "processingStatus"='QUEUED'`, id)
				failure = errors.Join(failure, err)
			}
		}()
	}
	settings := defaultGallerySettings()
	if err := json.Unmarshal(settingsJSON, &settings); err != nil {
		return err
	}
	if regenerate && !settings.Watermark {
		return nil
	}
	storageID, key := splitObjectKey(storedKey)
	if !derivativeKey.MatchString(storedKey) {
		return errors.New("invalid original object key")
	}
	target, err := app.resolveStorage(ctx, storageID)
	if err != nil {
		return err
	}
	object, err := target.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key})
	if err != nil {
		return err
	}
	defer object.Body.Close()
	if aws.ToInt64(object.ContentLength) != fileSize {
		return errors.New("original object size changed")
	}
	file, err := os.CreateTemp("", "proofing-original-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	copied, copyErr := io.Copy(file, io.LimitReader(object.Body, fileSize+1))
	closeErr := file.Close()
	if err := errors.Join(copyErr, closeErr); err != nil {
		return err
	}
	if copied != fileSize {
		return errors.New("original object was truncated")
	}
	params := vips.NewImportParams()
	params.FailOnError.Set(true)
	source, err := vips.LoadImageFromFile(file.Name(), params)
	if err != nil {
		return err
	}
	defer source.Close()
	variantFormats := map[string]vips.ImageType{"image/jpeg": vips.ImageTypeJPEG, "image/png": vips.ImageTypePNG, "image/webp": vips.ImageTypeWEBP}
	if variantFormats[contentType] != source.Format() || source.Pages() > 1 {
		_, err := app.db.Exec(ctx, `UPDATE "Photo" SET "processingStatus"='FAILED',"processingError"='文件实际格式无效或为动态图',"updatedAt"=now()
WHERE id=$1 AND "processingStatus"='QUEUED'`, id)
		return err
	}
	if source.Width() < 1 || source.Height() < 1 || int64(source.Width())*int64(source.Height()) > int64(numberEnv("IMAGE_MAX_PIXELS", 60_000_000, 120_000_000)) {
		return errors.New("original dimensions exceed configured limit")
	}
	var capturedAt *time.Time
	if timestamp := exifTimestamp.Find(source.GetBlob("exif-data")); len(timestamp) > 0 {
		date, err := time.ParseInLocation("2006:01:02 15:04:05", string(timestamp), time.FixedZone("UTC+8", 8*60*60))
		if err == nil {
			utc := date.UTC()
			capturedAt = &utc
		}
	}
	if err := source.AutoRotate(); err != nil {
		return err
	}
	if len(source.GetICCProfile()) != 0 {
		if err := source.TransformICCProfile("srgb"); err != nil {
			return err
		}
	}
	if err := source.ToColorSpace(vips.InterpretationSRGB); err != nil {
		return err
	}
	var stamp *vips.ImageRef
	watermark := defaultWatermark()
	if settings.Watermark {
		if len(watermarkJSON) > 0 {
			if err := json.Unmarshal(watermarkJSON, &watermark); err != nil {
				return err
			}
		}
		stamp, err = app.watermarkSource(ctx, watermark, studio, logo)
		if err != nil {
			return err
		}
		defer stamp.Close()
	}
	type output struct {
		Kind          string
		Data          []byte
		Width, Height int
	}
	outputs := make([]output, 0, 6)
	for _, variant := range imageVariants {
		err := func() error {
			image, err := source.Copy()
			if err != nil {
				return err
			}
			defer image.Close()
			if err := resizeInside(image, variant.Size, variant.Size, false); err != nil {
				return err
			}
			export := func(kind string) error {
				data, metadata, err := image.ExportWebp(&vips.WebpExportParams{Quality: variant.Quality, StripMetadata: true})
				if err == nil {
					outputs = append(outputs, output{kind, data, metadata.Width, metadata.Height})
				}
				return err
			}
			if !regenerate {
				if err := export(variant.Kind); err != nil {
					return err
				}
			}
			if stamp != nil {
				if err := composeWatermark(image, stamp, watermark); err != nil {
					return err
				}
				return export("WATERMARK_" + variant.Kind)
			}
			return nil
		}()
		if err != nil {
			return err
		}
	}
	return pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM "Project" WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		var currentVersion *time.Time
		var needsWatermark bool
		err := tx.QueryRow(ctx, `SELECT COALESCE((pr.settings->>'watermark')::bool,false),w."updatedAt"
FROM "Photo" p JOIN "Project" pr ON pr.id=p."projectId" LEFT JOIN "WorkspaceSettings" w ON w."ownerId"=pr."ownerId"
WHERE p.id=$1 AND p."processingStatus"=$2`, id, status).Scan(&needsWatermark, &currentVersion)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		sameVersion := (currentVersion == nil && workspaceUpdated == nil) ||
			(currentVersion != nil && workspaceUpdated != nil && currentVersion.Equal(*workspaceUpdated))
		sameWatermark := needsWatermark && settings.Watermark && sameVersion
		if needsWatermark && !sameWatermark {
			if err := app.enqueue(ctx, tx, proofingJob{Task: "image", ID: id, Regenerate: true}); err != nil {
				return err
			}
		}
		for _, output := range outputs {
			if strings.HasPrefix(output.Kind, "WATERMARK_") && !sameWatermark {
				continue
			}
			stored := derivativeKey.ReplaceAllString(storedKey, strings.ToLower(output.Kind)+".webp")
			_, key := splitObjectKey(stored)
			if _, err := target.Client.PutObject(ctx, &s3.PutObjectInput{
				Bucket: &target.Bucket, Key: &key, Body: bytes.NewReader(output.Data),
				ContentType: aws.String("image/webp"), CacheControl: aws.String("private, max-age=120"),
			}); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
INSERT INTO "PhotoVariant" (id,"photoId",type,"storageKey",width,height,"fileSize")
VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,$6)
ON CONFLICT ("photoId",type) DO UPDATE SET "storageKey"=EXCLUDED."storageKey",
width=EXCLUDED.width,height=EXCLUDED.height,"fileSize"=EXCLUDED."fileSize"`, id, output.Kind, stored, output.Width, output.Height, len(output.Data)); err != nil {
				return err
			}
		}
		if regenerate {
			return nil
		}
		_, err = tx.Exec(ctx, `UPDATE "Photo" SET width=$2,height=$3,"capturedAt"=$4,"processingStatus"='READY',"processingError"=NULL,"updatedAt"=now() WHERE id=$1`,
			id, source.Width(), source.Height(), capturedAt)
		return err
	})
}
