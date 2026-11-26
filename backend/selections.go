package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func (link galleryLink) locked() bool {
	return link.Status == "SUBMITTED" || (link.Deadline != nil && !link.Deadline.After(time.Now()))
}

func (link galleryLink) checkQuota(count int, submitting bool) error {
	switch {
	case count > link.Limit && !link.ExtraAllowed:
		return apiError{422, fmt.Sprintf("最多可以选择 %d 张精修照片", link.Limit), "LIMIT"}
	case submitting && link.Exact && count < link.Limit:
		return apiError{422, fmt.Sprintf("请先选满 %d 张精修照片", link.Limit), "LIMIT"}
	default:
		return nil
	}
}

func selectionSummary(ctx context.Context, query queryer, link galleryLink) (map[string]any, error) {
	var counts json.RawMessage
	var selected int
	err := query.QueryRow(ctx, `
SELECT to_jsonb(counts),counts.selected FROM (
  SELECT count(*) AS "all", count(*) FILTER (WHERE p."isRecommended") AS recommended,
  count(*) FILTER (WHERE s."isFavorite") AS favorite, count(*) FILTER (WHERE s.status='SELECTED') AS selected,
  count(*) FILTER (WHERE s.status='MAYBE') AS maybe, count(*) FILTER (WHERE s.status='REJECTED') AS rejected,
  count(*) FILTER (WHERE s.note<>'') AS notes
  FROM "Photo" p LEFT JOIN "PhotoSelection" s ON s."photoId"=p.id AND s."selectionSessionId"=$1
  WHERE p."projectId"=$2 AND p."processingStatus"='READY'
  AND (NOT $3 OR EXISTS (SELECT 1 FROM "PhotoVariant" v WHERE v."photoId"=p.id AND v.type='WATERMARK_THUMB'))
) counts`, link.SessionID, link.ProjectID, link.Settings.Watermark).Scan(&counts, &selected)
	extra := max(0, selected-link.Limit)
	return map[string]any{
		"counts": counts, "revision": link.Revision, "locked": link.locked(),
		"submittedAt": link.SubmittedAt, "extra": extra, "fee": extra * link.Price,
	}, err
}

func (app *backend) gallerySummary(response http.ResponseWriter, request *http.Request) error {
	ctx := request.Context()
	var result map[string]any
	err := pgx.BeginTxFunc(ctx, app.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		link, err := findGallery(ctx, tx, request.PathValue("token"))
		if err != nil {
			return err
		}
		if err := app.requireGallery(request, link); err != nil {
			return err
		}
		result, err = selectionSummary(ctx, tx, link)
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, result)
	return nil
}

type selectionChange func(context.Context, pgx.Tx, galleryLink) (galleryLink, error)

