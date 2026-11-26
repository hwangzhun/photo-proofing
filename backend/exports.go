package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"
)

type snapshotRow struct {
	PhotoID    string  `json:"photoId"`
	Filename   string  `json:"filename"`
	Stem       string  `json:"stem"`
	Group      *string `json:"group"`
	Status     string  `json:"status"`
	IsFavorite bool    `json:"isFavorite"`
	Note       string  `json:"note"`
}

type selectionSnapshot struct {
	ClientName          string        `json:"clientName"`
	ProjectName         string        `json:"projectName"`
	SelectionLimit      int           `json:"selectionLimit"`
	ExtraSelectionPrice int           `json:"extraSelectionPrice"`
	Rows                []snapshotRow `json:"rows"`
}

type submission struct {
	Snapshot    selectionSnapshot
	SubmittedAt time.Time
	Tasks       map[string]string
}

func loadSubmission(ctx context.Context, query queryer, projectID, id string) (submission, error) {
	var result submission
	err := query.QueryRow(ctx, `
SELECT s.snapshot,s."submittedAt",COALESCE((SELECT jsonb_object_agg(t."photoId",t.status)
FROM "RetouchTask" t WHERE t."selectionSubmissionId"=s.id),'{}'::jsonb)
FROM "SelectionSubmission" s WHERE s."projectId"=$1 AND s.id=$2`, projectID, id).
		Scan(&result.Snapshot, &result.SubmittedAt, &result.Tasks)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, apiError{status: 404, message: "暂无选片提交记录"}
	}
	return result, err
}

var exportColumns = []string{"序号", "原始文件名", "照片分组", "客户名称", "选片状态", "收藏状态", "修图文字备注", "提交时间", "修图状态"}
var selectionLabels = map[string]string{"UNDECIDED": "未处理", "SELECTED": "已选精修", "MAYBE": "待定", "REJECTED": "已排除"}
var taskLabels = map[string]string{"PENDING": "待精修", "IN_PROGRESS": "精修中", "DONE": "已精修"}

func (result submission) exportRow(row snapshotRow) []string {
	favorite := "否"
	if row.IsFavorite {
		favorite = "是"
	}
	group := ""
	if row.Group != nil {
		group = *row.Group
	}
	return []string{row.Filename, group, result.Snapshot.ClientName, selectionLabels[row.Status],
		favorite, row.Note, result.SubmittedAt.UTC().Format("2006-01-02T15:04:05.000Z"), taskLabels[result.Tasks[row.PhotoID]]}
}

func protectCell(text string) string {
	trimmed := strings.TrimLeftFunc(text, func(character rune) bool {
		return unicode.IsSpace(character) || character == '\u200b' || character == '\u200c' || character == '\u200d' || character == '\ufeff'
	})
	if trimmed != "" && strings.ContainsRune("=+-@", rune(trimmed[0])) {
		return "'" + text
	}
	return text
}

func workbook(result submission) ([]byte, error) {
	book := excelize.NewFile()
	defer book.Close()
	const sheet = "选片结果"
	if err := book.SetSheetName("Sheet1", sheet); err != nil {
		return nil, err
	}
	if err := book.SetSheetRow(sheet, "A1", &exportColumns); err != nil {
		return nil, err
	}
	title, err := book.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
	if err != nil {
		return nil, err
	}
	if err := book.SetCellStyle(sheet, "A1", "I1", title); err != nil {
		return nil, err
	}
	if err := book.SetPanes(sheet, &excelize.Panes{Freeze: true, YSplit: 1, TopLeftCell: "A2", ActivePane: "bottomLeft"}); err != nil {
		return nil, err
	}
	if err := book.AutoFilter(sheet, "A1:I1", nil); err != nil {
		return nil, err
	}
	for index, width := range []float64{8, 36, 20, 22, 15, 12, 55, 27, 15} {
		column := string(rune('A' + index))
		if err := book.SetColWidth(sheet, column, column, width); err != nil {
			return nil, err
		}
	}
	for index, row := range result.Snapshot.Rows {
		record := []any{index + 1}
		for _, text := range result.exportRow(row) {
			record = append(record, text)
		}
		if err := book.SetSheetRow(sheet, "A"+strconv.Itoa(index+2), &record); err != nil {
			return nil, err
		}
	}
	output, err := book.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}

