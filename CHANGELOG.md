# 版本记录

## 0.1.0（2026-11-26）

- 将现有 Next.js Web、Go API / Worker 和数据库迁移统一纳入版本管理。
- 支持项目照片上传、客户选片、历史提交、结果导出、水印、存储配置及首次管理员初始化；已有验收边界见 PROGRESS.md。
- 提供 Git 发布标签规则、带版本及提交信息的双镜像构建、Docker Hub 推送检查，以及按版本拉取的 Compose 部署方式。
- 已发布到 Docker Hub 单仓库 `hwangzhun/photo-proofing`，标签为 `web-0.1.0` 和 `backend-0.1.0`，平台为 `linux/amd64`。
- Git 标签 `v0.1.0` 指向实际构建提交 `c1d9e5325e8cca64486ec71a297c816d766cac6c`；后续发布记录提交不改变版本标签。
- Web 摘要：`sha256:3cba10af20f6bad621bb5c2ddd2864193bef094f59ac59f25a6e3726d66399c3`。
- Backend 摘要：`sha256:b4d2e1de455547afbf8f235f0907cd3510efe4caff61856cb60047abb13b8e0d`。
- 本次 Web 使用默认本地存储入口 `http://localhost:8333`；外部自定义域名须按 RELEASE.md 在构建时配置。实际验收及限制见 PROGRESS.md。
