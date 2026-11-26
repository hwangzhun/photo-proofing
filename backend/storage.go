package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	smithyendpoints "github.com/aws/smithy-go/endpoints"
	"golang.org/x/crypto/chacha20poly1305"
)

type storageCredentials struct {
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
}

type storageConfig struct {
	OwnerID, Provider, Region, Bucket string
	Endpoint                          *string
}

type storageTarget struct {
	Bucket  string
	Client  *s3.Client
	Browser *s3.PresignClient
}

var scopedKey = regexp.MustCompile(`^storage/([0-9a-f-]{36})/(.+)$`)

func splitObjectKey(key string) (id string, physicalKey string) {
	if match := scopedKey.FindStringSubmatch(key); match != nil {
		return match[1], match[2]
	}
	return "", key
}

func storageClient(configuration aws.Config, endpoint string, pathStyle, customBucket bool) *s3.Client {
	configuration.RequestChecksumCalculation = aws.RequestChecksumCalculationWhenRequired
	configuration.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	return s3.NewFromConfig(configuration, func(options *s3.Options) {
		options.UsePathStyle = pathStyle
		if endpoint != "" {
			options.BaseEndpoint = aws.String(endpoint)
		}
		if customBucket {
			options.EndpointResolverV2 = customBucketResolver{endpoint: endpoint}
		}
	})
}

type customBucketResolver struct{ endpoint string }

func (resolver customBucketResolver) ResolveEndpoint(ctx context.Context, params s3.EndpointParameters) (smithyendpoints.Endpoint, error) {
	host, err := url.Parse(resolver.endpoint)
	if err != nil {
		return smithyendpoints.Endpoint{}, err
	}
	params.Bucket = aws.String("photo-proofing")
	result, err := s3.NewDefaultEndpointResolverV2().ResolveEndpoint(ctx, params)
	if err == nil {
		result.URI.Host = host.Host
	}
	return result, err
}

func loadDefaultStorage(ctx context.Context) (storageTarget, error) {
	bucket := env("S3_BUCKET", "photo-proofing")
	options := []func(*config.LoadOptions) error{config.WithRegion(env("S3_REGION", "us-east-1"))}
	access, secret := env("S3_ACCESS_KEY_ID", ""), env("S3_SECRET_ACCESS_KEY", "")
	if access != "" || secret != "" {
		if access == "" || secret == "" {
			return storageTarget{}, errors.New("incomplete default storage credentials")
		}
		options = append(options, config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(access, secret, "")))
	}
	configuration, err := config.LoadDefaultConfig(ctx, options...)
	if err != nil {
		return storageTarget{}, err
	}
	endpoint := env("S3_ENDPOINT", "")
	browserEndpoint := env("S3_PUBLIC_ENDPOINT", endpoint)
	pathStyle := env("S3_FORCE_PATH_STYLE", "false") == "true"
	client := storageClient(configuration, endpoint, pathStyle, false)
	browser := client
	if browserEndpoint != endpoint {
		browser = storageClient(configuration, browserEndpoint, pathStyle, false)
	}
	return storageTarget{Bucket: bucket, Client: client, Browser: s3.NewPresignClient(browser)}, nil
}

func (app *backend) decryptCredentials(location storageConfig, ciphertext string) (storageCredentials, error) {
	var result storageCredentials
	key := app.credentialKey(location)
	cipher, err := chacha20poly1305.NewX(key[:])
	if err != nil {
		return result, err
	}
	bytes, err := hex.DecodeString(ciphertext)
	if err != nil || len(bytes) < cipher.NonceSize()+cipher.Overhead() {
		return result, errors.New("invalid storage credential envelope")
	}
	plaintext, err := cipher.Open(nil, bytes[:cipher.NonceSize()], bytes[cipher.NonceSize():], nil)
	if err != nil {
		return result, err
	}
	if err := json.Unmarshal(plaintext, &result); err != nil {
		return result, err
	}
	if result.AccessKeyID == "" || result.SecretAccessKey == "" {
		return result, errors.New("incomplete cloud storage credentials")
	}
	return result, nil
}