func selectedNames(snapshot selectionSnapshot, stems bool) []string {
	names := make([]string, 0)
	for _, row := range snapshot.Rows {
		if row.Status == "SELECTED" {
			name := row.Filename
			if stems {
				name = row.Stem
			}
			names = append(names, name)
		}
	}
	return names
}

func attachment(filename string) string {
	return "attachment; filename*=UTF-8''" + strings.ReplaceAll(url.QueryEscape(filename), "+", "%20")
}

func (app *backend) downloadExport(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	query := request.URL.Query()
	projectID, submissionID, format := query.Get("projectId"), query.Get("submissionId"), query.Get("format")
	if !uuidPattern.MatchString(projectID) || !uuidPattern.MatchString(submissionID) || !validChoice(format, "xlsx", "csv", "txt", "stem", "comma") {
		return invalid("输入内容不符合要求")
	}
	if err := requireProject(ctx, app.db, projectID, user.ID, false); err != nil {
		return err
	}
	result, err := loadSubmission(ctx, app.db, projectID, submissionID)
	if err != nil {
		return err
	}
	extension, mime := "txt", "text/plain; charset=utf-8"
	var body []byte
	switch format {
	case "xlsx":
		extension, mime = "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
		body, err = workbook(result)
	case "csv", "comma":
		var buffer bytes.Buffer
		writer := csv.NewWriter(&buffer)
		if format == "csv" {
			extension, mime = "csv", "text/csv; charset=utf-8"
			buffer.WriteString("\ufeff")
			if err := writer.Write(exportColumns); err != nil {
				return err
			}
			for index, row := range result.Snapshot.Rows {
				record := []string{strconv.Itoa(index + 1)}
				for _, value := range result.exportRow(row) {
					record = append(record, protectCell(value))
				}
				if err := writer.Write(record); err != nil {
					return err
				}
			}
		} else if err := writer.Write(selectedNames(result.Snapshot, false)); err != nil {
			return err
		}
		writer.Flush()
		err = writer.Error()
		body = buffer.Bytes()
		if format == "comma" {
			body = bytes.TrimSuffix(body, []byte("\n"))
		}
	default:
		names := selectedNames(result.Snapshot, format == "stem")
		if len(names) > 0 {
			body = []byte(strings.Join(names, "\n") + "\n")
		}
	}
	if err != nil {
		return err
	}
	response.Header().Set("Content-Type", mime)
	response.Header().Set("Content-Disposition", attachment(result.Snapshot.ProjectName+"."+extension))
	_, _ = response.Write(body)
	return nil
}

func (app *backend) requestArchive(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct{ ProjectID, SubmissionID, Type string }
	if err := readJSON(response, request, &input, 8192); err != nil {
		return err
	}
	if !uuidPattern.MatchString(input.ProjectID) || !uuidPattern.MatchString(input.SubmissionID) ||
		!validChoice(input.Type, "ORIGINALS", "PREVIEWS", "SHEET", "PACKAGE") {
		return invalid("输入内容不符合要求")
	}
	ctx := request.Context()
	var id string
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, input.ProjectID, user.ID, true); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
WITH new AS (SELECT gen_random_uuid()::text id)
INSERT INTO "ExportJob" (id,"projectId","submissionId",type,"storageKey","expiresAt","updatedAt")
SELECT new.id,$1,s.id,$3,COALESCE((SELECT 'storage/'||id||'/' FROM "StorageConfig" WHERE "ownerId"=$4 AND active LIMIT 1),'')
  ||'photo-proofing/'||$1||'/exports/'||new.id||'.zip',now()+interval '24 hours',now()
