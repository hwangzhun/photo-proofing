# 架构

- Next.js App Router 提供摄影师后台、独立客户相册和 JSON API。Web 与独立 TypeScript Worker 共享 Prisma 数据模型与服务层。
- PostgreSQL 持久化认证、工作室设置、项目、分组、照片和衍生版本、分享链接、选片会话、照片标记、提交快照、修图任务、导出任务和活动记录。pg-boss 使用同一 PostgreSQL 实例。
- 原始照片经 S3 临时签名直传私有存储。Worker 校验真实文件并写入 WebP 衍生图，访问方经项目授权后获取短期签名 URL。
- 摄影师通过 Better Auth 登录，所有项目操作按 ownerId 隔离。每个客户链接对应独立选片会话，服务端签发 HttpOnly 会话凭证。
- 选片变更以数据库事务和会话 revision 校验，提交生成不可变快照，重新开放保留原提交。
- API 按 auth、projects、uploads、gallery、exports、jobs 及 health 划分。输入验证使用 Zod。
