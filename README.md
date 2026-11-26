# Photo Proofing 在线摄影选片

摄影师创建项目并上传照片，客户通过专属链接选择精修、收藏和留下文字备注。确认后的选片保存为历史版本，可导出文件名、Excel 和 ZIP 修图任务包。实际修图仍在摄影师的本地软件中完成。

- [产品开发文档](开发文档.md)
- [架构说明](ARCHITECTURE.md)
- [实施与验收记录](PROGRESS.md)
- [Git、版本与 Docker Hub 发布](RELEASE.md)
- [版本记录](CHANGELOG.md)

## 使用流程

1. 登录后台，在「项目管理」创建项目，填写精修额度及截止时间。
2. 在「照片管理」批量上传 JPG、PNG 或 WebP。等待 Worker 生成缩略图和预览图，可以设置分组、封面及推荐照片。
3. 在项目概览创建客户分享链接，按需填写密码及有效期。各链接保存独立的选片记录。
4. 客户在手机或电脑浏览器选片。确认提交后，摄影师可在「客户选片」查看结果、复制文件名、导出表格或生成 ZIP。需要客户继续修改时，在分享链接处重新开放。
5. 客户确认提交后，系统自动为已选精修照片创建任务。在「修图任务」管理状态和内部备注。升级前的历史提交可在项目的「客户选片」选择版本，再点「补建修图任务」。

## 使用 Docker Compose

Windows 安装 Docker Desktop，使用 WSL 2 后端和 Linux 容器。Linux 安装 Docker Engine 及 Compose v2 插件，确保当前帐户可运行 Docker。用 `docker compose version` 验证安装。以下终端命令使用 Bash，可在 Linux 或 Windows WSL 2 中执行。

```sh
cp .env.example .env
chmod 600 .env
```

写入独立随机的 `BETTER_AUTH_SECRET`、数据库密码和对象存储凭证，并保持 `DATABASE_URL` 和 `POSTGRES_PASSWORD` 一致。数据库地址填写 `db:5432`。可用 `openssl rand -hex 32` 生成随机值。数据库密码包含 URL 保留字符时，须在 `DATABASE_URL` 中编码。示例配置通过 `COMPOSE_FILE` 默认启用保存在服务器数据卷的 SeaweedFS。

### 使用外部 S3 兼容存储

如果部署默认存储使用外部 S3，将 `COMPOSE_FILE` 改为 `docker-compose.yml`。先创建私有桶，给应用身份授予桶内的读取、上传、删除和分片操作权限。将服务端入口配置为 `S3_ENDPOINT`，将浏览器可解析的入口配置为 `S3_PUBLIC_ENDPOINT`，并根据站点入口配置 `CADDY_SITE`。两个存储端点必须指向同一桶。浏览器端 URL 会参与签名，反向代理须保留请求 Host。使用 Amazon S3 默认区域端点时可将这两个变量留空并指定 `S3_REGION`。

```sh
docker compose build app
docker compose up -d
docker compose ps -a
```

### 使用自带的 SeaweedFS

```sh
cp docker/storage-identity.example.json docker/storage-identity.json
chmod 600 docker/storage-identity.json
```

将身份文件中的两个凭证替换成与 `.env` 一致的值。身份文件也可通过 `S3_IDENTITY_FILE` 指向私有路径。本机 HTTP 验收可使用以下配置，其余环境变量保留在 `.env` 中。

```dotenv
DATABASE_URL=postgresql://photo:此处填写与POSTGRES_PASSWORD对应的密码@db:5432/photo
APP_URL=http://localhost:3080
BETTER_AUTH_URL=http://localhost:3080
CADDY_SITE=http://localhost
HTTP_BIND=127.0.0.1:3080
HTTPS_BIND=127.0.0.1:3443
S3_ENDPOINT=http://object-storage:8333
S3_PUBLIC_ENDPOINT=http://localhost:8333
S3_CADDY_SITE=http://localhost:8333
S3_BIND=127.0.0.1:8333
S3_FORCE_PATH_STYLE=true
```

```sh
docker compose -f docker-compose.yml -f docker-compose.storage.yml build app
docker compose -f docker-compose.yml -f docker-compose.storage.yml up -d
docker compose -f docker-compose.yml -f docker-compose.storage.yml ps -a
```