FROM "SelectionSubmission" s CROSS JOIN new WHERE s."projectId"=$1 AND s.id=$2 RETURNING id`,
			input.ProjectID, input.SubmissionID, input.Type, user.ID).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: 404, message: "暂无选片提交记录"}
		}
		if err != nil {
			return err
		}
		return app.enqueue(ctx, tx, proofingJob{Task: "export", ID: id})
	})
	if err != nil {
		return err
	}
	jsonResponse(response, 200, map[string]string{"id": id, "status": "QUEUED"})
	return nil
}

func (app *backend) exportJob(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	id := request.PathValue("id")
	var status string
	var key, message *string
	var expires time.Time
	err := app.db.QueryRow(ctx, `SELECT j.status,j."storageKey",j.error,j."expiresAt" FROM "ExportJob" j
JOIN "Project" p ON p.id=j."projectId" WHERE j.id=$1 AND p."ownerId"=$2`, id, user.ID).Scan(&status, &key, &message, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiError{status: 404, message: "任务不存在"}
	}
	if err != nil {
		return err
	}
	if !expires.After(time.Now()) {
		return apiError{status: 410, message: "导出已过期"}
	}
	if request.URL.Query().Get("download") == "1" {
		if status != "READY" || key == nil {
			return apiError{status: 409, message: "任务尚未完成"}
		}
		address, err := app.signImage(ctx, make(map[string]storageTarget), *key, "选片导出.zip")
		if err != nil {
			return err
		}
		response.Header().Set("Location", address)
		response.WriteHeader(http.StatusTemporaryRedirect)
		return nil
	}
	jsonResponse(response, 200, map[string]any{"id": id, "status": status, "error": message, "expiresAt": expires})
	return nil
}

func archiveName(name string) string {
	safe := strings.Map(func(character rune) rune {
		if character < 32 || strings.ContainsRune(`<>:"/\|?*`, character) {
			return '_'
		}
		return character
	}, name)
	safe = strings.Trim(safe, ". ")
	letters := []rune(safe)
	if len(letters) > 180 {
		safe = string(letters[:180])
	}
	if safe == "" {
		return "照片"
	}
	return safe
}

func uniqueArchiveName(name string, used map[string]bool) string {
	extension := path.Ext(name)
	stem := strings.TrimSuffix(name, extension)
	candidate := name
	for count := 2; used[strings.ToLower(candidate)]; count++ {
		candidate = fmt.Sprintf("%s (%d)%s", stem, count, extension)
	}
	used[strings.ToLower(candidate)] = true
	return candidate
}

