package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSourceIPTrustBoundary(t *testing.T) {
	for _, example := range []struct {
		name, peer, header, want string
		trusted                  []string
	}{
		{"direct spoof", "192.0.2.1:1234", "198.51.100.1", "192.0.2.1", nil},
		{"untrusted proxy", "192.0.2.1:1234", "198.51.100.1", "192.0.2.1", []string{"192.0.2.2"}},
		{"trusted address", "192.0.2.1:1234", "198.51.100.1", "198.51.100.1", []string{"192.0.2.1"}},
		{"trusted subnet", "192.0.2.1:1234", "198.51.100.1", "198.51.100.1", []string{"192.0.2.0/24"}},
		{"spoofed chain", "192.0.2.1:1234", "198.51.100.1, 203.0.113.1", "192.0.2.1", []string{"192.0.2.1"}},
		{"invalid forwarded", "192.0.2.1:1234", "not-an-ip", "192.0.2.1", []string{"192.0.2.1"}},
		{"ipv6", "[::1]:1234", "2001:db8::1", "2001:db8::1", []string{"::1/128"}},
		{"trusted dns", "127.0.0.1:1234", "198.51.100.1", "198.51.100.1", []string{"localhost"}},
	} {
		t.Run(example.name, func(t *testing.T) {
			app := backend{trustedProxies: example.trusted}
			request := httptest.NewRequest("POST", "/", nil)
			request.RemoteAddr = example.peer
			request.Header.Set("X-Forwarded-For", example.header)
			if got := app.sourceIP(request); got != example.want {
				t.Fatalf("source IP = %s, want %s", got, example.want)
			}
		})
	}
}

func TestSetupTokenConfiguration(t *testing.T) {
	for _, value := range []string{"", "placeholder", strings.Repeat("a", 63), strings.Repeat("z", 64), strings.Repeat("a", 64)} {
		t.Setenv("SETUP_TOKEN_HASH", value)
		_, configured := setupTokenHash()
		if configured != (value == strings.Repeat("a", 64)) {
			t.Fatalf("unexpected configuration result for length %d", len(value))
		}
	}
}

func TestPasswordWaitIsBounded(t *testing.T) {
	app := backend{passwordSlots: make(chan struct{}, 1)}
	app.passwordSlots <- struct{}{}
	started := time.Now()
	err := app.acquirePasswordSlot(t.Context())
	if failure, ok := err.(apiError); !ok || failure.status != 503 || time.Since(started) > 3*time.Second {
		t.Fatalf("unexpected wait result: %v", err)
	}
}

func TestAdminValidationAndCookies(t *testing.T) {
	for _, example := range []struct {
		email, name, password string
		valid                 bool
	}{
		{"admin@example.test", "摄影师", "a long password!", true},
		{"invalid", "摄影师", "a long password!", false},
		{"admin@example.test", "", "a long password!", false},
		{"admin@example.test", strings.Repeat("名", 101), "a long password!", false},
		{"admin@example.test", "摄影师", strings.Repeat("p", 14), false},
		{"admin@example.test", "摄影师", strings.Repeat("p", 128), true},
		{"admin@example.test", "摄影师", strings.Repeat("p", 129), false},
	} {
		if err := validateAdmin(example.email, example.name, example.password); (err == nil) != example.valid {
			t.Fatalf("validation result = %v, want valid=%t", err, example.valid)
		}
	}
	for _, secure := range []bool{false, true} {
		app := backend{secure: secure}
		response := httptest.NewRecorder()
		app.setSessionCookie(response, "token", 60)
		cookie := response.Result().Cookies()[0]
		if cookie.Secure != secure || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" || cookie.Domain != "" {
			t.Fatal("incorrect cookie security attributes")
		}
	}
}

func setupTestDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("PROOFING_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set PROOFING_TEST_DATABASE_URL to an isolated database")
	}
	root, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	schema := "setup_test_" + hex.EncodeToString(randBytes(8))
	identifier := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(t.Context(), "CREATE SCHEMA "+identifier); err != nil {
		root.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if _, err := root.Exec(ctx, "DROP SCHEMA "+identifier+" CASCADE"); err != nil {
			t.Errorf("clean isolated schema: %v", err)
		}
		root.Close()
	})
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	database, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	migrations, err := migrationsFrom("../prisma/migrations")
	if err != nil {
		t.Fatal(err)
	}
	if err := pgx.BeginFunc(t.Context(), database, func(tx pgx.Tx) error {
		return applyApplicationMigrations(t.Context(), tx, migrations)
	}); err != nil {
		t.Fatal(err)
	}
	return database
}

