# 架构

- Next.js App Router 提供摄影师后台和客户相册。Web、Go API 和 Worker 打包为单一镜像，在同一 `app` 容器运行。Caddy 将 `/api/*` 转发给 `app:8080`，页面转发给 `app:3000`。Next.js 服务端页面通过容器内回环地址带上 Cookie 读取数据，直接访问 3000 端口时也通过回环地址转发 API。
- Go 的 `net/http`、pgx 和 River 实现认证、业务接口和后台任务。PostgreSQL 保留原应用表和 Prisma 迁移账本，Go 校验历史应用迁移的校验和并增量安装 River 表。
- 原始照片经 S3 临时签名直传私有存储。Worker 校验真实文件并写入 WebP 衍生图，访问方经项目授权后获取短期签名 URL。
- 工作室可选择服务器默认存储或已验证的云桶。新云对象在数据库的存储键中记录目标 ID，向 S3 API 请求时仅发送对象键。衍生图片沿用原图的目标，ZIP 在排队时确定写入位置，读取与清理按对象定位。已有存储键继续按部署的 `S3_*` 配置读取。云桶密钥使用由 `BETTER_AUTH_SECRET` 派生的密钥加密，配置接口仅向客户端提供桶和地域等元数据。
- 水印设置预览使用 Worker 共用的 govips / libvips 合成逻辑，返回示例背景的 WebP。
- Go 校验 Better Auth 的旧密码哈希和新建管理员密码，并在原 Session 表写入新会话的令牌摘要。摄影师切换时重新登录。项目操作按 ownerId 隔离。客户继续使用原分享令牌、密码及 HttpOnly 会话凭证。
- `/setup` 通过同源 `POST /api/auth/setup` 校验安装码 SHA-256 摘要，复用命令行初始化事务和 advisory lock。已有任意用户即关闭入口；不自动签发会话。状态接口只返回 initialized 与 tokenConfigured，失败不推断为空库。初始化及登录通过 GalleryRateLimit 持久化限流，密码运算共用并发上限及 2 秒排队期限。
- API 仅信任 TRUSTED_PROXIES 显式列出的 IP/CIDR 或内部 DNS 解析地址，Caddy 将 X-Forwarded-For 覆盖为直连客户端 IP，API 不公开端口。原生开发默认忽略转发头。新照片和 ZIP 的实际 Key 使用 photo-proofing/，存储目标定位及旧 Key 兼容规则不变。
- 选片变更以数据库事务和会话 revision 校验。提交在同一事务生成不可变快照和待精修任务，任务按提交版本与照片去重。重新开放保留原提交及其任务。
- Go 按业务资源注册 HTTP 路由并验证输入。Zod 继续用于原页面的表单数据。
- 图库通过文件名稳定排序和游标分页，每页最多 60 张。React Photo Album 渲染各页，TanStack Virtual 管理挂载范围。服务端按客户会话统计完整分类，成功保存后本地更新标记缓存，筛选成员发生变化时再重新查询。
- 导出基于提交快照。ZIP 由 Worker 逐个打开私有存储对象、流式写到归档，再分段上传到存储。归档保留 24 小时。客户图片访问令牌的有效期为 3 分钟。
- 文件删除清单和 River 入队与业务写入同一事务。Worker 清理对象及待完成的分片，定期扫描过期导出、长期未完成的上传及到期限流记录。统一镜像包含 Next.js standalone、Go 可执行文件、libvips、字体及迁移文件；入口先迁移，再运行 Web、API 和 Worker，Tini 回收子进程，任一服务退出会停止其余进程并使容器失败退出。PostgreSQL、Caddy 和对象存储独立持久化。
- 客户和管理员的 Cookie 与权限独立。过期或撤销的分享令牌在重新请求时失效。工作室时区用于后台日期显示和截止时间输入，拍摄日期作为日历日期保存。
