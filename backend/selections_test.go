package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestSelectionHTTPWithPostgres(t *testing.T) {
	databaseURL := os.Getenv("PROOFING_TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("set PROOFING_TEST_DATABASE_URL to an isolated, migrated database")
	}
	ctx := t.Context()
	database, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(database.Close)
	connection, err := database.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Release()

	var ownerID, projectID, linkID, sessionID string
	if err := connection.QueryRow(ctx, `
INSERT INTO "User" (id,name,email,"updatedAt") VALUES (gen_random_uuid()::text,'Go test',gen_random_uuid()::text||'@example.test',now())
RETURNING id`).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, err := database.Exec(ctx, `DELETE FROM "ActivityLog" WHERE "projectId"=$1`, projectID)
		if err == nil {
			_, err = database.Exec(ctx, `DELETE FROM "User" WHERE id=$1`, ownerID)
		}
		if err != nil {
			t.Errorf("clean fixture: %v", err)
		}
	})
	if err := connection.QueryRow(ctx, `
INSERT INTO "Project" (id,"ownerId",name,"clientName",status,"selectionLimit","updatedAt")
VALUES (gen_random_uuid()::text,$1,'项目','客户','WAITING',1,now()) RETURNING id`, ownerID).Scan(&projectID); err != nil {
		t.Fatal(err)
	}
	photoIDs := make([]string, 2)
	for index := range photoIDs {
		if err := connection.QueryRow(ctx, `
INSERT INTO "Photo" (id,"projectId","originalFilename","filenameStem",extension,"contentType","storageKey","processingStatus","fileSize","updatedAt")
VALUES (gen_random_uuid()::text,$1,$2||'.jpg',$2,'jpg','image/jpeg',gen_random_uuid()::text,'READY',1,now())
RETURNING id`, projectID, fmt.Sprintf("照片 %d", index)).Scan(&photoIDs[index]); err != nil {
			t.Fatal(err)
		}
	}
	token := base64.RawURLEncoding.EncodeToString(randBytes(32))
	if err := connection.QueryRow(ctx, `
INSERT INTO "ShareLink" (id,"projectId","tokenHash","encryptedToken")
VALUES (gen_random_uuid()::text,$1,encode(sha256(convert_to($2,'UTF8')),'hex'),'fixture') RETURNING id`,
		projectID, token).Scan(&linkID); err != nil {
		t.Fatal(err)
	}
	if err := connection.QueryRow(ctx, `
INSERT INTO "SelectionSession" (id,"projectId","shareLinkId","clientName","updatedAt")
VALUES (gen_random_uuid()::text,$1,$2,'客户',now()) RETURNING id`, projectID, linkID).Scan(&sessionID); err != nil {
		t.Fatal(err)
	}

	app := backend{db: database, origin: "https://example.test", secure: true, secret: strings.Repeat("x", 32)}
	handler := app.routes()
	call := func(method, action, payload string, cookie *http.Cookie) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, "/api/gallery/"+token+action, strings.NewReader(payload))
		request.Header.Set("Origin", app.origin)
		if cookie != nil {
			request.AddCookie(cookie)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	if response := call("GET", "", "", nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("summary without cookie: %d", response.Code)
	}
	response := call("POST", "/session", "{}", nil)
	cookies := response.Result().Cookies()
	if response.Code != http.StatusOK || len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure {
		t.Fatalf("create gallery session: %d", response.Code)
	}
	cookie := cookies[0]
	responses := make(chan *httptest.ResponseRecorder, len(photoIDs))
	for _, photoID := range photoIDs {
		go func() {
			responses <- call("POST", "/selections", fmt.Sprintf(
				`{"revision":0,"changes":[{"photoId":%q,"status":"SELECTED","note":"保留备注"}]}`, photoID), cookie)
		}()
	}
	statuses := make(map[int]int)
	for range photoIDs {
		result := <-responses
		statuses[result.Code]++
		if result.Code != http.StatusOK && result.Code != http.StatusConflict {
			t.Errorf("unexpected save result: %d %s", result.Code, result.Body)
		}
	}
	if statuses[http.StatusOK] != 1 || statuses[http.StatusConflict] != 1 {
		t.Fatalf("competing selections: %v", statuses)
	}
	for range 2 {
		response := call("POST", "/submit", `{"revision":1}`, cookie)
		if response.Code != http.StatusOK {
			t.Fatalf("submit response: %d %s", response.Code, response.Body)
		}
	}
	var submissions, tasks int
	var snapshot json.RawMessage
	err = connection.QueryRow(ctx, `
SELECT (SELECT count(*) FROM "SelectionSubmission" WHERE "selectionSessionId"=$1),
       (SELECT count(*) FROM "RetouchTask" WHERE "projectId"=$2),
       (SELECT snapshot FROM "SelectionSubmission" WHERE "selectionSessionId"=$1 LIMIT 1)`,
		sessionID, projectID).Scan(&submissions, &tasks, &snapshot)
	if err != nil || submissions != 1 || tasks != 1 || !strings.Contains(string(snapshot), "保留备注") {
		t.Fatalf("unexpected submission: %d snapshots, %d tasks, %v; %s", submissions, tasks, err, snapshot)
	}
	if _, err := connection.Exec(ctx, `UPDATE "ShareLink" SET "revokedAt"=now() WHERE id=$1`, linkID); err != nil {
		t.Fatal(err)
	}
	if response := call("GET", "/selections", "", cookie); response.Code != http.StatusNotFound {
		t.Fatalf("revoked link returned %d", response.Code)
	}
}
