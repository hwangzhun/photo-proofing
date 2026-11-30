package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/mail"
	"net/netip"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/scrypt"
	"golang.org/x/text/unicode/norm"
)

const sessionLifetime = 7 * 24 * time.Hour

type adminUser struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	Email         string    `json:"email"`
	EmailVerified bool      `json:"emailVerified"`
	Image         *string   `json:"image"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type adminSession struct {
	ID        string    `json:"id"`
	UserID    string    `json:"userId"`
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	IPAddress *string   `json:"ipAddress"`
	UserAgent *string   `json:"userAgent"`
}

func passwordKey(password, salt string) ([]byte, error) {
	return scrypt.Key([]byte(norm.NFKC.String(password)), []byte(salt), 16384, 16, 1, 64)
}

func hashPassword(password string) (string, error) {
	salt := hex.EncodeToString(randBytes(16))
	key, err := passwordKey(password, salt)
	if err != nil {
		return "", err
	}
	return salt + ":" + hex.EncodeToString(key), nil
}

func randBytes(length int) []byte {
	value := make([]byte, length)
	rand.Read(value)
	return value
}

func verifyPassword(password, stored string) (bool, error) {
	salt, hash, valid := strings.Cut(stored, ":")
	if !valid || len(salt) != 32 || len(hash) != 128 {
		return false, nil
	}
	if _, err := hex.DecodeString(salt); err != nil {
		return false, nil
	}
	expected, err := hex.DecodeString(hash)
	if err != nil {
		return false, nil
	}
	key, err := passwordKey(password, salt)
	return subtle.ConstantTimeCompare(key, expected) == 1, err
}

func sessionDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return "go:" + hex.EncodeToString(sum[:])
}

func (app *backend) cookieName() string {
	if app.secure {
		return "__Host-proofing-admin"
	}
	return "proofing-admin"
}

func (app *backend) setSessionCookie(response http.ResponseWriter, token string, maxAge int) {
	http.SetCookie(response, &http.Cookie{
		Name: app.cookieName(), Value: token, MaxAge: maxAge,
		Path: "/", HttpOnly: true, Secure: app.secure, SameSite: http.SameSiteLaxMode,
	})
}

func (app *backend) adminToken(request *http.Request) string {
	cookie, err := request.Cookie(app.cookieName())
	if err != nil || len(cookie.Value) != 43 {
		return ""
	}
	if _, err := base64.RawURLEncoding.Strict().DecodeString(cookie.Value); err != nil {
		return ""
	}
	return cookie.Value
}

func (app *backend) admin(request *http.Request) (adminUser, adminSession, error) {
	var user adminUser
	var session adminSession
	token := app.adminToken(request)
	if token == "" {
		return user, session, pgx.ErrNoRows
	}
	err := app.db.QueryRow(request.Context(), `
SELECT u.id, u.name, u.email, u."emailVerified", u.image, u."createdAt", u."updatedAt",
       s.id, s."userId", s."expiresAt", s."createdAt", s."updatedAt", s."ipAddress", s."userAgent"
FROM "Session" s JOIN "User" u ON u.id=s."userId"
WHERE s.token=$1 AND s."expiresAt">now()`, sessionDigest(token)).Scan(
		&user.ID, &user.Name, &user.Email, &user.EmailVerified, &user.Image, &user.CreatedAt, &user.UpdatedAt,
		&session.ID, &session.UserID, &session.ExpiresAt, &session.CreatedAt, &session.UpdatedAt, &session.IPAddress, &session.UserAgent,
	)
	return user, session, err
}

func (app *backend) getSession(response http.ResponseWriter, request *http.Request) error {
	user, session, err := app.admin(request)
	if errors.Is(err, pgx.ErrNoRows) {
		jsonResponse(response, http.StatusOK, nil)
		return nil
	}
	if err != nil {
		return err
	}
	jsonResponse(response, http.StatusOK, map[string]any{"user": user, "session": session})
	return nil
}

func (app *backend) sourceIP(request *http.Request) string {
	host, _, _ := net.SplitHostPort(request.RemoteAddr)
	peer, err := netip.ParseAddr(host)
	if err != nil {
		return "unknown"
	}
	peer = peer.Unmap()
	for _, trusted := range app.trustedProxies {
		matched := false
		if prefix, err := netip.ParsePrefix(trusted); err == nil {
			matched = prefix.Contains(peer)
		} else if address, err := netip.ParseAddr(trusted); err == nil {
			matched = address.Unmap() == peer
		} else {
			ctx, cancel := context.WithTimeout(request.Context(), 500*time.Millisecond)
			addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", trusted)
			cancel()
			if err == nil {
				for _, address := range addresses {
					matched = matched || address.Unmap() == peer
				}
			}
		}
		if matched {
			if address, err := netip.ParseAddr(strings.TrimSpace(request.Header.Get("X-Forwarded-For"))); err == nil {
				return address.Unmap().String()
			}
			break
		}
	}
	return peer.String()
}

func (app *backend) signIn(response http.ResponseWriter, request *http.Request) error {
	var input struct {
		Email      string
		Password   string
		RememberMe *bool
	}
	if err := readJSON(response, request, &input, 4096); err != nil {
		return err
	}
	ctx := request.Context()
	ip := app.sourceIP(request)
	if err := app.authLimit(ctx, response, "admin-sign-in:"+ip, 60, 8); err != nil {
		return err
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if err := app.authLimit(ctx, response, "admin-sign-in-email:"+email, 900, 10); err != nil {
		return err
	}
	rejected := apiError{http.StatusUnauthorized, "邮箱或密码不正确", "INVALID_EMAIL_OR_PASSWORD"}
	if length := textLength(input.Password); length == 0 || length > 128 {
		return rejected
	}
	var user adminUser
	var stored string
	err := app.db.QueryRow(ctx, `
