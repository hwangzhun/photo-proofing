package main

import (
	"context"
	"errors"
	"net/http"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"github.com/jackc/pgx/v5"
)

type uploadInput struct {
	Action, ID, ProjectID, Name, Type, PhotoID, UploadID string
	Size                                                 int
	Multipart                                            *bool
	Part                                                 int32
	Parts                                                []struct {
		PartNumber int32
		ETag       string
	}
}

type uploadRecord struct {
	ID, ProjectID, Name, Type, State, Key string
	Multipart                             *string
	Size                                  int
}

func loadUpload(ctx context.Context, query queryer, ownerID, photoID string) (uploadRecord, error) {
	var photo uploadRecord
	err := query.QueryRow(ctx, `
SELECT p.id,p."projectId",p."originalFilename",p."contentType",p."processingStatus",p."storageKey",p."uploadId",p."fileSize"
FROM "Photo" p JOIN "Project" project ON project.id=p."projectId"
WHERE p.id=$1 AND project."ownerId"=$2`, photoID, ownerID).
		Scan(&photo.ID, &photo.ProjectID, &photo.Name, &photo.Type, &photo.State, &photo.Key, &photo.Multipart, &photo.Size)
	if errors.Is(err, pgx.ErrNoRows) {
		return photo, apiError{status: http.StatusNotFound, message: "上传记录不存在"}
	}
	return photo, err
}

func (app *backend) photoUpload(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input uploadInput
	if err := readJSON(response, request, &input, 4<<20); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(request.Context(), 25*time.Second)
	defer cancel()
	var result any
	var err error
	if input.Action == "init" {
		result, err = app.initUpload(ctx, user.ID, input)
	} else {
		if !uuidPattern.MatchString(input.PhotoID) ||
			!validChoice(input.Action, "complete", "completeMultipart", "retry", "part", "list", "abort") {
			return invalid("输入内容不符合要求")
		}
		if validChoice(input.Action, "completeMultipart", "part", "list", "abort") &&
			(input.UploadID == "" || textLength(input.UploadID) > 1024) {
			return invalid("输入内容不符合要求")
		}
		photo, err := loadUpload(ctx, app.db, user.ID, input.PhotoID)
		if err != nil {
			return err
		}
		if validChoice(input.Action, "complete", "completeMultipart", "retry") {
			result, err = app.completeUpload(ctx, user.ID, photo, input)
		} else {
			result, err = app.multipartUpload(ctx, user.ID, photo, input)
		}
		if err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, result)
	return nil
}

