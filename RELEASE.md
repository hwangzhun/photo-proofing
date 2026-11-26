# Git、版本与镜像发布

## 版本来源

`package.json` 的 `version` 是 Web、API、Worker 和迁移镜像的统一版本来源。初始版本沿用 `0.1.0`。采用语义版本：修复递增 PATCH，兼容的新功能递增 MINOR，不兼容变更递增 MAJOR。数据库迁移兼容性仍须单独审核。

Git 使用现有 `main`，功能开发可使用 `codex/<主题>` 分支。提交信息使用 `feat:`、`fix:`、`chore:`、`docs:` 等前缀。发布使用带说明的 `v<版本>` 标签，已经发布的版本及标签不得覆盖或移动。`.env`、本地测试数据、凭证、存储身份文件和构建产物不进入 Git。

## 发布步骤

以下为 Bash 示例；PowerShell 使用 `$env:变量名='值'` 设置环境变量。发布脚本不自动读取 `.env`，不会把数据库或存储密钥作为构建参数。

1. 审查 `git diff` 和 `git status`，更新 `CHANGELOG.md` 与 `PROGRESS.md`，运行 README 的验收命令。新版本执行 `pnpm version 0.1.1 --no-git-tag-version`，首次发布保持 `0.1.0`。
2. 审查暂存文件后提交，再创建标签，例如 `git tag -a v0.1.0 -m 'Photo Proofing 0.1.0'`。标签必须指向包含版本和变更记录的提交。
3. 在 Docker Hub 使用单一仓库 `<namespace>/photo-proofing`，Web 与 Backend 通过标签区分。执行 `docker login`，凭证留在本机凭证管理器。
4. 设置以下非敏感参数，检查、构建并发布：

```sh
export PROOFING_IMAGE_REPOSITORY=hwangzhun/photo-proofing
export S3_PUBLIC_ENDPOINT=http://localhost:8333
export S3_BUCKET=photo-proofing
export OSS_CUSTOM_ENDPOINTS=
pnpm release:check
pnpm release:build
pnpm release:push
```

产出 `hwangzhun/photo-proofing:web-0.1.0` 与 `hwangzhun/photo-proofing:backend-0.1.0`。API、Worker、migrate 共用后端镜像。两张镜像必须都推送成功才视为发布成功；失败可用同一提交重试。脚本发布前核对工作区、标签、镜像版本与完整提交 SHA，推送后输出摘要供发布记录保存。不自动更新 `latest`，避免隐式升级。发布后优先使用不可变摘要锁定实际镜像。

当前构建产物为 Docker 宿主架构，本次环境为 `linux/amd64`；未构建验证的平台不得标记为支持。OCI Labels 可用 `docker image inspect` 查看版本与源提交。基础镜像固定版本号，尚未固定 digest，重新构建的字节内容可能不同，应以本次发布摘要为准。

发布完成后可另行提交镜像摘要与验收记录；版本标签始终保留在实际构建提交上。重试旧版推送时，先在干净工作区检出相应版本标签，并核对本地镜像标签和摘要，不能用后续文档提交冒充构建来源。

Web 的存储 CSP 在 Next.js 构建时固化。上面默认适用于本机 SeaweedFS；外部存储或独立域名必须在构建时设置实际 `S3_PUBLIC_ENDPOINT`、`S3_BUCKET`、`OSS_CUSTOM_ENDPOINTS`。相同版本的不同部署构建不得覆盖已发布标签，应在下一版本发布前确定目标配置。不要将密钥放入这些参数。

只有在远程地址已经核实并获授权后，推送代码与标签：

```sh
git remote add origin <已确认的Git仓库地址>
git push -u origin main
git push origin v0.1.0
```

## 通过 Docker Hub 部署

按 README 配置私有 `.env`、Caddy 和存储身份文件，然后在 `.env` 设置：

```dotenv
PROOFING_IMAGE_REPOSITORY=hwangzhun/photo-proofing
PROOFING_VERSION=0.1.0
```

```sh
docker compose pull
docker compose up -d --no-build
docker compose ps -a
```

`COMPOSE_FILE` 沿用 `.env.example` 的内置存储组合；外部存储按 README 调整。不运行构建；迁移仍由 `migrate` 一次性服务执行。更新前备份并在隔离环境演练。数据库有不兼容迁移时，仅切换镜像版本不足以回滚，须按该版本迁移方案恢复。

## 未提交代码的本机构建

```sh
pnpm release:check --snapshot
pnpm release:build --snapshot
```

直接执行 Node 脚本时使用 `node scripts/release.mjs build --snapshot`。生成 `0.1.0-snapshot` 镜像，未提交改动在 revision 标记 `-dirty`，脚本禁止推送快照。快照仅供本地验证，不创建 Git 发布标签。