func (app *backend) credentialKey(location storageConfig) [32]byte {
	identity, _ := json.Marshal([]string{"proofing-object-storage", location.OwnerID, location.Provider, location.Region, location.Bucket})
	return sha256.Sum256([]byte(hex.EncodeToString(app.legacyKey(string(identity)))))
}

func (app *backend) encryptCredentials(location storageConfig, credentials storageCredentials) (string, error) {
	key := app.credentialKey(location)
	algorithm, err := chacha20poly1305.NewX(key[:])
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(credentials)
	if err != nil {
		return "", err
	}
	nonce := randBytes(algorithm.NonceSize())
	return hex.EncodeToString(algorithm.Seal(nonce, nonce, data, nil)), nil
}

var storageRegion = regexp.MustCompile(`^[a-z0-9-]+$`)

func cloudStorage(location storageConfig, access storageCredentials) (storageTarget, error) {
	if !storageRegion.MatchString(location.Region) {
		return storageTarget{}, errors.New("invalid cloud storage region")
	}
	var endpoint string
	switch location.Provider {
	case "ALIYUN":
		endpoint = "https://s3.oss-" + location.Region + ".aliyuncs.com"
	case "QINIU":
		endpoint = "https://s3." + location.Region + ".qiniucs.com"
	case "TENCENT":
		endpoint = "https://cos." + location.Region + ".myqcloud.com"
	default:
		return storageTarget{}, errors.New("unknown storage provider")
	}
	customBucket := location.Endpoint != nil && *location.Endpoint != ""
	if customBucket {
		approved := false
		for entry := range strings.SplitSeq(env("OSS_CUSTOM_ENDPOINTS", ""), ",") {
			if strings.TrimRight(strings.TrimSpace(entry), "/") == *location.Endpoint {
				approved = true
				break
			}
		}
		parsed, err := url.Parse(*location.Endpoint)
		if !approved || location.Provider != "ALIYUN" || err != nil || parsed.Scheme != "https" ||
			parsed.Host == "" || parsed.User != nil || parsed.Path != "" || parsed.RawQuery != "" || parsed.Fragment != "" {
			return storageTarget{}, errors.New("unapproved cloud storage endpoint")
		}
		endpoint = *location.Endpoint
	}
	configuration := aws.Config{
		Region:           location.Region,
		Credentials:      credentials.NewStaticCredentialsProvider(access.AccessKeyID, access.SecretAccessKey, ""),
		RetryMaxAttempts: 2,
		HTTPClient:       &http.Client{Timeout: 120 * time.Second},
	}
	client := storageClient(configuration, endpoint, location.Provider == "QINIU", customBucket)
	return storageTarget{Bucket: location.Bucket, Client: client, Browser: s3.NewPresignClient(client)}, nil
}

func (app *backend) resolveStorage(ctx context.Context, id string) (storageTarget, error) {
	if id == "" {
		return app.storage, nil
	}
	var location storageConfig
	var ciphertext string
	err := app.db.QueryRow(ctx, `SELECT "ownerId",provider,region,bucket,endpoint,credentials FROM "StorageConfig" WHERE id=$1`, id).
		Scan(&location.OwnerID, &location.Provider, &location.Region, &location.Bucket, &location.Endpoint, &ciphertext)
	if err != nil {
		return storageTarget{}, err
	}
	credentials, err := app.decryptCredentials(location, ciphertext)
	if err != nil {
		return storageTarget{}, err
	}
	return cloudStorage(location, credentials)
}

func (app *backend) signImage(ctx context.Context, targets map[string]storageTarget, storedKey, filename string) (string, error) {
	id, key := splitObjectKey(storedKey)
	target, exists := targets[id]
	if !exists {
		var err error
		target, err = app.resolveStorage(ctx, id)
		if err != nil {
			return "", err
		}
		targets[id] = target
	}
	input := &s3.GetObjectInput{Bucket: &target.Bucket, Key: &key}
	if filename != "" {
		encoded := strings.ReplaceAll(url.QueryEscape(filename), "+", "%20")
		input.ResponseContentDisposition = aws.String("attachment; filename*=UTF-8''" + encoded)
	}
	result, err := target.Browser.PresignGetObject(ctx, input, s3.WithPresignExpires(180*time.Second))
	if err != nil {
		return "", err
	}
	return result.URL, nil
}