func (app *backend) initUpload(ctx context.Context, ownerID string, input uploadInput) (any, error) {
	if !uuidPattern.MatchString(input.ID) || !uuidPattern.MatchString(input.ProjectID) ||
		input.Size < 1 || input.Multipart == nil || input.Name == "" || textLength(input.Name) > 240 {
		return nil, invalid("输入内容不符合要求")
	}
	if strings.ContainsAny(input.Name, "/\\") || strings.IndexFunc(input.Name, func(character rune) bool { return character < 32 || character == 127 }) >= 0 {
		return nil, invalid("文件名包含无效字符")
	}
	extension := strings.ToLower(path.Ext(input.Name))
	formats := map[string]string{".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
	if formats[extension] == "" || formats[extension] != input.Type {
		return nil, invalid("请选择 JPG、PNG 或 WebP 文件")
	}
	if input.Size > numberEnv("UPLOAD_MAX_SIZE", 50<<20, 2_000_000_000) {
		return nil, apiError{status: http.StatusRequestEntityTooLarge, message: "文件超过大小限制"}
	}
	var result any
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, input.ProjectID, ownerID, true); err != nil {
			return err
		}
		var status string
		if err := tx.QueryRow(ctx, `SELECT status FROM "Project" WHERE id=$1`, input.ProjectID).Scan(&status); err != nil {
			return err
		}
		if status == "ARCHIVED" {
			return apiError{status: http.StatusConflict, message: "已归档项目不能上传照片"}
		}
		_, err := tx.Exec(ctx, `
INSERT INTO "Photo" (id,"projectId","originalFilename","filenameStem",extension,"contentType","storageKey","fileSize","updatedAt")
VALUES ($1,$2,$3,$4,$5,$6,
  COALESCE((SELECT 'storage/'||id||'/' FROM "StorageConfig" WHERE "ownerId"=$8 AND active LIMIT 1),'')
  ||'photo-proofing/'||$2||'/photos/'||gen_random_uuid()::text||'/original.'||$5,$7,now())
ON CONFLICT (id) DO NOTHING`, input.ID, input.ProjectID, input.Name, input.Name[:len(input.Name)-len(extension)], extension[1:], input.Type, input.Size, ownerID)
		if err != nil {
			return err
		}
		photo, err := loadUpload(ctx, tx, ownerID, input.ID)
		if err != nil {
			return err
		}
		if photo.ProjectID != input.ProjectID || photo.Name != input.Name || photo.Size != input.Size || photo.State != "UPLOADING" {
			return apiError{status: http.StatusConflict, message: "此上传记录已失效"}
		}
		storageID, key := splitObjectKey(photo.Key)
		target, err := app.resolveStorage(ctx, storageID)
		if err != nil {
			return err
		}
		if *input.Multipart {
			if photo.Multipart == nil {
				created, err := target.Client.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{
					Bucket: &target.Bucket, Key: &key, ContentType: &photo.Type,
				})
				if err != nil {
					return err
				}
				if created.UploadId == nil || *created.UploadId == "" {
					return errors.New("object storage returned an empty upload ID")
				}
				photo.Multipart = created.UploadId
			}
			result = map[string]any{"key": photo.ID, "uploadId": photo.Multipart}
		} else {
			if photo.Multipart != nil {
				return apiError{status: http.StatusConflict, message: "上传类型已发生变化"}
			}
			signed, err := target.Browser.PresignPutObject(ctx, &s3.PutObjectInput{
				Bucket: &target.Bucket, Key: &key, ContentType: &photo.Type, ContentLength: aws.Int64(int64(photo.Size)),
			}, s3.WithPresignExpires(15*time.Minute))
			if err != nil {
				return err
			}
			result = map[string]any{"method": "PUT", "url": signed.URL, "headers": map[string]string{"content-type": photo.Type}}
		}
		_, err = tx.Exec(ctx, `UPDATE "Photo" SET "uploadId"=$2,"updatedAt"=now() WHERE id=$1`, photo.ID, photo.Multipart)
		return err
	})
	return result, err
}

func storageError(err error, codes ...string) bool {
	var failure smithy.APIError
	return errors.As(err, &failure) && validChoice(failure.ErrorCode(), codes...)
}