func TestSetupAndLoginWithPostgres(t *testing.T) {
	database := setupTestDatabase(t)
	token := strings.Repeat("a", 64)
	digest := sha256.Sum256([]byte(token))
	t.Setenv("SETUP_TOKEN_HASH", hex.EncodeToString(digest[:]))
	app := backend{db: database, origin: "https://example.test", secure: true, passwordSlots: make(chan struct{}, 2)}
	handler := app.routes()
	password := "A secure password 123!"
	email := "admin@example.test"
	input := map[string]string{"token": token, "email": email, "name": "摄影师", "password": password}
	call := func(method, path, body, ip, origin, contentType string, cookie *http.Cookie) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, path, strings.NewReader(body))
		request.RemoteAddr = ip + ":1234"
		request.Header.Set("Origin", origin)
		request.Header.Set("Content-Type", contentType)
		request.Header.Set("X-Forwarded-For", "203.0.113.99")
		if cookie != nil {
			request.AddCookie(cookie)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	request := func(path string, input map[string]string, ip string) *httptest.ResponseRecorder {
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		return call("POST", path, string(body), ip, app.origin, "application/json", nil)
	}
	exec := func(sql string) {
		t.Helper()
		if _, err := database.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
	clearLimits := func() { exec(`DELETE FROM "GalleryRateLimit"`) }
	assertEmpty := func() {
		t.Helper()
		var count int
		if err := database.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM "User")+(SELECT count(*) FROM "Account")+(SELECT count(*) FROM "WorkspaceSettings")`).Scan(&count); err != nil || count != 0 {
			t.Fatalf("registration not atomic: count=%d, error=%v", count, err)
		}
	}
	t.Run("status and invalid setup requests", func(t *testing.T) {
		status := call("GET", "/api/auth/setup-status", "", "192.0.2.1", "", "", nil)
		if status.Code != 200 || !strings.Contains(status.Body.String(), `"initialized":false`) || !strings.Contains(status.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("unexpected status: %d %s", status.Code, status.Body)
		}
		for _, example := range []struct {
			body, origin, contentType string
			want                      int
		}{
			{`{}`, "https://evil.test", "application/json", 403},
			{`{}`, app.origin, "text/plain", 415},
			{`{"token":"wrong"}`, app.origin, "application/json", 403},
			{`{}`, app.origin, "application/json", 403},
			{`{"password":"` + strings.Repeat("x", 5000) + `"}`, app.origin, "application/json", 413},
			{`{"token":"` + token + `","email":"bad","name":"摄影师","password":"` + password + `"}`, app.origin, "application/json", 400},
			{`{"token":"` + token + `","email":"admin@example.test","name":"摄影师","password":"short"}`, app.origin, "application/json", 400},
		} {
			clearLimits()
			response := call("POST", "/api/auth/setup", example.body, "192.0.2.1", example.origin, example.contentType, nil)
			if response.Code != example.want || len(response.Result().Cookies()) != 0 {
				t.Fatalf("invalid request status=%d, want %d: %s", response.Code, example.want, response.Body)
			}
		}
		clearLimits()
		t.Setenv("SETUP_TOKEN_HASH", "")
		if response := request("/api/auth/setup", input, "192.0.2.1"); response.Code != 503 {
			t.Fatalf("missing token configuration: %d", response.Code)
		}
		assertEmpty()
	})
	t.Run("setup IP and global limits", func(t *testing.T) {
		clearLimits()
		for attempt := range 6 {
			response := request("/api/auth/setup", map[string]string{}, "192.0.2.1")
			if attempt == 5 && (response.Code != 429 || response.Header().Get("Retry-After") != "900") {
				t.Fatalf("IP limit: %d", response.Code)
			}
		}
		clearLimits()
		for attempt := range 31 {
			response := request("/api/auth/setup", map[string]string{}, fmt.Sprintf("192.0.2.%d", attempt+1))
			if attempt == 30 && response.Code != 429 {
				t.Fatalf("global limit: %d", response.Code)
			}
		}
		assertEmpty()
	})
	t.Run("transaction rollback", func(t *testing.T) {
		clearLimits()
		exec(`ALTER TABLE "WorkspaceSettings" ADD CONSTRAINT reject_setup CHECK (false)`)
		response := request("/api/auth/setup", input, "192.0.2.1")
		if response.Code != 500 || strings.Contains(response.Body.String(), "reject_setup") {
			t.Fatalf("rollback response leaked details or succeeded: %d %s", response.Code, response.Body)
		}
		assertEmpty()
		exec(`ALTER TABLE "WorkspaceSettings" DROP CONSTRAINT reject_setup`)
	})
	t.Run("concurrent browser and CLI initialization", func(t *testing.T) {
		clearLimits()
		results := make(chan int, 3)
		for range 2 {
			go func() { results <- request("/api/auth/setup", input, "192.0.2.1").Code }()
		}
		go func() {
			err := createAdmin(t.Context(), database, []string{email, "摄影师"}, strings.NewReader(password))
			if err == nil {
				results <- 201
			} else if failure, ok := err.(apiError); ok {
				results <- failure.status
			} else {
				results <- 500
			}
		}()
		statuses := make(map[int]int)
		for range 3 {
			statuses[<-results]++
		}
		if statuses[201] != 1 || statuses[409] != 2 {
			t.Fatalf("concurrent initialization: %v", statuses)
		}
		var count int
		if err := database.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM "User")+(SELECT count(*) FROM "Account")+(SELECT count(*) FROM "WorkspaceSettings")`).Scan(&count); err != nil || count != 3 {
			t.Fatalf("unexpected initialization records: %d, %v", count, err)
		}
		if response := request("/api/auth/setup", input, "192.0.2.1"); response.Code != 409 || len(response.Result().Cookies()) != 0 {
			t.Fatalf("reinitialization: %d", response.Code)
		}
	})
	t.Run("login authorization throttling and logout", func(t *testing.T) {
		clearLimits()
		credentials := map[string]string{"email": email, "password": password}
		response := request("/api/auth/sign-in/email", credentials, "192.0.2.1")
		cookies := response.Result().Cookies()
		if response.Code != 200 || len(cookies) != 1 {
			t.Fatalf("login: %d %s", response.Code, response.Body)
		}
		cookie := cookies[0]
		if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.Path != "/" || !strings.HasPrefix(cookie.Name, "__Host-") {
			t.Fatal("insecure session cookie")
		}
		var stored string
		if err := database.QueryRow(t.Context(), `SELECT token FROM "Session" LIMIT 1`).Scan(&stored); err != nil || stored == cookie.Value || stored != sessionDigest(cookie.Value) {
			t.Fatal("session token was not stored as a digest")
		}
		for _, path := range []string{"/api/projects", "/api/settings"} {
			if denied := call("GET", path, "", "192.0.2.1", "", "", nil); denied.Code != 401 {
				t.Fatalf("unauthorized %s: %d", path, denied.Code)
			}
		}
		if session := call("GET", "/api/auth/get-session", "", "192.0.2.1", "", "", cookie); !strings.Contains(session.Body.String(), email) {
			t.Fatalf("session not authorized: %s", session.Body)
		}
		if result := call("POST", "/api/auth/sign-out", "{}", "192.0.2.1", app.origin, "application/json", cookie); result.Code != 200 {
			t.Fatalf("logout: %d", result.Code)
		}
		if session := call("GET", "/api/auth/get-session", "", "192.0.2.1", "", "", cookie); strings.TrimSpace(session.Body.String()) != "null" {
			t.Fatal("session still usable after logout")
		}
		clearLimits()
		var bodies []string
		for _, address := range []string{email, "missing@example.test"} {
			bad := request("/api/auth/sign-in/email", map[string]string{"email": address, "password": "wrong password"}, "192.0.2.1")
			if bad.Code != 401 {
				t.Fatalf("wrong login: %d", bad.Code)
			}
			bodies = append(bodies, bad.Body.String())
		}
		if bodies[0] != bodies[1] {
			t.Fatal("account existence leaked")
		}
		clearLimits()
		for attempt := range 9 {
			result := request("/api/auth/sign-in/email", map[string]string{"email": fmt.Sprintf("unknown%d@example.test", attempt)}, "192.0.2.1")
			if attempt == 8 && result.Code != 429 {
				t.Fatalf("login IP limit: %d", result.Code)
			}
		}
		for _, address := range []string{email, "missing@example.test"} {
			clearLimits()
			for attempt := range 11 {
				result := request("/api/auth/sign-in/email", map[string]string{"email": " " + strings.ToUpper(address) + " ", "password": "wrong"}, fmt.Sprintf("192.0.2.%d", attempt+1))
				if attempt < 10 && result.Code != 401 || attempt == 10 && result.Code != 429 {
					t.Fatalf("email limit attempt %d: %d", attempt, result.Code)
				}
			}
		}
		exec(`UPDATE "GalleryRateLimit" SET "expiresAt"=now()-interval '1 second'`)
		if result := request("/api/auth/sign-in/email", credentials, "192.0.2.1"); result.Code != 200 {
			t.Fatalf("temporary limit did not expire: %d", result.Code)
		}
	})
}
