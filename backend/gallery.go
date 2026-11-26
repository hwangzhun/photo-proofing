package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

type gallerySettings struct {
	Favorite  bool `json:"favorite"`
	Maybe     bool `json:"maybe"`
	Reject    bool `json:"reject"`
	Note      bool `json:"note"`
	Filename  bool `json:"filename"`
	Download  bool `json:"download"`
	Watermark bool `json:"watermark"`
}

func defaultGallerySettings() gallerySettings {
	return gallerySettings{Favorite: true, Maybe: true, Reject: true, Note: true, Filename: true}
}

type galleryLink struct {
	ID, ProjectID, SessionID, ProjectName, ClientName, ProjectStatus, Status string
	PasswordHash                                                             *string
	ExpiresAt, Deadline, SubmittedAt                                         *time.Time
	Revision, Limit, Price                                                   int
	Exact, ExtraAllowed                                                      bool
	Settings                                                                 gallerySettings
}

func findGallery(ctx context.Context, query queryer, token string) (galleryLink, error) {
	var link galleryLink
	missing := apiError{status: http.StatusNotFound, message: "此选片链接已失效"}
	if decoded, err := base64.RawURLEncoding.Strict().DecodeString(token); len(token) != 43 || len(decoded) != 32 || err != nil {
		return link, missing
	}
	digest := sha256.Sum256([]byte(token))
	var settings json.RawMessage
	err := query.QueryRow(ctx, `
SELECT l.id,p.id,s.id,p.name,s."clientName",p.status,s.status,l."passwordHash",l."expiresAt",
       p."selectionDeadline",s."submittedAt",s.revision,p."selectionLimit",p."extraSelectionPrice",
       p."requireExactCount",p."allowExtraSelection",p.settings
FROM "ShareLink" l
JOIN "Project" p ON p.id=l."projectId"
JOIN "SelectionSession" s ON s."shareLinkId"=l.id AND s."projectId"=p.id
WHERE l."tokenHash"=$1 AND l."revokedAt" IS NULL
  AND (l."expiresAt" IS NULL OR l."expiresAt">now()) AND p.status NOT IN ('DRAFT','ARCHIVED')`, hex.EncodeToString(digest[:])).Scan(
		&link.ID, &link.ProjectID, &link.SessionID, &link.ProjectName, &link.ClientName, &link.ProjectStatus, &link.Status,
		&link.PasswordHash, &link.ExpiresAt, &link.Deadline, &link.SubmittedAt, &link.Revision, &link.Limit, &link.Price,
		&link.Exact, &link.ExtraAllowed, &settings,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return link, missing
	}
	if err != nil {
		return link, err
	}
	link.Settings = defaultGallerySettings()
	return link, json.Unmarshal(settings, &link.Settings)
}

func legacyMAC(key []byte, message string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(message))
	return mac.Sum(nil)
}

func (app *backend) legacyKey(purpose string) []byte {
	return legacyMAC([]byte(app.secret), purpose)
}

func galleryCookieName(link galleryLink) string {
	return "proofing_" + strings.ReplaceAll(link.ID, "-", "")
}

func (app *backend) requireGallery(request *http.Request, link galleryLink) error {
	cookie, err := request.Cookie(galleryCookieName(link))
	if err == nil && app.validGalleryCookie(cookie.Value, link, time.Now()) {
		return nil
	}
	return apiError{status: http.StatusUnauthorized, message: "请先验证相册访问权限"}
}

func (app *backend) validGalleryCookie(value string, link galleryLink, now time.Time) bool {
	if len(value) > 180 {
		return false
	}
	parts := strings.Split(value, ".")
	if len(parts) != 4 || parts[0] != link.ID || parts[1] != link.SessionID || len(parts[2]) != 10 {
		return false
	}
	expiry, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || expiry <= now.Unix() || parts[2] != strconv.FormatInt(expiry, 10) {
		return false
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[3])
	return err == nil && hmac.Equal(signature, legacyMAC(app.legacyKey("proofing-share-session"), strings.Join(parts[:3], ".")))
}

func (app *backend) gallerySession(response http.ResponseWriter, request *http.Request) error {
	ctx := request.Context()
	link, err := findGallery(ctx, app.db, request.PathValue("token"))
	if err != nil {
		return err
	}
	var input struct{ Password string }
	if err := readJSON(response, request, &input, 4096); err != nil {
		return err
	}
	if textLength(input.Password) > 128 {
		return invalid("输入内容不符合要求")
	}
	if link.PasswordHash != nil {
		ip := app.sourceIP(request)
		for _, rate := range []struct {
			key   string
			limit int
		}{{"ip:" + ip, 30}, {"link:" + link.ID + ":" + ip, 8}} {
			var attempts int
			key := hex.EncodeToString(legacyMAC(app.legacyKey("proofing-rate-limit"), rate.key))
			if err := app.recordAttempt(ctx, key, 900, &attempts); err != nil {
				return err
			}
			if attempts > rate.limit {
				return apiError{status: http.StatusTooManyRequests, message: "尝试次数过多，请稍后重试"}
			}
		}
		if err := app.acquirePasswordSlot(ctx); err != nil {
			return err
		}
		valid, err := verifyPassword(input.Password, *link.PasswordHash)
		<-app.passwordSlots
		if err != nil {
			return err
		}
		if !valid {
			return apiError{status: http.StatusForbidden, message: "访问密码不正确"}
		}
	}
	now := time.Now()
	expires := now.Add(sessionLifetime).Unix()
	if link.ExpiresAt != nil {
		expires = min(expires, link.ExpiresAt.Unix())
	}
	message := link.ID + "." + link.SessionID + "." + strconv.FormatInt(expires, 10)
	token := message + "." + base64.RawURLEncoding.EncodeToString(legacyMAC(app.legacyKey("proofing-share-session"), message))
	http.SetCookie(response, &http.Cookie{
		Name: galleryCookieName(link), Value: token, MaxAge: max(1, int(expires-now.Unix())),
		Path: "/", HttpOnly: true, Secure: app.secure, SameSite: http.SameSiteLaxMode,
	})
	jsonResponse(response, http.StatusOK, map[string]bool{"ok": true})
	return nil
}