func (app *backend) completeUpload(ctx context.Context, ownerID string, inputPhoto uploadRecord, input uploadInput) (any, error) {
	var parts []s3types.CompletedPart
	if input.Action == "completeMultipart" {
		if len(input.Parts) < 1 || len(input.Parts) > 10000 {
			return nil, invalid("输入内容不符合要求")
		}
		seen := make(map[int32]bool)
		for _, part := range input.Parts {
			if part.PartNumber < 1 || part.PartNumber > 10000 || seen[part.PartNumber] || part.ETag == "" || textLength(part.ETag) > 256 {
				return nil, invalid("输入内容不符合要求")
			}
			seen[part.PartNumber] = true
			parts = append(parts, s3types.CompletedPart{PartNumber: aws.Int32(part.PartNumber), ETag: aws.String(part.ETag)})
		}
		sort.Slice(parts, func(left, right int) bool { return *parts[left].PartNumber < *parts[right].PartNumber })
	}
	status := inputPhoto.State
	if status == "READY" || status == "QUEUED" {
		return map[string]string{"id": inputPhoto.ID, "status": status}, nil
	}
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, inputPhoto.ProjectID, ownerID, true); err != nil {
			return err
		}
		photo, err := loadUpload(ctx, tx, ownerID, inputPhoto.ID)
		if err != nil {
			return err
		}
		status = photo.State
		if status == "READY" || status == "QUEUED" {
			return nil
		}
		if input.Action == "retry" && status != "FAILED" {
			return apiError{status: http.StatusConflict, message: "照片没有失败的处理任务"}
		}
		storageID, key := splitObjectKey(photo.Key)
		target, err := app.resolveStorage(ctx, storageID)
		if err != nil {
			return err
		}
		object := &s3.HeadObjectInput{Bucket: &target.Bucket, Key: &key}
		head, err := target.Client.HeadObject(ctx, object)
		if err != nil && !storageError(err, "NoSuchKey", "NotFound", "404") {
			return err
		}
		if head == nil && input.Action == "completeMultipart" {
			if photo.Multipart == nil || *photo.Multipart != input.UploadID {
				return apiError{status: http.StatusNotFound, message: "分片会话不存在"}
			}
			_, err = target.Client.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
				Bucket: &target.Bucket, Key: &key, UploadId: photo.Multipart,
				MultipartUpload: &s3types.CompletedMultipartUpload{Parts: parts},
			})
			if err != nil {
				return err
			}
			head, err = target.Client.HeadObject(ctx, object)
			if err != nil {
				return err
			}
		}
		if head == nil || aws.ToInt64(head.ContentLength) != int64(photo.Size) || aws.ToString(head.ContentType) != photo.Type {
			return apiError{status: http.StatusUnprocessableEntity, message: "对象存储中的文件大小或类型不符合记录"}
		}
		if _, err := tx.Exec(ctx, `UPDATE "Photo" SET "processingStatus"='QUEUED',"uploadId"=NULL,"processingError"=NULL,"updatedAt"=now() WHERE id=$1`, photo.ID); err != nil {
			return err
		}
		status = "QUEUED"
		return app.enqueue(ctx, tx, proofingJob{Task: "image", ID: photo.ID})
	})
	return map[string]string{"id": inputPhoto.ID, "status": status}, err
}

func (app *backend) multipartUpload(ctx context.Context, ownerID string, photo uploadRecord, input uploadInput) (any, error) {
	if photo.State != "UPLOADING" || photo.Multipart == nil || *photo.Multipart != input.UploadID {
		return nil, apiError{status: http.StatusNotFound, message: "分片会话不存在"}
	}
	if input.Action == "abort" {
		err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
			if err := requireProject(ctx, tx, photo.ProjectID, ownerID, true); err != nil {
				return err
			}
			removed, err := tx.Exec(ctx, `DELETE FROM "Photo" WHERE id=$1 AND "uploadId"=$2 AND "processingStatus"='UPLOADING'`, photo.ID, input.UploadID)
			if err != nil || removed.RowsAffected() == 0 {
				return err
			}
			return app.planCleanup(ctx, tx, photo.ProjectID, []string{photo.Key}, []multipartCleanup{{Key: photo.Key, UploadID: input.UploadID}})
		})
		return map[string]any{}, err
	}
	storageID, key := splitObjectKey(photo.Key)
	target, err := app.resolveStorage(ctx, storageID)
	if err != nil {
		return nil, err
	}
	if input.Action == "part" {
		if input.Part < 1 || input.Part > 10000 {
			return nil, invalid("输入内容不符合要求")
		}
		signed, err := target.Browser.PresignUploadPart(ctx, &s3.UploadPartInput{
			Bucket: &target.Bucket, Key: &key, UploadId: photo.Multipart, PartNumber: &input.Part,
		}, s3.WithPresignExpires(15*time.Minute))
		if err != nil {
			return nil, err
		}
		return map[string]string{"method": "PUT", "url": signed.URL}, nil
	}
	pages := s3.NewListPartsPaginator(target.Client, &s3.ListPartsInput{Bucket: &target.Bucket, Key: &key, UploadId: photo.Multipart})
	parts := make([]map[string]any, 0)
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, part := range page.Parts {
			parts = append(parts, map[string]any{"PartNumber": part.PartNumber, "ETag": part.ETag, "Size": part.Size, "LastModified": part.LastModified})
		}
	}
	return parts, nil
}