应用镜像同时包含前端、Go API 和 Worker，Compose 只启动一个 `app` 应用容器。入口先核对 Prisma 迁移账本、应用缺失的 SQL 并安装 River 迁移，成功后启动三个服务进程。统一健康检查覆盖页面、API、数据库和 Worker 心跳；迁移失败或任一服务进程退出都会使容器退出。数据库、Caddy 和对象存储保留独立服务及数据卷。Docker Hub 拉取部署见 [发布说明](RELEASE.md)。

### 初始化管理员

首次启动前，在可信本机终端生成一次性安装码及其摘要（需要 Node.js）：

```sh
node --input-type=module -e 'import { randomBytes, createHash } from "node:crypto"; const token = randomBytes(32).toString("hex"); console.log("一次性安装码（保存后仅在初始化网页输入）：" + token); console.log("SETUP_TOKEN_HASH=" + createHash("sha256").update(token).digest("hex"));'
```

将输出的 `SETUP_TOKEN_HASH=...` 写入 `.env`，原始安装码保存在部署者的密码管理器中，不写入代码、URL 或日志。启动服务后访问站点，登录页会跳转 `/setup`，输入安装码、管理员名称、邮箱和两次密码。新密码须为 15 至 128 个字符，支持粘贴和密码管理器。成功后回到登录页，不自动登录。

已有管理员时，网页和命令行都不能再创建账号。数据库状态是关闭初始化入口的依据；保留安装码摘要或重启均不会重新开放。成功后移除 `.env` 中的 `SETUP_TOKEN_HASH`，执行 `docker compose up -d app` 重建应用容器配置。未配置有效摘要时，页面提示部署者配置，禁止提交；后端或数据库故障时显示重试提示。

公网首次初始化与日常登录均须使用 HTTPS；HTTP 仅用于本机回环地址开发。安装码只防止首次账号被抢注，不能替代 HTTPS。初始化限制每 IP 每 15 分钟 5 次、全实例每 15 分钟 30 次；登录限制每 IP 每分钟 8 次、每邮箱每 15 分钟 10 次，超限按 `Retry-After` 等待，不永久锁定账号。

运维备用方式：建库及迁移后也可执行一次命令行初始化，密码规则和互斥锁与网页相同。命令从标准输入读取密码。

```bash
read -rsp '首次管理员密码 ' proofing_admin_password
printf '\n'
printf '%s' "$proofing_admin_password" | docker compose exec -T app proofing admin:create admin@example.com 摄影师
unset proofing_admin_password
```

启用 SeaweedFS 时，给上面的 `docker compose` 命令添加与启动时相同的 `-f` 参数。

### 域名与 HTTPS

将工作台域名解析到 Caddy，放行 TCP 80 和 443。将 `CADDY_SITE` 填为域名，将 `APP_URL` 与 `BETTER_AUTH_URL` 填为同一 HTTPS 入口。使用内置桶时，可将独立存储域名也指向 Caddy，设置 `S3_CADDY_SITE=storage.example.com` 和 `S3_PUBLIC_ENDPOINT=https://storage.example.com`。应用和存储入口均应使用 HTTPS，浏览器才能在 HTTPS 页面内上传和读取签名对象。改动对象存储浏览器入口时重新构建镜像，使内容安全策略与签名地址一致。保留 Caddy 的数据卷以保存证书。

### S3 CORS

对外部 S3 桶配置 CORS，允许网站实际 Origin。工作台和客户相册使用同一 Origin。SeaweedFS 随附配置从 `APP_URL` 设置允许的来源。

```json
{
  "CORSRules": [
    {
      "AllowedOrigins": ["https://proofing.example.com"],
      "AllowedMethods": ["GET", "HEAD", "PUT"],
      "AllowedHeaders": ["*"],
      "ExposeHeaders": [
        "ETag",
        "Content-Length",
        "Content-Type",
        "Accept-Ranges"
      ],
      "MaxAgeSeconds": 300
    }
  ]
}
```

### 在后台配置云存储

在云服务控制台将桶或空间设为私有，去除桶策略及已有对象上的匿名读写授权。为应用凭证授予桶内对象读取、上传、删除和分片操作权限。浏览器通过可访问的 HTTPS 存储端点使用短期签名上传和读取。CORS 配置浏览器跨域请求，访问权限由存储服务校验。

打开「系统设置 → 对象存储」，选择服务，填写地域代码、桶名和访问密钥。点击「测试连接」检查签名读写、测试对象的匿名读写拒绝、CORS 和测试对象清理。点击「保存存储设置」会重新测试，通过后启用。已有云存储配置也可以用「测试连接」复查。对已保存的桶，两个密钥字段同时留空可沿用当前凭证。更新密钥前，确保新凭证有权访问该桶中的已有对象。