func (app *backend) writeArchive(ctx context.Context, writer io.Writer, result submission, projectID, kind string) error {
	archive := zip.NewWriter(writer)
	folder := archiveName(result.Snapshot.ProjectName) + "/"
	write := func(name string, data []byte) error {
		entry, err := archive.CreateHeader(&zip.FileHeader{Name: folder + name, Method: zip.Store})
		if err != nil {
			return err
		}
		_, err = entry.Write(data)
		return err
	}
	if kind == "PACKAGE" || kind == "SHEET" {
		data, err := workbook(result)
		if err != nil {
			return err
		}
		if err := write("retouch-notes.xlsx", data); err != nil {
			return err
		}
	}
	if kind == "PACKAGE" {
		if err := write("selected-files.txt", []byte(strings.Join(selectedNames(result.Snapshot, false), "\n")+"\n")); err != nil {
			return err
		}
		data, err := json.MarshalIndent(struct {
			selectionSnapshot
			SubmittedAt time.Time `json:"submittedAt"`
		}{result.Snapshot, result.SubmittedAt}, "", "  ")
		if err != nil {
			return err
		}
		if err := write("selection-data.json", data); err != nil {
			return err
		}
	}
	if kind != "SHEET" {
		ids := make([]string, 0)
		for _, row := range result.Snapshot.Rows {
			if row.Status == "SELECTED" {
				ids = append(ids, row.PhotoID)
			}
		}
		rows, err := app.db.Query(ctx, `SELECT p.id,CASE WHEN $3 THEN v."storageKey" ELSE p."storageKey" END
FROM "Photo" p LEFT JOIN "PhotoVariant" v ON v."photoId"=p.id AND v.type='PREVIEW'
WHERE p."projectId"=$1 AND p.id=ANY($2)`, projectID, ids, kind == "PREVIEWS")
		if err != nil {
			return err
		}
		keys := make(map[string]string)
		for rows.Next() {
			var id string
			var key *string
			if err := rows.Scan(&id, &key); err != nil {
				rows.Close()
				return err
			}
			if key != nil {
				keys[id] = *key
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		var missing []string
		used := make(map[string]bool)
		for _, row := range result.Snapshot.Rows {
			if row.Status != "SELECTED" {
				continue
			}
			stored := keys[row.PhotoID]
			if stored == "" {
				missing = append(missing, row.Filename)
				continue
			}
			storageID, key := splitObjectKey(stored)
			target, err := app.resolveStorage(ctx, storageID)
			if err != nil {
				return err
			}
			object, err := target.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key})
			if err != nil {
				return err
			}
			filename := row.Filename
			if kind == "PREVIEWS" {
				filename = row.Stem + ".webp"
			}
			entry, err := archive.CreateHeader(&zip.FileHeader{Name: folder + "selected-photos/" + uniqueArchiveName(archiveName(filename), used), Method: zip.Store})
			if err == nil {
				_, err = io.Copy(entry, object.Body)
			}
			if err := errors.Join(err, object.Body.Close()); err != nil {
				return err
			}
		}
		if len(missing) > 0 {
			if err := write("missing-files.txt", []byte(strings.Join(missing, "\n")+"\n")); err != nil {
				return err
			}
		}
	}
	return archive.Close()
}

func (app *backend) runArchive(ctx context.Context, id string, finalAttempt bool) (failure error) {
	var projectID, submissionID, kind, stored string
	err := app.db.QueryRow(ctx, `SELECT "projectId","submissionId",type,
COALESCE("storageKey",'projects/'||"projectId"||'/exports/'||id||'.zip')
FROM "ExportJob" WHERE id=$1 AND status='QUEUED' AND "expiresAt">now()`, id).Scan(&projectID, &submissionID, &kind, &stored)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if finalAttempt {
		defer func() {
			if failure == nil {
				return
			}
			recovery, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			_, err := app.db.Exec(recovery, `UPDATE "ExportJob" SET status='FAILED',error='无法生成压缩包，请重新发起导出。',"updatedAt"=now() WHERE id=$1 AND status='QUEUED'`, id)
			failure = errors.Join(failure, err)
		}()
	}
	result, err := loadSubmission(ctx, app.db, projectID, submissionID)
	if err != nil {
		return err
	}
	storageID, key := splitObjectKey(stored)
	target, err := app.resolveStorage(ctx, storageID)
	if err != nil {
		return err
	}
	reader, writer := io.Pipe()
	written := make(chan error, 1)
	go func() {
		err := app.writeArchive(ctx, writer, result, projectID, kind)
		_ = writer.CloseWithError(err)
		written <- err
	}()
	uploader := manager.NewUploader(target.Client, func(options *manager.Uploader) {
		options.PartSize = 5 << 20
		options.Concurrency = 2
	})
	_, err = uploader.Upload(ctx, &s3.PutObjectInput{
		Bucket: &target.Bucket, Key: &key, Body: reader, ContentType: aws.String("application/zip"),
		ContentDisposition: aws.String(attachment("选片导出.zip")),
	})
	_ = reader.CloseWithError(err)
	if err := errors.Join(err, <-written); err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM "Project" WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		updated, err := tx.Exec(ctx, `UPDATE "ExportJob" SET status='READY',"storageKey"=$2,"updatedAt"=now()
WHERE id=$1 AND status='QUEUED' AND "expiresAt">now()`, id, stored)
		if err != nil {
			return err
		}
		if updated.RowsAffected() == 0 {
			return app.planCleanup(ctx, tx, projectID, []string{stored}, nil)
		}
		return nil
	})
}
