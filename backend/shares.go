package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (app *backend) shareCipher() (cipher.AEAD, error) {
	block, err := aes.NewCipher(app.legacyKey("proofing-share-storage"))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (app *backend) encryptShare(token string) (string, error) {
	algorithm, err := app.shareCipher()
	if err != nil {
		return "", err
	}
	nonce := randBytes(algorithm.NonceSize())
	return base64.RawURLEncoding.EncodeToString(algorithm.Seal(nonce, nonce, []byte(token), nil)), nil
}

func (app *backend) decryptShare(stored string) (string, error) {
	algorithm, err := app.shareCipher()
	if err != nil {
		return "", err
	}
	ciphertext, err := base64.RawURLEncoding.DecodeString(stored)
	if err != nil || len(ciphertext) < algorithm.NonceSize()+algorithm.Overhead() {
		return "", errors.New("invalid share token envelope")
	}
	token, err := algorithm.Open(nil, ciphertext[:algorithm.NonceSize()], ciphertext[algorithm.NonceSize():], nil)
	return string(token), err
}

type adminOperation func(http.ResponseWriter, *http.Request, adminUser) error

func (app *backend) requireAdmin(handler adminOperation) operation {
	return func(response http.ResponseWriter, request *http.Request) error {
		user, _, err := app.admin(request)
		if errors.Is(err, pgx.ErrNoRows) {
			return apiError{status: http.StatusUnauthorized, message: "请登录摄影师后台"}
		}
		if err != nil {
			return err
		}
		return handler(response, request, user)
	}
}

func requireProject(ctx context.Context, query queryer, projectID, ownerID string, lock bool) error {
	sql := `SELECT id FROM "Project" WHERE id=$1 AND "ownerId"=$2`
	if lock {
		sql += " FOR UPDATE"
	}
	var id string
	err := query.QueryRow(ctx, sql, projectID, ownerID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return apiError{status: http.StatusNotFound, message: "项目不存在"}
	}
	return err
}

func (app *backend) listShares(response http.ResponseWriter, request *http.Request, user adminUser) error {
	ctx := request.Context()
	projectID := request.PathValue("id")
	if err := requireProject(ctx, app.db, projectID, user.ID, false); err != nil {
		return err
	}
	rows, err := app.db.Query(ctx, `
SELECT l.id,l."passwordHash" IS NOT NULL,l."expiresAt",l."revokedAt",l."createdAt",l."encryptedToken",
  CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id',s.id,'name',s."clientName",'status',s.status,'submittedAt',s."submittedAt" AT TIME ZONE 'UTC',
    'selected',(SELECT count(*) FROM "PhotoSelection" p WHERE p."selectionSessionId"=s.id AND p.status='SELECTED')) END
FROM "ShareLink" l LEFT JOIN "SelectionSession" s ON s."shareLinkId"=l.id
JOIN "Project" p ON p.id=l."projectId"
WHERE l."projectId"=$1 AND p."ownerId"=$2 ORDER BY l."createdAt" DESC`, projectID, user.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	links := make([]map[string]any, 0)
	for rows.Next() {
		var id, ciphertext string
		var password bool
		var expiry, revoked, created *time.Time
		var session json.RawMessage
		if err := rows.Scan(&id, &password, &expiry, &revoked, &created, &ciphertext, &session); err != nil {
			return err
		}
		var address *string
		if revoked == nil && (expiry == nil || expiry.After(time.Now())) {
			token, err := app.decryptShare(ciphertext)
			if err != nil {
				return err
			}
			value := app.origin + "/gallery/" + token
			address = &value
		}
		links = append(links, map[string]any{"id": id, "hasPassword": password, "expiresAt": expiry,
			"revokedAt": revoked, "createdAt": created, "url": address, "session": session})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, links)
	return nil
}

func (app *backend) manageShare(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct {
		Action, ID, ClientName, Password string
		ExpiresAt                        *time.Time
	}
	if err := readJSON(response, request, &input, 8192); err != nil {
		return err
	}
	ctx := request.Context()
	projectID := request.PathValue("id")
	if err := requireProject(ctx, app.db, projectID, user.ID, false); err != nil {
		return err
	}
	input.ClientName = strings.TrimSpace(input.ClientName)
	if !validChoice(input.Action, "create", "revoke", "reopen") ||
		(input.Action != "create" && !uuidPattern.MatchString(input.ID)) ||
		textLength(input.ClientName) > 120 || strings.ContainsRune(input.ClientName, 0) ||
		textLength(input.Password) > 128 {
		return invalid("输入内容不符合要求")
	}
	var token, encrypted string
	var passwordHash *string
	if input.Action == "create" {
		if input.ExpiresAt != nil {
			if !input.ExpiresAt.After(time.Now()) {
				return invalid("链接有效期必须晚于当前时间")
			}
			utc := input.ExpiresAt.UTC()
			input.ExpiresAt = &utc
		}
		token = base64.RawURLEncoding.EncodeToString(randBytes(32))
		var err error
		encrypted, err = app.encryptShare(token)
		if err != nil {
			return err
		}
		if input.Password != "" {
			if err := app.acquirePasswordSlot(ctx); err != nil {
				return err
			}
			hash, err := hashPassword(input.Password)
			<-app.passwordSlots
			if err != nil {
				return err
			}
			passwordHash = &hash
		}
	}
	id := input.ID
	err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
		if err := requireProject(ctx, tx, projectID, user.ID, true); err != nil {
			return err
		}
		var status, clientName string
		var deadline *time.Time
		if err := tx.QueryRow(ctx, `SELECT status,"clientName","selectionDeadline" FROM "Project" WHERE id=$1`, projectID).Scan(&status, &clientName, &deadline); err != nil {
			return err
		}
		action := "CREATE_SHARE"
		if input.Action == "create" {
			if status == "ARCHIVED" {
				return apiError{status: http.StatusConflict, message: "已归档项目不能创建链接"}
			}
			digest := sha256.Sum256([]byte(token))
			if err := tx.QueryRow(ctx, `
INSERT INTO "ShareLink" (id,"projectId","tokenHash","encryptedToken","passwordHash","expiresAt")
VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5) RETURNING id`, projectID, hex.EncodeToString(digest[:]), encrypted, passwordHash, input.ExpiresAt).Scan(&id); err != nil {
				return err
			}
			if input.ClientName != "" {
				clientName = input.ClientName
			}
			if _, err := tx.Exec(ctx, `
INSERT INTO "SelectionSession" (id,"projectId","shareLinkId","clientName","updatedAt")
VALUES (gen_random_uuid()::text,$1,$2,$3,now())`, projectID, id, clientName); err != nil {
				return err
			}
			if status == "DRAFT" {
				if _, err := tx.Exec(ctx, `UPDATE "Project" SET status='WAITING',"updatedAt"=now() WHERE id=$1`, projectID); err != nil {
					return err
				}
			}
		} else {
			var sessionID, sessionStatus *string
			var expiry, revoked *time.Time
			err := tx.QueryRow(ctx, `
SELECT s.id,s.status,l."expiresAt",l."revokedAt" FROM "ShareLink" l
LEFT JOIN "SelectionSession" s ON s."shareLinkId"=l.id WHERE l.id=$1 AND l."projectId"=$2`, id, projectID).
				Scan(&sessionID, &sessionStatus, &expiry, &revoked)
			if errors.Is(err, pgx.ErrNoRows) {
				return apiError{status: http.StatusNotFound, message: "分享链接不存在"}
			}
			if err != nil {
				return err
			}
			if input.Action == "reopen" {
				action = "REOPEN_SELECTION"
				if sessionID == nil || sessionStatus == nil || *sessionStatus != "SUBMITTED" || status == "ARCHIVED" ||
					revoked != nil || (expiry != nil && !expiry.After(time.Now())) {
					return apiError{status: http.StatusConflict, message: "此选片会话无法重新开放"}
				}
				if deadline != nil && !deadline.After(time.Now()) {
					return apiError{status: http.StatusConflict, message: "请先更新项目选片截止时间"}
				}
				if _, err := tx.Exec(ctx, `
UPDATE "SelectionSession" SET status='OPEN',"submittedAt"=NULL,revision=revision+1,"updatedAt"=now() WHERE id=$1`, *sessionID); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE "Project" SET status='SELECTING',"updatedAt"=now() WHERE id=$1`, projectID); err != nil {
					return err
				}
			} else {
				action = "REVOKE_SHARE"
				if _, err := tx.Exec(ctx, `UPDATE "ShareLink" SET "revokedAt"=COALESCE("revokedAt",now()) WHERE id=$1`, id); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `
UPDATE "Project" p SET "updatedAt"=now(),status=CASE
  WHEN EXISTS (SELECT 1 FROM "RetouchTask" t WHERE t."projectId"=p.id AND t.status<>'DONE') THEN 'RETOUCHING'::"ProjectStatus"
  WHEN EXISTS (SELECT 1 FROM "SelectionSubmission" s WHERE s."projectId"=p.id) THEN 'SUBMITTED'::"ProjectStatus"
  ELSE 'DRAFT'::"ProjectStatus" END
WHERE p.id=$1 AND p.status IN ('WAITING','SELECTING')
AND NOT EXISTS (SELECT 1 FROM "SelectionSession" s JOIN "ShareLink" l ON l.id=s."shareLinkId"
  WHERE s."projectId"=p.id AND s.status='OPEN' AND l."revokedAt" IS NULL AND (l."expiresAt" IS NULL OR l."expiresAt">now()))`, projectID); err != nil {
					return err
				}
			}
		}
		_, err := tx.Exec(ctx, `
INSERT INTO "ActivityLog" (id,"actorId","projectId",action,"resourceType","resourceId")
VALUES (gen_random_uuid()::text,$1,$2,$3,'share',$4)`, user.ID, projectID, action, id)
		return err
	})
	if err != nil {
		return err
	}
	if input.Action == "create" {
		jsonResponse(response, http.StatusOK, map[string]string{"id": id, "url": app.origin + "/gallery/" + token})
	} else {
		jsonResponse(response, http.StatusOK, map[string]bool{"ok": true})
	}
	return nil
}