| 服务 | 地域示例 | 桶名与访问域名 |
| --- | --- | --- |
| 阿里云 OSS | `cn-hangzhou` | 使用普通私有桶。默认使用 OSS S3 兼容公网端点。按账户和地域要求绑定 HTTPS 自定义域名后，将域名加入 `OSS_CUSTOM_ENDPOINTS`，再在后台选用。 |
| 七牛云 Kodo | `cn-east-1` | 使用私有空间，填写七牛控制台显示的 S3 空间名和 S3 Region ID。华南 `z2` 对应 `cn-south-1`，地域字段不能直接填写 `z2`。 |
| 腾讯云 COS | `ap-guangzhou` | 使用私有读写，填写包含 APPID 的完整桶名，例如 `studio-photos-1250000000`。 |

配置本节上方的 CORS 规则，使用站点实际 Origin 并公开 `ETag`。切换后，新原图、工作室 Logo 和新导出写入选定存储，照片的衍生图继续写入原图所在存储。保留历史桶、原有 `S3_*` 配置及其访问权限仍是读取旧文件的前提。已有部署继续使用原来的 `S3_*` 作为部署默认存储。

### 水印设置

打开「系统设置 → 水印」，选择文字或工作室 PNG Logo，点击示意面板选择位置，再用滑块调整不透明度、尺寸和旋转。右侧实时显示由服务端合成的效果。Logo 在「工作室」上传。保存后，已启用水印的项目会重新生成客户预览图。

## 原生开发环境

Windows 可在 WSL 2 使用以下 Linux 流程。安装 Node.js 24、Go 1.27.4、C 编译器、pkg-config、libvips 开发包和 Noto CJK 字体。可用 Docker 运行隔离 PostgreSQL 和私有 S3 兼容存储。将本地 `.env` 中的数据库及存储地址设为宿主机可访问的地址。

```sh
node -v
npm install -g pnpm@11.25.0
pnpm install --frozen-lockfile
pnpm db:generate
set -a
source .env
set +a
export GO_BACKEND_URL=http://127.0.0.1:8080
(cd backend && go build -o /tmp/photo-proofing .)
MIGRATIONS_DIR=prisma/migrations /tmp/photo-proofing migrate
```

在三个加载了同样环境变量的终端分别运行 `/tmp/photo-proofing api`、`/tmp/photo-proofing worker` 和 `pnpm dev`。本地 Next.js 使用 `GO_BACKEND_URL` 同源转发浏览器 API。按前文配置安装码摘要后可直接在网页初始化；备用命令将容器命令换成 `/tmp/photo-proofing admin:create admin@example.com 摄影师`。默认入口为 `http://localhost:3000`。

Compose 的 `app` 不直接映射宿主机端口，`TRUSTED_PROXIES` 默认为内部 `caddy` DNS 名称。API 只在直连地址属于配置的 IP、CIDR 或内部 DNS 解析结果时接受单个 `X-Forwarded-For` 地址；Caddy 覆盖客户端提供的该请求头。DNS 查询失败时使用直连地址。不要把客户端控制的域名或整个公网网段加入可信列表。直接访问 Next.js 端口时，API 请求经容器内回环地址转发，默认按该地址统一限流；公网使用 Caddy 入口。原生开发默认留空，旧 `TRUST_PROXY=true` 配置不再启用代理信任。

