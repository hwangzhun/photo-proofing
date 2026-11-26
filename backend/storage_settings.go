package main

import (
	"context"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/jackc/pgx/v5"
)

var regionPattern = regexp.MustCompile(`^[a-z]{2,4}-[a-z0-9-]{2,35}$`)
var bucketPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
var appIDPattern = regexp.MustCompile(`-\d{5,}$`)
var credentialPattern = regexp.MustCompile(`^[\x21-\x7e]{0,256}$`)

func (app *backend) configureStorage(response http.ResponseWriter, request *http.Request, user adminUser) error {
	var input struct {
		Action, Provider, Region, Bucket, Endpoint string
		storageCredentials
	}
	if err := readJSON(response, request, &input, 8192); err != nil {
		return err
	}
	if !validChoice(input.Action, "test", "save") || !validChoice(input.Provider, "LOCAL", "ALIYUN", "QINIU", "TENCENT") {
		return invalid("输入内容不符合要求")
	}
	ctx := request.Context()
	target := app.storage
	location := storageConfig{OwnerID: user.ID, Provider: input.Provider, Region: strings.TrimSpace(input.Region), Bucket: strings.TrimSpace(input.Bucket)}
	cloud := input.Provider != "LOCAL"
	var encrypted, previous string
	if cloud {
		input.AccessKeyID = strings.TrimSpace(input.AccessKeyID)
		input.SecretAccessKey = strings.TrimSpace(input.SecretAccessKey)
		if !regionPattern.MatchString(location.Region) || !bucketPattern.MatchString(location.Bucket) ||
			!credentialPattern.MatchString(input.AccessKeyID) || !credentialPattern.MatchString(input.SecretAccessKey) {
			return invalid("输入内容不符合要求")
		}
		if input.Provider == "TENCENT" && !appIDPattern.MatchString(location.Bucket) {
			return invalid("腾讯云桶名需包含 APPID，例如 studio-photos-1250000000")
		}
		endpoint := strings.TrimSpace(input.Endpoint)
		if endpoint != "" {
			location.Endpoint = &endpoint
		}
		cred := input.storageCredentials
		if (cred.AccessKeyID == "") != (cred.SecretAccessKey == "") {
			return invalid("请同时填写访问密钥 ID 和密钥")
		}
		var err error
		if cred.AccessKeyID == "" {
			err = app.db.QueryRow(ctx, `SELECT credentials FROM "StorageConfig" WHERE "ownerId"=$1 AND provider=$2 AND region=$3 AND bucket=$4`,
				user.ID, location.Provider, location.Region, location.Bucket).Scan(&previous)
			if errors.Is(err, pgx.ErrNoRows) {
				return invalid("请填写云存储访问密钥")
			}
			if err != nil {
				return err
			}
			cred, err = app.decryptCredentials(location, previous)
			if err != nil {
				return err
			}
		} else if input.Action == "save" {
			encrypted, err = app.encryptCredentials(location, cred)
			if err != nil {
				return err
			}
		}
		target, err = cloudStorage(location, cred)
		if err != nil {
			return invalid("请选择服务器已授权的 OSS 自定义域名")
		}
	}
	if err := app.checkStorage(ctx, target, cloud); err != nil {
		var expected apiError
		if errors.As(err, &expected) {
			return expected
		}
		return apiError{status: 422, message: "无法连接存储，请检查网络、地域、桶名和访问权限"}
	}
	if input.Action == "save" {
		err := pgx.BeginFunc(ctx, app.db, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT id FROM "User" WHERE id=$1 FOR UPDATE`, user.ID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE "StorageConfig" SET active=false WHERE "ownerId"=$1 AND active`, user.ID); err != nil {
				return err
			}
			if !cloud {
				return nil
			}
			if encrypted != "" {
				_, err := tx.Exec(ctx, `INSERT INTO "StorageConfig" (id,"ownerId",provider,region,bucket,endpoint,credentials,active)
VALUES (gen_random_uuid()::text,$1,$2,$3,$4,$5,$6,true)
ON CONFLICT ("ownerId",provider,region,bucket) DO UPDATE SET endpoint=EXCLUDED.endpoint,credentials=EXCLUDED.credentials,active=true`,
					user.ID, location.Provider, location.Region, location.Bucket, location.Endpoint, encrypted)
				return err
			}
			updated, err := tx.Exec(ctx, `UPDATE "StorageConfig" SET endpoint=$5,active=true WHERE "ownerId"=$1 AND provider=$2 AND region=$3 AND bucket=$4 AND credentials=$6`,
				user.ID, location.Provider, location.Region, location.Bucket, location.Endpoint, previous)
			if err != nil {
				return err
			}
			if updated.RowsAffected() != 1 {
				return apiError{status: 409, message: "存储密钥已更新，请重新测试后保存"}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	jsonResponse(response, 200, map[string]bool{"ok": true})
	return nil
}

func headerContains(header, value string) bool {
	for entry := range strings.SplitSeq(header, ",") {
		if strings.EqualFold(strings.TrimSpace(entry), value) {
			return true
		}
	}
	return false
}

func anonymousStorageDenied(result *http.Response, qiniu bool) bool {
	if result.StatusCode == http.StatusUnauthorized || result.StatusCode == http.StatusForbidden {
		return true
	}
	if !qiniu || result.StatusCode != http.StatusBadRequest {
		return false
	}
	var failure struct {
		XMLName xml.Name `xml:"Error"`
		Code    string   `xml:"Code"`
	}
	return xml.NewDecoder(io.LimitReader(result.Body, 8192)).Decode(&failure) == nil && failure.Code == "NotSupportAnonymous"
}

func (app *backend) checkStorage(requestContext context.Context, target storageTarget, cloud bool) (failure error) {
	ctx, cancel := context.WithTimeout(requestContext, 12*time.Second)
	defer cancel()
	key := "connection-tests/" + hex.EncodeToString(randBytes(16)) + ".txt"
	const text = "photo-proofing storage test"
	contentType := "text/plain"
	input := &s3.PutObjectInput{Bucket: &target.Bucket, Key: &key, Body: strings.NewReader(text), ContentType: &contentType, ContentLength: aws.Int64(int64(len(text)))}
	attempted := false
	defer func() {
		if !attempted {
			return
		}
		cleanup, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		deleted, err := target.Client.DeleteObjects(cleanup, &s3.DeleteObjectsInput{
			Bucket: &target.Bucket, Delete: &types.Delete{Objects: []types.ObjectIdentifier{{Key: &key}}, Quiet: aws.Bool(true)},
		})
		if err != nil || len(deleted.Errors) > 0 {
			failure = apiError{status: 422, message: "存储测试清理失败，请检查删除权限和连接"}
		}
	}()
	if !cloud {
		attempted = true
		if _, err := target.Client.PutObject(ctx, input); err != nil {
			return err
		}
		result, err := target.Client.GetObject(ctx, &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key})
		if err != nil {
			return err
		}
		defer result.Body.Close()
		data, err := io.ReadAll(io.LimitReader(result.Body, 1024))
		if err != nil {
			return err
		}
		if string(data) != text {
			return apiError{status: 422, message: "服务器存储读取失败"}
		}
		return nil
	}
	testing, err := target.Browser.PresignPutObject(ctx, input, s3.WithPresignExpires(time.Minute))
	if err != nil {
		return err
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("unexpected storage redirect") }}
	call := func(method, address string, body io.Reader, headers map[string]string) (*http.Response, error) {
		request, err := http.NewRequestWithContext(ctx, method, address, body)
		if err != nil {
			return nil, err
		}
		for name, value := range headers {
			request.Header.Set(name, value)
		}
		return client.Do(request)
	}
	allowedOrigin := func(result *http.Response) bool {
		return validChoice(result.Header.Get("Access-Control-Allow-Origin"), app.origin, "*")
	}
	preflight, err := call("OPTIONS", testing.URL, nil, map[string]string{
		"Origin": app.origin, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "content-type",
	})
	if err != nil {
		return err
	}
	preflight.Body.Close()
	if preflight.StatusCode < 200 || preflight.StatusCode >= 300 || !allowedOrigin(preflight) || !headerContains(preflight.Header.Get("Access-Control-Allow-Methods"), "PUT") ||
		!headerContains(preflight.Header.Get("Access-Control-Allow-Headers"), "Content-Type") && !headerContains(preflight.Header.Get("Access-Control-Allow-Headers"), "*") {
		return apiError{status: 422, message: "云存储 CORS 未允许本站的 PUT 请求和 Content-Type 请求头"}
	}
	unsigned, err := url.Parse(testing.URL)
	if err != nil {
		return err
	}
	unsigned.RawQuery = ""
	deny := func(method, action string, body io.Reader) error {
		result, err := call(method, unsigned.String(), body, map[string]string{"Content-Type": contentType})
		if err != nil {
			return err
		}
		defer result.Body.Close()
		if anonymousStorageDenied(result, strings.HasSuffix(unsigned.Hostname(), ".qiniucs.com")) {
			return nil
		}
		if result.StatusCode >= 200 && result.StatusCode < 300 {
			return apiError{status: 422, message: "云存储允许匿名" + action + "，请将存储桶设为私有读写"}
		}
		return apiError{status: 422, message: "无法确认云存储已关闭匿名" + action + "，请检查桶权限和访问域名"}
	}
	attempted = true
	if err := deny("PUT", "写入", strings.NewReader(text)); err != nil {
		return err
	}
	uploaded, err := call("PUT", testing.URL, strings.NewReader(text), map[string]string{"Origin": app.origin, "Content-Type": contentType})
	if err != nil {
		return err
	}
	uploaded.Body.Close()
	if uploaded.StatusCode < 200 || uploaded.StatusCode >= 300 {
		return apiError{status: 422, message: "云存储写入失败，请检查密钥、地域及桶权限"}
	}
	exposes := uploaded.Header.Get("Access-Control-Expose-Headers")
	if !allowedOrigin(uploaded) || uploaded.Header.Get("ETag") == "" || !headerContains(exposes, "ETag") && !headerContains(exposes, "*") {
		return apiError{status: 422, message: "请在云存储 CORS 规则中公开 ETag，以支持分片上传"}
	}
	get, err := target.Browser.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key}, s3.WithPresignExpires(time.Minute))
	if err != nil {
		return err
	}
	downloaded, err := call("GET", get.URL, nil, nil)
	if err != nil {
		return err
	}
	data, err := io.ReadAll(io.LimitReader(downloaded.Body, 1024))
	downloaded.Body.Close()
	if err != nil || downloaded.StatusCode < 200 || downloaded.StatusCode >= 300 || string(data) != text {
		return apiError{status: 422, message: "云存储签名读取失败，请检查桶权限和域名"}
	}
	return deny("GET", "读取", nil)
}
