# 开发进度

## 2026-11-25

- 工作区初始内容为开发文档，开始 Phase 1。
- 当前机器提供 Node 24 与 pnpm。未发现 Docker 命令，将尝试启动隔离的本地数据库与 S3 兼容服务进行开发验证。
- Phase 1 实测通过 TypeScript、ESLint、PostgreSQL 迁移、管理员初始化、健康检查及 Chromium 登录与工作台访问。Docker Compose 和 PostgreSQL 已安装用于隔离验证。私有 SeaweedFS 开发桶已启动，匿名请求返回 403。
- Phase 2 实测通过 TypeScript、ESLint，以及 Chromium 创建项目、Uppy 并行直传两张 JPEG、pg-boss 消费任务、Sharp 生成 WebP、私有存储签名读取高清图。
- Phase 3 完成客户会话、图库、标记、备注、版本冲突、提交与重新开放。Chromium 桌面端到端已通过，包含错误密码、额度、互斥状态、批量、刷新恢复、原图拒绝与提交锁定。
- Phase 4 在桌面端通过断网保存及重试、不可变提交快照、TXT/CSV/XLSX 中文字段检查。Python 测试通过试运行、递归匹配 JPEG/RAW、同名冲突、实际复制及不覆盖原文件。
- Phase 5 在生产容器通过异步 ZIP 任务、归档路径检查、精修状态和私有备注。实际上传一张约 18 MiB 的 PNG，经多分片合并、Worker 生成水印 WebP。测试验证同一项目的两个客户会话各自独立、另一项目拒绝该照片、过期链接拒绝访问。
- Phase 6 在 Chromium 本地环境跑通 1,000 张有真实存储对象的合成照片。60 张一页，遍历 17 页并搜索和筛选，滚动到底部时最多挂载 4 个分页区块。优化标记保存后的缓存更新后，本机一次实测首批可见图片 1,039 ms，16 次追加请求及滚动 8,485 ms，末张标记保存 449 ms。数据为本机单次验收，包含真实数据库和私有 SeaweedFS，不作为公网延迟指标。
- 隔离 Docker Compose 启动了 Web、Worker、PostgreSQL、Caddy、SeaweedFS。迁移退出 0，运行服务健康。实际导出数据库和对象卷，恢复到另一套空卷。恢复后原图及缩略图的 SHA-256 与备份前一致，原分享链接可授权访问。
- 最终生产镜像通过 Playwright 的桌面主流程、Pixel 7 模拟移动端主流程，以及桌面分片上传、水印和权限测试。两个大相册用例需显式启用，移动端分片用例按配置跳过。两笔同版本请求竞争最后一个精修名额时，一笔成功、一笔返回 409，最终仍只选中一张。重新开放并修改草稿后，旧版本的 TXT 导出保持原提交内容。结果表格在窄屏内独立横向滚动，桌面与移动端都可切换网格并查看大图备注。
- 最终检查通过 TypeScript、ESLint、Vitest 4 项、Python 1 项及 `git diff --check`。部署验证使用 Linux 本机 Compose 和私有 SeaweedFS。公网域名与 TLS、外部 S3、Windows 原生环境、iOS 真机及 5,000 张相册尚未实测。