| 变量                                           | 用途                                                     |
| ---------------------------------------------- | -------------------------------------------------------- |
| `DATABASE_URL`                                 | Go API、迁移及 Worker 共用的 PostgreSQL 连接             |
| `BETTER_AUTH_SECRET`                           | 至少 32 字符，用于认证及现有分享链接加密，随备份安全保管 |
| `SETUP_TOKEN_HASH`                             | 64 位十六进制 SHA-256 摘要，仅首次网页初始化需要；初始化后移除 |
| `TRUSTED_PROXIES`                              | 逗号分隔的可信代理 IP、CIDR 或内部 DNS 名称；原生默认留空，Compose 默认 `caddy` |
| `BETTER_AUTH_URL`、`APP_URL`                   | 浏览器访问的同一站点 Origin                              |
| `GO_BACKEND_URL`                               | Next.js 读取 Go API 的地址，镜像固定为 `http://127.0.0.1:8080` |
| `S3_ENDPOINT`、`S3_PUBLIC_ENDPOINT`            | 服务端连接地址和浏览器签名地址                           |
| `S3_REGION`、`S3_BUCKET`                       | 默认 `us-east-1` 和 `photo-proofing`                     |
| `S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY`     | 私有桶的访问凭证                                         |
| `S3_FORCE_PATH_STYLE`                          | SeaweedFS 用 `true`，Amazon S3 可用虚拟主机方式          |
| `OSS_CUSTOM_ENDPOINTS`                         | 可选，逗号分隔的可信 HTTPS OSS 自定义域名，填写完整 Origin。变更后重建 Web 镜像，更新 Web 和 Worker 的环境。 |
| `UPLOAD_MAX_SIZE`、`UPLOAD_CONCURRENCY`        | 默认单文件 50 MiB，每次并行传输 3 张                     |
| `IMAGE_WORKER_CONCURRENCY`、`IMAGE_MAX_PIXELS` | 默认并行处理 2 张，单张最多 6,000 万像素                 |
| `TZ`                                           | 容器默认 `Asia/Shanghai`，数据库以 UTC 保存时间          |

## 本地文件匹配

从选片结果导出 TXT。将输出路径指向独立精修目录。默认生成报告，加 `--copy` 后实际复制。

```sh
python3 scripts/match_photos.py "已选.txt" "/拍摄素材" "/精修目录" --recursive --ignore-extension
python3 scripts/match_photos.py "已选.txt" "/拍摄素材" "/精修目录" --recursive --ignore-extension --copy --report "copy-report.json"
```

Windows 可将 `python3` 改为 `python` 或 `py -3`。逗号分隔的 TXT 加 `--comma`。同名冲突在报告中列出，原始目录中的素材保持原样。

## 备份与恢复

停止入口、API 和 Worker 后做一致性备份，也可在存储和数据库支持同一静态恢复点的环境中使用快照。备份 PostgreSQL 转储、当前和历史存储桶及加密保管的 `.env`。恢复需要备份时使用的 `BETTER_AUTH_SECRET`，以解密 Share Token 和云桶密钥。下面命令以外部 S3 或已停写的内置桶为例，使用先前启动服务时的 Compose 参数。

```sh
mkdir -p backup
chmod 700 backup
docker compose stop caddy app
docker compose exec -T db sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > backup/postgres.dump
```

外部 S3 可使用服务商快照或 S3 客户端将桶同步至独立备份位置。使用内置桶时，可停止 `object-storage`，将完整数据卷挂载为只读后归档。这里使用 Compose 默认项目名，如指定了 `-p`，将卷名前缀换成实际项目名。

```sh
docker compose -f docker-compose.yml -f docker-compose.storage.yml stop object-storage
docker run --rm -v photo-proofing_object-storage:/volume:ro caddy:2.10.2-alpine tar -C /volume -czf - . > backup/object-storage.tar.gz
```

恢复时使用隔离的新数据库和新桶或空存储卷。启动目标数据库，设定原备份使用的 `BETTER_AUTH_SECRET`，向空数据库运行恢复。

```sh
docker compose exec -T db sh -c 'pg_restore --exit-on-error --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < backup/postgres.dump
```

将对象备份复制回相同桶名和对象键。内置存储可将上一步的归档解包到空卷。

```sh
docker run --rm -i -v photo-proofing_object-storage:/volume caddy:2.10.2-alpine tar -C /volume -xzf - < backup/object-storage.tar.gz
```

恢复环境先用对应版本启动，再验证登录、历史提交、抽样原图和衍生图。备份后可用原启动命令恢复服务。用于切换生产环境前，应先在隔离环境完成恢复演练。

## 更新和回滚

先用隔离库和私有测试桶演练同一流程。保留基线 `241bf27` 对应的 Compose 文件、镜像及环境配置。两版使用相同的数据库卷、对象卷、桶和 `BETTER_AUTH_SECRET`。

