# 版本记录

## 0.3.0（2026-11-30）

- 首次创建管理员可直接使用网页初始化。管理员密码须非空且最多 128 个字符。
- 默认内置 PostgreSQL 为新卷自动生成用户名和密码，容器重建时从持久卷读取。旧卷升级时用原凭据验证并接管。
- 从 0.2.1 升级时，更新 Compose 和镜像并保留原数据库卷。原数据库凭据通过应用环境文件提供一次，原 `BETTER_AUTH_SECRET` 随部署配置保留。
- 已发布 `hwangzhun/photo-proofing:0.3.0`（`linux/amd64`）。远端摘要为 `sha256:0ece08f60dd206a95ae715bef343ba8443ce720ced2885fae5a306e0d0cfe608`，Git 标签 `v0.3.0` 指向构建提交 `1dfb0bc2eddf6696ca052ec5374ea78b0666885a`。

## 0.2.1（2026-11-30）

- 默认 Compose 移除 Caddy，交由 1Panel 的反向代理提供入口；应用和可选对象存储使用可配置端口。
- 内置 PostgreSQL 首次使用变量初始化，账号不匹配时明确提示，并在启动失败时正常关闭数据库。
- Docker Hub `hwangzhun/photo-proofing:0.2.1` 的远端摘要为 `sha256:8d163a4a3eda3b2cf12ee43723e18cf7bce3a7bffa88adb599ec1781e6da18e3`，与本地镜像一致；Git 标签 `v0.2.1` 指向构建提交 `f80fe026e3526e096c7202d7ca2dc26e6861571b`。远端清单包含 `linux/amd64` 镜像。

## 0.2.0（2026-11-30）

- 默认镜像集成 PostgreSQL 18，与 Web、API 和 Worker 同容器运行；数据库单独使用持久卷。
- 默认 Compose 使用内置数据库，支持全新部署。
- 已发布 `hwangzhun/photo-proofing:0.2.0`（linux/amd64），Docker Hub 摘要 `sha256:7fc2100d010fbfb6534f86a87ec66ed2a6a685556ba24c0cfa41a6d43e799042`；标签 `v0.2.0` 指向构建提交 `a6619ea4e2110a65bbefd26f81622a459cd22796`。

## 0.1.1（2026-11-26）

- 前端、Go API、Worker 和迁移合并到单一镜像与应用容器；启动先迁移，任一服务退出会停止容器，支持优雅关闭及完整健康检查。
- Compose 仅使用 `app` 应用服务，统一标签为 `hwangzhun/photo-proofing:0.1.1`。
- 原 `web-0.1.0`、`backend-0.1.0` 已从 Docker Hub 删除并验证返回 404，旧 Git 版本记录保留。
- 已发布 `linux/amd64` 合并镜像 `hwangzhun/photo-proofing:0.1.1`；Git 标签 `v0.1.1` 指向构建提交 `f06f086adbcfced825348439a201a63f2a130c30`。
- 镜像摘要：`sha256:404f0ea0115dfa909ca0b19d305f95d53573ea3e08bf1c7dc7e6114549f816ac`，已通过 Docker Hub 远端 manifest 核验。
- 初始化及桌面、模拟移动端业务回归共 6 项通过、1 项按配置跳过；进程故障联动退出、重启恢复、优雅停止与缺少数据库配置时的启动失败检查均通过。实际环境及限制见 PROGRESS.md。

## 0.1.0（2026-11-26，已撤回）

- 将现有 Next.js Web、Go API / Worker 和数据库迁移统一纳入版本管理。
- 支持项目照片上传、客户选片、历史提交、结果导出、水印、存储配置及首次管理员初始化；已有验收边界见 PROGRESS.md。
- 提供 Git 发布标签规则、带版本及提交信息的双镜像构建、Docker Hub 推送检查，以及按版本拉取的 Compose 部署方式。
- 曾发布到 Docker Hub 单仓库 `hwangzhun/photo-proofing`，标签为 `web-0.1.0` 和 `backend-0.1.0`；两个标签已按用户要求删除，不再作为部署版本。
- Git 标签 `v0.1.0` 指向实际构建提交 `c1d9e5325e8cca64486ec71a297c816d766cac6c`；后续发布记录提交不改变版本标签。
- Web 摘要：`sha256:3cba10af20f6bad621bb5c2ddd2864193bef094f59ac59f25a6e3726d66399c3`。
- Backend 摘要：`sha256:b4d2e1de455547afbf8f235f0907cd3510efe4caff61856cb60047abb13b8e0d`。
- 本次 Web 使用默认本地存储入口 `http://localhost:8333`；外部自定义域名须按 RELEASE.md 在构建时配置。实际验收及限制见 PROGRESS.md。