SELECT u.id,u.name,u.email,u."emailVerified",u.image,u."createdAt",u."updatedAt",a.password
FROM "User" u JOIN "Account" a ON a."userId"=u.id
WHERE u.email=$1 AND a."providerId"='credential' AND a.password IS NOT NULL`,
		email).Scan(
		&user.ID, &user.Name, &user.Email, &user.EmailVerified, &user.Image, &user.CreatedAt, &user.UpdatedAt, &stored)
	missing := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !missing {
		return err
	}
	if missing {
		stored = strings.Repeat("0", 32) + ":" + strings.Repeat("0", 128)
	}
	if err := app.acquirePasswordSlot(ctx); err != nil {
		return err
	}
	valid, err := verifyPassword(input.Password, stored)
	<-app.passwordSlots
	if err != nil {
		return err
	}
	if !valid || missing {
		return rejected
	}
	token := base64.RawURLEncoding.EncodeToString(randBytes(32))
	expiry := time.Now().UTC().Add(sessionLifetime)
	agent := request.UserAgent()
	if len(agent) > 512 {
		agent = ""
	}
	_, err = app.db.Exec(ctx, `INSERT INTO "Session"
		(id,token,"userId","expiresAt","createdAt","updatedAt","ipAddress","userAgent")
		VALUES (gen_random_uuid()::text,$1,$2,$3,now(),now(),$4,$5)`,
		sessionDigest(token), user.ID, expiry, ip, agent)
	if err != nil {
		return err
	}
	maxAge := int(sessionLifetime.Seconds())
	if input.RememberMe != nil && !*input.RememberMe {
		maxAge = 0
	}
	app.setSessionCookie(response, token, maxAge)
	jsonResponse(response, http.StatusOK, map[string]any{"user": user, "redirect": false})
	return nil
}

func (app *backend) recordAttempt(ctx context.Context, key string, seconds int, attempts *int) error {
	return app.db.QueryRow(ctx, `
INSERT INTO "GalleryRateLimit" ("key","count","expiresAt")
VALUES ($1,1,now()+make_interval(secs=>$2))
ON CONFLICT ("key") DO UPDATE SET
  "count"=CASE WHEN "GalleryRateLimit"."expiresAt"<=now() THEN 1 ELSE "GalleryRateLimit"."count"+1 END,
  "expiresAt"=CASE WHEN "GalleryRateLimit"."expiresAt"<=now() THEN EXCLUDED."expiresAt" ELSE "GalleryRateLimit"."expiresAt" END
RETURNING "count"`, key, float64(seconds)).Scan(attempts)
}

func (app *backend) signOut(response http.ResponseWriter, request *http.Request) error {
	if token := app.adminToken(request); token != "" {
		if _, err := app.db.Exec(request.Context(), `DELETE FROM "Session" WHERE token=$1`, sessionDigest(token)); err != nil {
			return err
		}
	}
	app.setSessionCookie(response, "", -1)
	jsonResponse(response, http.StatusOK, map[string]bool{"success": true})
	return nil
}

func textLength(value string) int {
	return len(utf16.Encode([]rune(value)))
}

func createAdmin(ctx context.Context, database *pgxpool.Pool, args []string, input io.Reader) error {
	if len(args) == 0 || len(args) > 2 {
		return errors.New("usage: proofing admin:create EMAIL [NAME]")
	}
	email := strings.ToLower(strings.TrimSpace(args[0]))
	name := "摄影师"
	if len(args) == 2 {
		name = strings.TrimSpace(args[1])
	}
	data, err := io.ReadAll(io.LimitReader(input, 2049))
	if err != nil {
		return errors.New("无法读取管理员密码")
	}
	password := strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r")
	if len(data) > 2048 {
		return errors.New("密码最多 128 个字符")
	}
	if err := validateAdmin(email, name, password); err != nil {
		return err
	}
	hash, err := hashPassword(password)
	if err != nil {
		return err
	}
	err = insertAdmin(ctx, database, email, name, hash)
	if err == nil {
		fmt.Println("已创建管理员。")
	}
	return err
}

func validateAdmin(email, name, password string) error {
	address, err := mail.ParseAddress(email)
	if err != nil || address.Address != email || len(email) > 254 {
		return invalid("邮箱地址无效")
	}
	if name == "" || textLength(name) > 100 {
		return invalid("管理员名称须为 1 至 100 个字符")
	}
	if password == "" {
		return invalid("请输入密码")
	}
	if textLength(password) > 128 {
		return invalid("密码最多 128 个字符")
	}
	return nil
}

func insertAdmin(ctx context.Context, database *pgxpool.Pool, email, name, hash string) error {
	return pgx.BeginFunc(ctx, database, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(1397624151)"); err != nil {
			return err
		}
		var initialized bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM "User")`).Scan(&initialized); err != nil {
			return err
		}
		if initialized {
			return apiError{http.StatusConflict, "工作室管理员已初始化，请登录", "ALREADY_INITIALIZED"}
		}
		var id string
		if err := tx.QueryRow(ctx, `INSERT INTO "User" (id,email,name,"emailVerified","updatedAt")
VALUES (gen_random_uuid()::text,$1,$2,true,now()) RETURNING id`, email, name).Scan(&id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO "Account" (id,"accountId","providerId","userId",password,"updatedAt")
VALUES (gen_random_uuid()::text,$1,'credential',$1,$2,now())`, id, hash); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO "WorkspaceSettings" (id,"ownerId","updatedAt")
VALUES (gen_random_uuid()::text,$1,now())`, id)
		return err
	})
}