1. 构建新镜像 `docker compose build app` 或按 RELEASE.md 拉取指定版本。旧版仍使用其原 Compose 配置：停止 Caddy 和 Web 以暂停写入，保留旧 Worker。检查 `pgboss.job` 中 `photo-image`、`photo-watermark`、`photo-export` 和 `photo-cleanup` 的 `created`、`retry`、`active` 任务。待队列排空后停止旧 Worker，检查残留失败，完成一致性备份。若升级自已撤回的 Go 拆分镜像，停写后检查 River 队列，排空后停止旧 `web`、`api`、`worker`，再用新配置移除旧容器；保留数据卷。
2. 启动新版 `docker compose up -d`；拉取部署使用 `--no-build`，旧拆分容器停妥后加 `--remove-orphans`。确认 `app` 日志迁移成功且容器健康。在恢复客户访问前，验证旧管理员重新登录、原分享链接及历史对象访问、上传、选片和 ZIP。管理员切换后需重新登录。
3. 如果旧队列无法排空或迁移核验失败，恢复旧版。合并版本回滚先停止 Caddy 暂停入口，等待 `river_job` 中 `image`、`watermark`、`export` 和 `cleanup` 队列排空，并核对 `discarded` 任务，再停止 `app`。使用旧 Compose 和镜像恢复服务；保留应用数据、已有迁移账本及新增 River 表。有不兼容迁移时按审核过的备份恢复方案处理，不能只回退镜像。

队列检查示例，在对应版本的数据库中执行。

```sql
SELECT name, state, count(*) FROM pgboss.job
WHERE name IN ('photo-image','photo-watermark','photo-export','photo-cleanup')
  AND state IN ('created','retry','active','failed') GROUP BY name, state;

SELECT queue, state, count(*) FROM river_job
WHERE queue IN ('image','watermark','export','cleanup')
  AND state IN ('available','running','retryable','scheduled','discarded') GROUP BY queue, state;
```

## 常见问题

| 症状                 | 检查                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------- |
| 登录后返回登录页     | `BETTER_AUTH_URL`、`APP_URL` 和浏览器协议、域名、端口应一致，检查浏览器 Cookie 和数据库连通性 |
| 上传或缩略图显示失败 | 检查浏览器能否连接 `S3_PUBLIC_ENDPOINT`，确认私有桶 CORS、代理 Host、HTTPS 及凭证             |
| 长时间显示处理中     | 查看 `docker compose logs app` 和服务健康状态，确认真实图片类型、像素上限及对象权限        |
| 内置存储无法启动     | 检查身份文件路径和权限，确认身份配置中的凭证与应用相同                                        |
| 旧的签名地址返回 403 | 刷新页面重新获取授权 URL。也需检查 Web 与存储主机时间是否同步                                 |
| 七牛云提示无法确认匿名写入已关闭 | 旧版本只识别 401/403。七牛云 S3 可返回 400 和 XML 错误码 `NotSupportAnonymous`；更新后端以兼容该拒绝响应，空间仍需保持私有。 |
| 水印中文无法渲染     | 原生 Worker 环境安装 Noto CJK 或其他支持中文的字体，容器已安装 Noto CJK                       |

## 验收命令

```sh
pnpm typecheck
pnpm lint
pnpm test
(cd backend && go test ./... && go vet ./...)
python3 -m unittest discover -s tests/python
pnpm exec playwright install chromium
pnpm test:e2e
```

Playwright 测试应连接隔离环境。可用 `PLAYWRIGHT_BASE_URL`、`PLAYWRIGHT_ADMIN_EMAIL` 和 `PLAYWRIGHT_ADMIN_PASSWORD` 指定测试实例。密码也可通过本地忽略的 `.local/admin-password` 提供。1,000 张照片的测试需要同步访问隔离数据库和对象存储，用 `PROOFING_LARGE_GALLERY=1 pnpm test:e2e large-gallery --project=desktop` 单独执行，并可用 `PROOFING_FIXTURE_ENV` 指定配置文件。

初始化用例默认跳过。对专用空库设置 `PLAYWRIGHT_SETUP=1`、`PLAYWRIGHT_SETUP_TOKEN` 及管理员邮箱和密码后，运行 `pnpm test:e2e setup --project=desktop`；移动端用独立空库和实例运行 `--project=mobile`，不能对同一已初始化实例重复执行。Go 初始化集成测试用 `PROOFING_TEST_DATABASE_URL` 指向隔离测试库，会在随机独立 Schema 应用真实迁移并测试并发、回滚及限流，结束后仅删除该测试 Schema。

新上传照片使用 `photo-proofing/{projectId}/photos/{uniqueId}/original.{extension}`，衍生图沿用原图目录；新 ZIP 使用 `photo-proofing/{projectId}/exports/{exportId}.zip`。内部存储目标定位前缀不会发送给对象存储。已有对象按数据库 Key 读取，历史空 Key 导出保留兼容回退；本次不搬迁或删除历史文件，工作室 Logo 目录不变。
