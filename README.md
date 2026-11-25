# Photo Proofing 在线摄影选片

摄影师创建项目并上传照片，客户通过专属链接选择精修、收藏和留下文字备注。确认后的选片保存为历史版本，可导出文件名、Excel 和 ZIP 修图任务包。实际修图仍在摄影师的本地软件中完成。

- [产品开发文档](开发文档.md)
- [架构说明](ARCHITECTURE.md)
- [实施与验收记录](PROGRESS.md)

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
docker compose build web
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
docker compose -f docker-compose.yml -f docker-compose.storage.yml build web
docker compose -f docker-compose.yml -f docker-compose.storage.yml up -d
docker compose -f docker-compose.yml -f docker-compose.storage.yml ps -a
```

Compose 的 `migrate` 服务在数据库就绪后应用版本库中的 Prisma 迁移，再启动 Web 和 Worker。迁移成功的状态为 `Exited (0)`。浏览器访问 `APP_URL`，反向代理的 `/api/health` 应返回 HTTP 200 和 `{"ok":true}`。

### 初始化管理员

建库及迁移后执行一次。命令从标准输入读取密码。密码为 12 至 128 个字符。

```bash
read -rsp '首次管理员密码 ' proofing_admin_password
printf '\n'
printf '%s' "$proofing_admin_password" | docker compose exec -T web pnpm admin:create admin@example.com 摄影师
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
| 七牛云 Kodo | `cn-east-1` | 使用私有空间，填写七牛控制台显示的 S3 空间名和 S3 Region ID。 |
| 腾讯云 COS | `ap-guangzhou` | 使用私有读写，填写包含 APPID 的完整桶名，例如 `studio-photos-1250000000`。 |

配置本节上方的 CORS 规则，使用站点实际 Origin 并公开 `ETag`。切换后，新原图、工作室 Logo 和新导出写入选定存储，照片的衍生图继续写入原图所在存储。保留历史桶、原有 `S3_*` 配置及其访问权限仍是读取旧文件的前提。已有部署继续使用原来的 `S3_*` 作为部署默认存储。

### 水印设置

打开「系统设置 → 水印」，选择文字或工作室 PNG Logo，点击示意面板选择位置，再用滑块调整不透明度、尺寸和旋转。右侧实时显示由服务端合成的效果。Logo 在「工作室」上传。保存后，已启用水印的项目会重新生成客户预览图。

## 原生开发环境

Windows 可在 WSL 2 使用以下 Linux 流程，或用 Windows 版 Node、PostgreSQL 和 Python。PowerShell 使用 `Copy-Item .env.example .env`，可将本地密码文件通过 `Get-Content -Raw` 管道交给 `pnpm admin:create`。Windows 原生终端若从脚本写入中文文本，请保持 UTF-8。Linux 安装 Node.js 24、PostgreSQL、Python 3 和中文字体，例如 Debian 或 Ubuntu 的 `fonts-noto-cjk`。也可通过 Docker 启动数据库和存储，再用原生 Node 开发。

```sh
node -v
npm install -g pnpm@11.25.0
pnpm install --frozen-lockfile
pnpm db:generate
pnpm db:migrate
```

迁移前在 PostgreSQL 中创建专用用户和数据库，并配置 `DATABASE_URL`。使用本地运行的私有 S3 兼容桶或测试桶。原生运行 Web 时把示例中的 `S3_ENDPOINT` 改为本机可以解析的存储地址，例如 `http://localhost:8333`。在两个终端分别运行 `pnpm dev` 和 `pnpm worker`。管理员初始化使用相同的 stdin 流程，将容器命令换成 `pnpm admin:create admin@example.com 摄影师`。默认入口为 `http://localhost:3000`。

| 变量                                           | 用途                                                     |
| ---------------------------------------------- | -------------------------------------------------------- |
| `DATABASE_URL`                                 | Web、迁移及 Worker 共用的 PostgreSQL 连接                |
| `BETTER_AUTH_SECRET`                           | 至少 32 字符，用于认证及现有分享链接加密，随备份安全保管 |
| `BETTER_AUTH_URL`、`APP_URL`                   | 浏览器访问的同一站点 Origin                              |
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

停止 Web 和 Worker 后做一致性备份，也可在存储和数据库支持同一静态恢复点的环境中使用快照。备份 PostgreSQL 转储、当前和历史存储桶及加密保管的 `.env`。恢复需要备份时使用的 `BETTER_AUTH_SECRET`，以解密 Share Token 和云桶密钥。下面命令以外部 S3 或已停写的内置桶为例，使用先前启动服务时的 Compose 参数。

```sh
mkdir -p backup
chmod 700 backup
docker compose stop web worker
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

升级前记录当前 Git 提交和镜像，完成数据库与对象存储备份。部署新版本时运行 `docker compose build web`，然后运行 `docker compose up -d`。迁移服务会使用更新后的镜像执行。检查迁移及 Worker 日志，并验证上传、相册访问和 ZIP。回滚时切回已记录的代码或镜像。如果迁移与旧代码不兼容，在新卷中恢复更新前的数据，并验证通过后切换入口。

## 常见问题

| 症状                 | 检查                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------- |
| 登录后返回登录页     | `BETTER_AUTH_URL`、`APP_URL` 和浏览器协议、域名、端口应一致，检查浏览器 Cookie 和数据库连通性 |
| 上传或缩略图显示失败 | 检查浏览器能否连接 `S3_PUBLIC_ENDPOINT`，确认私有桶 CORS、代理 Host、HTTPS 及凭证             |
| 长时间显示处理中     | 查看 `docker compose logs worker` 和服务健康状态，确认真实图片类型、像素上限及对象权限        |
| 内置存储无法启动     | 检查身份文件路径和权限，确认身份配置中的凭证与应用相同                                        |
| 旧的签名地址返回 403 | 刷新页面重新获取授权 URL。也需检查 Web 与存储主机时间是否同步                                 |
| 水印中文无法渲染     | 原生 Worker 环境安装 Noto CJK 或其他支持中文的字体，容器已安装 Noto CJK                       |

## 验收命令

```sh
pnpm typecheck
pnpm lint
pnpm test
python3 -m unittest discover -s tests/python
pnpm exec playwright install chromium
pnpm test:e2e
```

Playwright 测试应连接隔离环境。可用 `PLAYWRIGHT_BASE_URL`、`PLAYWRIGHT_ADMIN_EMAIL` 和 `PLAYWRIGHT_ADMIN_PASSWORD` 指定测试实例。密码也可通过本地忽略的 `.local/admin-password` 提供。1,000 张照片的测试需要同步访问隔离数据库和对象存储，用 `PROOFING_LARGE_GALLERY=1 pnpm test:e2e large-gallery --project=desktop` 单独执行，并可用 `PROOFING_FIXTURE_ENV` 指定配置文件。