func (app *backend) mutateSelection(response http.ResponseWriter, request *http.Request, revision int, submitting bool, change selectionChange) error {
	ctx, cancel := context.WithTimeout(request.Context(), 20*time.Second)
	defer cancel()
	token := request.PathValue("token")
	initial, err := findGallery(ctx, app.db, token)
	if err != nil {
		return err
	}
	if err := app.requireGallery(request, initial); err != nil {
		return err
	}
	var result map[string]any
	err = pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM "Project" WHERE id=$1 FOR UPDATE`, initial.ProjectID); err != nil {
			return err
		}
		link, err := findGallery(ctx, tx, token)
		if err != nil {
			return err
		}
		if err := app.requireGallery(request, link); err != nil {
			return err
		}
		if submitting && link.Status == "SUBMITTED" && link.Revision-1 == revision {
			result, err = selectionSummary(ctx, tx, link)
			return err
		}
		if link.locked() {
			return apiError{409, "选片已锁定或超过截止时间", "LOCKED"}
		}
		if link.Revision != revision {
			return apiError{409, "其他设备已更新选片，请同步后重试", "REVISION_CHANGED"}
		}
		link, err = change(ctx, tx, link)
		if err != nil {
			return err
		}
		result, err = selectionSummary(ctx, tx, link)
		return err
	})
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, result)
	return nil
}

type selectionPatch struct {
	PhotoID    string  `json:"photoId"`
	Status     *string `json:"status,omitempty"`
	IsFavorite *bool   `json:"isFavorite,omitempty"`
	Note       *string `json:"note,omitempty"`
}

func (app *backend) gallerySave(response http.ResponseWriter, request *http.Request) error {
	var input struct {
		Revision *int
		Changes  []selectionPatch
	}
	if err := readJSON(response, request, &input, 1024*1024); err != nil {
		return err
	}
	malformed := invalid("输入内容不符合要求")
	if input.Revision == nil || *input.Revision < 0 || len(input.Changes) == 0 || len(input.Changes) > 150 {
		return malformed
	}
	seen := make(map[string]bool, len(input.Changes))
	for _, patch := range input.Changes {
		if !uuidPattern.MatchString(patch.PhotoID) || seen[patch.PhotoID] ||
			(patch.Status == nil && patch.IsFavorite == nil && patch.Note == nil) {
			return malformed
		}
		seen[patch.PhotoID] = true
		if patch.Status != nil {
			switch *patch.Status {
			case "UNDECIDED", "SELECTED", "MAYBE", "REJECTED":
			default:
				return malformed
			}
		}
		if patch.Note != nil {
			*patch.Note = strings.TrimSpace(*patch.Note)
			if textLength(*patch.Note) > 1000 || strings.ContainsRune(*patch.Note, 0) {
				return malformed
			}
		}
	}
	return app.mutateSelection(response, request, *input.Revision, false, func(ctx context.Context, tx pgx.Tx, link galleryLink) (galleryLink, error) {
		return saveSelection(ctx, tx, link, input.Changes)
	})
}

func saveSelection(ctx context.Context, tx pgx.Tx, link galleryLink, changes []selectionPatch) (galleryLink, error) {
	photoIDs := make([]string, len(changes))
	for index, patch := range changes {
		photoIDs[index] = patch.PhotoID
		if (patch.Status != nil && ((*patch.Status == "MAYBE" && !link.Settings.Maybe) || (*patch.Status == "REJECTED" && !link.Settings.Reject))) ||
			(patch.IsFavorite != nil && *patch.IsFavorite && !link.Settings.Favorite) ||
			(patch.Note != nil && *patch.Note != "" && !link.Settings.Note) {
			return link, apiError{status: 403, message: "项目未启用此选片操作"}
		}
	}
	var available int
	err := tx.QueryRow(ctx, `
SELECT count(*) FROM "Photo" p WHERE p."projectId"=$1 AND p.id=ANY($2) AND p."processingStatus"='READY'
AND (NOT $3 OR EXISTS (SELECT 1 FROM "PhotoVariant" v WHERE v."photoId"=p.id AND v.type='WATERMARK_THUMB'))`,
		link.ProjectID, photoIDs, link.Settings.Watermark).Scan(&available)
	if err != nil {
		return link, err
	}
	if available != len(changes) {
		return link, apiError{status: 404, message: "所选照片不可用"}
	}
	payload, err := json.Marshal(changes)
	if err != nil {
		return link, err
	}
	var count int
	err = tx.QueryRow(ctx, `
WITH patches AS (
  SELECT * FROM jsonb_to_recordset($2) AS v("photoId" text,status "SelectionStatus","isFavorite" boolean,note text)
), merged AS (
  SELECT v."photoId",COALESCE(v.status,s.status,'UNDECIDED') AS status,
  COALESCE(v."isFavorite",s."isFavorite",false) AS favorite, COALESCE(v.note,s.note,'') AS note
  FROM patches v LEFT JOIN "PhotoSelection" s ON s."selectionSessionId"=$1 AND s."photoId"=v."photoId"
), removed AS (
  DELETE FROM "PhotoSelection" s USING merged v
  WHERE s."selectionSessionId"=$1 AND s."photoId"=v."photoId" AND v.status='UNDECIDED' AND NOT v.favorite AND v.note=''
), saved AS (
  INSERT INTO "PhotoSelection" (id,"selectionSessionId","photoId",status,"isFavorite",note,"updatedAt")
  SELECT gen_random_uuid()::text,$1,"photoId",status,favorite,note,now() FROM merged
  WHERE status<>'UNDECIDED' OR favorite OR note<>''
  ON CONFLICT ("selectionSessionId","photoId") DO UPDATE SET status=EXCLUDED.status,
    "isFavorite"=EXCLUDED."isFavorite",note=EXCLUDED.note,"updatedAt"=now()
)
SELECT (SELECT count(*) FROM "PhotoSelection" s WHERE s."selectionSessionId"=$1 AND s.status='SELECTED'
AND NOT EXISTS (SELECT 1 FROM patches v WHERE v."photoId"=s."photoId"))
+ (SELECT count(*) FROM merged WHERE status='SELECTED')`, link.SessionID, payload).Scan(&count)
	if err != nil {
		return link, err
	}
	if err := link.checkQuota(count, false); err != nil {
		return link, err
	}
	if _, err := tx.Exec(ctx, `UPDATE "SelectionSession" SET revision=revision+1,"updatedAt"=now() WHERE id=$1`, link.SessionID); err != nil {
		return link, err
	}
	link.Revision++
	_, err = tx.Exec(ctx, `UPDATE "Project" SET status=CASE WHEN status='WAITING' THEN 'SELECTING' ELSE status END,"updatedAt"=now() WHERE id=$1`, link.ProjectID)
	return link, err
}

func (app *backend) gallerySubmit(response http.ResponseWriter, request *http.Request) error {
	var input struct{ Revision *int }
	if err := readJSON(response, request, &input, 4096); err != nil {
		return err
	}
	if input.Revision == nil || *input.Revision < 0 {
		return invalid("输入内容不符合要求")
	}
	return app.mutateSelection(response, request, *input.Revision, true, submitSelection)
}

func submitSelection(ctx context.Context, tx pgx.Tx, link galleryLink) (galleryLink, error) {
	var count int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM "PhotoSelection" WHERE "selectionSessionId"=$1 AND status='SELECTED'`, link.SessionID).Scan(&count); err != nil {
		return link, err
	}
	if err := link.checkQuota(count, true); err != nil {
		return link, err
	}
	var submissionID string
	err := tx.QueryRow(ctx, `
INSERT INTO "SelectionSubmission" (id,"projectId","selectionSessionId",version,snapshot)
VALUES (
  gen_random_uuid()::text,$1,$2,(SELECT COALESCE(max(version),0)+1 FROM "SelectionSubmission" WHERE "selectionSessionId"=$2),
  jsonb_build_object('clientName',$3::text,'projectName',$4::text,'selectionLimit',$5::int,'extraSelectionPrice',$6::int,'rows',
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'photoId',p.id,'filename',p."originalFilename",'stem',p."filenameStem",'group',g.name,
      'status',s.status,'isFavorite',s."isFavorite",'note',s.note
    ) ORDER BY p."originalFilename",p.id),'[]'::jsonb)
    FROM "PhotoSelection" s JOIN "Photo" p ON p.id=s."photoId"
    LEFT JOIN "AlbumGroup" g ON g.id=p."groupId" WHERE s."selectionSessionId"=$2)
  )
) RETURNING id`, link.ProjectID, link.SessionID, link.ClientName, link.ProjectName, link.Limit, link.Price).Scan(&submissionID)
	if err != nil {
		return link, err
	}
	if _, err := tx.Exec(ctx, `
INSERT INTO "RetouchTask" (id,"projectId","photoId","selectionSubmissionId","updatedAt")
SELECT gen_random_uuid()::text,$1,"photoId",$2,now()
FROM "PhotoSelection" WHERE "selectionSessionId"=$3 AND status='SELECTED'
ON CONFLICT ("selectionSubmissionId","photoId") DO NOTHING`, link.ProjectID, submissionID, link.SessionID); err != nil {
		return link, err
	}
	err = tx.QueryRow(ctx, `
UPDATE "SelectionSession" SET revision=revision+1,status='SUBMITTED',"submittedAt"=now(),"updatedAt"=now()
WHERE id=$1 RETURNING revision,status,"submittedAt"`, link.SessionID).Scan(&link.Revision, &link.Status, &link.SubmittedAt)
	if err != nil {
		return link, err
	}
	if _, err := tx.Exec(ctx, `
UPDATE "Project" p SET "updatedAt"=now(),status=CASE
  WHEN p.status IN ('WAITING','SELECTING') THEN CASE
    WHEN EXISTS (SELECT 1 FROM "SelectionSession" s JOIN "ShareLink" l ON l.id=s."shareLinkId"
      WHERE s."projectId"=p.id AND s.status='OPEN' AND l."revokedAt" IS NULL AND (l."expiresAt" IS NULL OR l."expiresAt">now()))
      THEN 'SELECTING'::"ProjectStatus"
    WHEN EXISTS (SELECT 1 FROM "RetouchTask" t WHERE t."projectId"=p.id AND t.status<>'DONE')
      THEN 'RETOUCHING'::"ProjectStatus"
    ELSE 'SUBMITTED'::"ProjectStatus" END
  WHEN p.status='COMPLETED' AND $2>0 THEN 'RETOUCHING'::"ProjectStatus"
  ELSE p.status END
WHERE p.id=$1`, link.ProjectID, count); err != nil {
		return link, err
	}
	_, err = tx.Exec(ctx, `
INSERT INTO "ActivityLog" (id,"projectId",action,"resourceType","resourceId")
VALUES (gen_random_uuid()::text,$1,'SUBMIT_SELECTION','selection',$2)`, link.ProjectID, link.SessionID)
	return link, err
}
