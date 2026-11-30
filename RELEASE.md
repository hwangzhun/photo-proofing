# Git、版本与镜像发布

## 版本及镜像

`package.json` 的 `version` 是应用版本来源。单一镜像 `hwangzhun/photo-proofing:<版本>` 同时包含 Next.js Web、Go API、Worker、PostgreSQL 和数据库迁移。默认 `serve` 命令先启动内置数据库并迁移，成功后启动应用进程；迁移失败不会启动应用。任一服务退出会关闭其余进程并使容器失败退出；停止容器会转发终止信号，最多等待 30 秒。镜像使用 Tini 回收子进程，以非 root 用户运行。

PostgreSQL 在应用容器内运行并使用独立持久化卷，1Panel 提供反向代理，私有对象存储使用外部或可选服务及持久化卷。Compose 只有一个应用服务 `app`，前后端不再分别拉取或发布。

采用语义版本：修复递增 PATCH，兼容新功能递增 MINOR，不兼容变更递增 MAJOR；迁移兼容性须单独审核。原双镜像 `0.1.0` 已撤回，合并镜像为 `0.1.1`，不移动旧 Git 标签或复用错误发布标签。内置数据库为新部署使用新卷，版本 0.2.0。

Git 沿用 `main`。功能分支使用 `codex/<主题>`，提交信息使用 `feat:`、`fix:`、`chore:`、`docs:` 等前缀。发布使用带说明的 `v<版本>` 标签，已发布标签不得移动。`.env`、客户数据、凭证及构建产物不进入 Git。

## 发布步骤

以下为 Bash 示例；PowerShell 使用 `$env:变量名='值'` 设置环境变量。发布脚本不读取 `.env`，不会把数据库或存储密钥作为构建参数。

1. 审查变更、更新 CHANGELOG.md 和 PROGRESS.md，执行 README 的验收命令。递增版本使用 `pnpm version <新版本> --no-git-tag-version`。
2. 审查暂存文件后提交，再创建标签，例如 `git tag -a v0.2.1 -m 'Photo Proofing 0.2.1'`。标签须指向实际构建提交。
3. 使用 Docker Hub 仓库 `hwangzhun/photo-proofing`，执行 `docker login`，凭证留在本机凭证管理器。
4. 设置非敏感构建参数，检查、构建并推送：

```sh
export PROOFING_IMAGE_REPOSITORY=hwangzhun/photo-proofing
export S3_PUBLIC_ENDPOINT=http://localhost:18333
export S3_BUCKET=photo-proofing
export OSS_CUSTOM_ENDPOINTS=
pnpm release:check
pnpm release:build
pnpm release:push
```

仅产出 `hwangzhun/photo-proofing:0.2.1`，不增加 `web-`、`backend-` 标签。脚本发布前核对工作区、Git 标签、镜像版本和完整提交 SHA，推送后输出摘要。不自动更新 `latest`，以不可变摘要记录实际产物。

当前仅标记经过验证的 `linux/amd64` 为支持平台。OCI Labels 记录版本及源提交。基础镜像固定版本号，尚未固定 digest，重新构建的字节可能不同，以实际发布摘要为准。

Web 存储 CSP 在 Next.js 构建时固化。默认适用于本机 SeaweedFS；外部存储或独立域名须在构建时设置实际 `S3_PUBLIC_ENDPOINT`、`S3_BUCKET`、`OSS_CUSTOM_ENDPOINTS`。不同部署配置不要覆盖同一已发布标签；自建镜像使用自己的仓库及版本。不要将密钥放入这些参数。

发布后可另行提交摘要及验收记录；版本标签保持在实际构建提交。重试旧版发布须检出相应标签并保持干净工作区。

## 拉取部署

按 README 配置 `.env`、1Panel 反向代理和存储身份文件，然后设置：

```dotenv
PROOFING_IMAGE_REPOSITORY=hwangzhun/photo-proofing
PROOFING_VERSION=0.2.1
```

```sh
docker compose pull
docker compose up -d --no-build
docker compose ps -a
docker compose logs app
```

启动顺序为数据库和存储就绪 → `app` 内迁移 → Web、API、Worker 启动 → 健康检查通过 → 1Panel 反向代理开放访问。健康检查验证 API、数据库、Worker 心跳及 Web。管理员备用初始化使用 `docker compose exec -T app proofing-entrypoint admin:create <邮箱> <名称>`，密码从标准输入读取。

从旧拆分服务配置升级时，先备份、停写、排空任务并停止旧版 `web`、`api`、`worker`，再用新配置执行 `docker compose up -d --no-build --remove-orphans`，保留数据库和对象卷。不要同时运行旧应用和新应用。迁移不兼容时仅切换镜像不足以回滚。

运维可使用同一镜像的 `migrate`、`api`、`worker`、`admin:create`、`health`、`worker:health` 命令替换默认 `serve`，例如 `docker compose run --rm app migrate`。升级须审核迁移并在隔离环境演练。

Git 未配置远程；确认地址并获得推送授权后，才执行 `git remote add origin <地址>`、`git push -u origin main` 和 `git push origin v0.2.1`。

## 本地快照

```sh
pnpm release:check --snapshot
pnpm release:build --snapshot
```

生成 `photo-proofing:0.2.1-snapshot`；未提交构建的 revision 带 `-dirty`。脚本禁止推送快照，不创建发布标签。
