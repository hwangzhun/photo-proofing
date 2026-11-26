package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLegacyPasswordCompatibility(t *testing.T) {
	const hash = "301a94de9342da49f9e853bc11038531:2614e2f1b7324301f7a4de4173189b13e6c7d98b75833ea37fcb9fe9189d5379bb5d2a60fef268f7de11a7a3fa6b2b4939d8333dc3ca2584f02f7b18430d5c6c"
	for _, test := range []struct {
		password string
		want     bool
	}{
		{"摄影工作室ＡBC12345!", true},
		{"摄影工作室ABC12345!", true},
		{"摄影工作室ABC12345?", false},
	} {
		matches, err := verifyPassword(test.password, hash)
		if err != nil || matches != test.want {
			t.Fatalf("legacy password verification returned %t, %v", matches, err)
		}
	}
}

func TestInvalidOriginCannotCreateSession(t *testing.T) {
	app := backend{origin: "https://proofing.example.com"}
	request := httptest.NewRequest(http.MethodPost, "/api/auth/sign-in/email", strings.NewReader("{}"))
	request.Header.Set("Origin", "https://other.example.com")
	response := httptest.NewRecorder()
	app.routes().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || len(response.Result().Cookies()) != 0 {
		t.Fatalf("cross-origin sign-in returned status %d and cookies %v", response.Code, response.Result().Cookies())
	}
}
