package main

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestAnonymousStorageDenied(t *testing.T) {
	for _, test := range []struct {
		name   string
		status int
		body   string
		qiniu  bool
		want   bool
	}{
		{"unauthorized", 401, "", false, true},
		{"forbidden", 403, "", false, true},
		{"qiniu signature required", 400, `<Error><Code>NotSupportAnonymous</Code></Error>`, true, true},
		{"other provider", 400, `<Error><Code>NotSupportAnonymous</Code></Error>`, false, false},
		{"missing bucket", 400, `<Error><Code>NoSuchBucket</Code></Error>`, true, false},
		{"malformed XML", 400, `<Error><Code>NotSupportAnonymous`, true, false},
		{"wrong root", 400, `<Other><Code>NotSupportAnonymous</Code></Other>`, true, false},
		{"anonymous success", 200, `<Error><Code>NotSupportAnonymous</Code></Error>`, true, false},
		{"server failure", 500, `<Error><Code>NotSupportAnonymous</Code></Error>`, true, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			result := &http.Response{StatusCode: test.status, Body: io.NopCloser(strings.NewReader(test.body))}
			defer result.Body.Close()
			if got := anonymousStorageDenied(result, test.qiniu); got != test.want {
				t.Fatalf("got %v, want %v", got, test.want)
			}
		})
	}
}

func TestLegacyStorageCredentials(t *testing.T) {
	app := backend{secret: "only-for-legacy-credential-compatibility-fixture"}
	location := storageConfig{
		OwnerID: "legacy-owner", Provider: "ALIYUN", Region: "cn-hangzhou", Bucket: "proofing-private-fixture",
	}
	const legacyEnvelope = "b967b8dd5c62b9285a73ab775f74be3066a0802ee230e3be4519e969fcd90c5ace40729778159fe06729a15af06c18f9b2870afe8d7daab4c28c5568f3153aea88bc7b827765370bdf2961e6e7f4cfcc685f991c58727b96a2720346c2af4edf4e00d9c3fd8056"
	creds, err := app.decryptCredentials(location, legacyEnvelope)
	if err != nil || creds != (storageCredentials{AccessKeyID: "synthetic-ak", SecretAccessKey: "synthetic-sk"}) {
		t.Fatalf("legacy credentials did not decrypt: %v", err)
	}
	location.Bucket = "other-private-fixture"
	if _, err := app.decryptCredentials(location, legacyEnvelope); err == nil {
		t.Fatal("legacy credentials decrypted for a different bucket")
	}
}
