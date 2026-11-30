# 开发进度

## 0.3.0 发布核验（2026-11-30）

- 通过发布脚本构建并推送 `hwangzhun/photo-proofing:0.3.0`，远端清单的 `linux/amd64` 镜像摘要与发布结果一致，详见 CHANGELOG.md。OCI 版本和提交标签与 Git 构建标签一致。
- 发布镜像在隔离容器中通过健康检查，以及桌面、模拟移动端的首次初始化、短密码登录和入口关闭测试。发布前重新通过 TypeScript、ESLint、Vitest 10 项和两套 Compose 配置检查。Git 分支及标签保存在本地，尚未在真实 1Panel 部署。

## 简化首次部署（2026-11-30）

- 网页首次初始化移除安装码和摘要配置。管理员密码改为非空且最多 128 个字符，继续使用同源校验、限流和数据库互斥事务。
- 默认内置 PostgreSQL 新卷自动生成并保存凭据。旧卷通过原账号、密码和库名验证后接管。新增 `proofing-entrypoint db:dump` 读取卷中凭据执行逻辑备份。
- 在隔离 Docker 中构建镜像并启动默认 Compose，`/api/health` 返回 200。验证新旧卷重建后复用原凭据，原管理员可登录，且可生成 PostgreSQL 自定义格式备份。旧卷使用错误密码时失败退出。TypeScript、ESLint、Vitest 10 项、Go 测试及 Vet 通过。Playwright 桌面和移动端初始化登录各 1 项、桌面后端故障提示 1 项通过。尚未在实际 1Panel 部署或发布新标签。

## 0.2.1 发布核验（2026-11-30）

- 工作区干净，`v0.2.1` 指向构建提交，发布检查通过；本地镜像的版本及提交标签与其一致。Docker Hub 上已有相同摘要的 `hwangzhun/photo-proofing:0.2.1`，远端清单包含 `linux/amd64`，本次未覆盖该标签。TypeScript、ESLint 和 Vitest 10 项通过；未重新进行浏览器端到端或真实 1Panel 验收。Git 未配置远程，代码和标签保存在本地。

## 内置数据库初始化错误处理（2026-11-30）

- 内置数据库空卷首次初始化使用 Compose 注入的数据库用户名、密码及数据库名。已有数据库不会根据变量重建账户或重置密码。数据库初始化或迁移失败时清理 PostgreSQL 子进程，并输出账号或数据卷不匹配的提示。隔离测试用自定义账号、密码和数据库名完成首次初始化及 TCP 认证；复用卷并切换到不存在的账号时返回失败提示，PostgreSQL 正常关闭。

## 1Panel 反向代理部署（2026-11-30）

- 默认 Compose 改为直接暴露应用端口供 1Panel 反向代理使用，不再启动 Caddy；可选 SeaweedFS 同样直接暴露存储端口。默认不信任转发 IP，来源限流按回环地址共同计数。已用隔离 Compose 和已发布的 0.2.0 镜像验证容器健康、登录页跳转和 `/api/health` 返回 200；未在实际 1Panel 或对象存储反向代理上验证。

## 内置 PostgreSQL 镜像（2026-11-30）

- 默认 Compose 使用包含 PostgreSQL 18 的应用镜像，数据库使用单独持久卷；另保留外置数据库 Compose 配置。
- 隔离容器镜像构建、PostgreSQL 18 初始化、真实迁移、应用健康检查及同一容器重启后的数据保留通过。已推送 `hwangzhun/photo-proofing:0.2.0`，远端摘要与推送结果一致，完整摘要见 CHANGELOG.md。构建过程中补齐 PostgreSQL 所需动态库及匹配的 libpq。TypeScript、ESLint 和 Vitest 10 项通过；未在真实外部存储或生产环境验证。

## 合并应用镜像（2026-11-26）

- 用户要求前后端打包在一起，已通过 Docker Hub API 删除错误发布的 `web-0.1.0` 和 `backend-0.1.0`，删除均返回 204，随后查询均返回 404；旧 Git 提交及 `v0.1.0` 保留以便追溯。
- 版本递增为 `0.1.1`，改为单一镜像及 `app` 容器，包含 Web、Go API、Worker、迁移、libvips 和字体。启动先迁移，服务失败联动退出，Tini 回收进程，统一健康检查。数据库和对象存储保留独立卷。
- 合并快照镜像构建通过；使用独立 Compose 项目、全新 PostgreSQL 和私有 SeaweedFS 验证应用健康、真实迁移及 Next.js 回环 API 代理。桌面初始化 1 项通过；选片主流程和设置在桌面、Pixel 7 模拟移动端均通过，桌面分片上传、水印及权限隔离通过（业务回归 5 项通过，移动端分片 1 项按既有配置跳过）。初次初始化测试在 Caddy 尚未启动时连接失败，等待健康后重跑通过；一次过宽的测试文件匹配已主动中断，收窄文件匹配并禁止重复初始化后重跑通过。测试数据仅位于本次独立环境。
- 分别强制终止 API、Worker、Next.js 进程，验证整个容器以非零状态退出，重启后恢复健康；正常 `docker stop` 退出码为 0。未配置数据库的启动退出码为 1，没有继续运行空壳页面。Shell 语法、两种存储 Compose 配置、TypeScript、ESLint、Vitest 10 项及发布文件格式检查通过；本次未改动 Go 业务代码，沿用上一阶段 Go 检查结果，未重新执行千图性能测试。
- 正式镜像使用默认存储浏览器入口 `http://localhost:8333`；隔离端到端镜像使用独立测试入口 `http://localhost:18333`，除该非敏感构建参数外使用同一应用源码。正式镜像也在隔离 Compose 启动并通过统一健康检查及 Next.js API 转发检查，未修改现有运行服务或历史数据。
- 已创建构建提交 `f06f086adbcfced825348439a201a63f2a130c30` 和带说明的 `v0.1.1` 标签，正式镜像 OCI 信息匹配。仅推送 `hwangzhun/photo-proofing:0.1.1`，Docker Hub 远端摘要与推送结果一致，完整摘要见 CHANGELOG.md；重新检查原两个标签均为 `no such manifest`。独立验收容器及网络已停止移除，保留合成测试数据卷；发布记录另行提交，不移动构建标签。Git 尚无远程地址，代码未推送到远程 Git。

## Git 与镜像版本管理（2026-11-26）

- 沿用 `package.json` 版本 `0.1.0`，增加统一版本的 Web / Backend 镜像命名、OCI 版本及 Git 提交标签、发布前检查和 Docker Hub 推送脚本。正式发布要求干净工作区及指向当前提交的 `v<版本>` 标签；未提交构建使用 `-snapshot`，禁止通过脚本推送。
- 增加 RELEASE.md、CHANGELOG.md、Git 换行约定和构建上下文排除规则；Compose 支持按命名空间及版本拉取部署，原有本地构建仍可用。
- 本次实际通过 `pnpm typecheck`、`pnpm lint`、`pnpm test`（10 项）、发布文件 Prettier 检查、`git diff --check`；内置及外部存储 Compose 均通过 `config --quiet`，确认版本参数映射至两张 `0.1.0` 镜像。正式检查拒绝未提交工作区，快照推送检查按预期拒绝。
- 本机构建了 `linux/amd64` 的 `photo-proofing-web:0.1.0-snapshot` 和 `photo-proofing-backend:0.1.0-snapshot`。Web 隔离容器在无网络环境启动，`/login` 返回 HTTP 200，并核对响应 CSP 包含本地存储入口；该检查只验证页面及故障状态渲染，不代表数据库和完整业务端到端验收。本次未重新运行 Playwright 或 Go 集成测试。
- 用户已授权将当前全部项目代码提交为版本基线，并指定 Docker Hub 单仓库 `photo-proofing`。已通过本机凭证管理器确认用户名为 `hwangzhun`；发布目标为 `hwangzhun/photo-proofing:web-0.1.0` 和 `hwangzhun/photo-proofing:backend-0.1.0`。Git 未配置远程，代码及标签仅在本地保存。Web 存储 CSP 为构建时配置，本次使用默认本地存储入口 `http://localhost:8333`，自定义入口须按 RELEASE.md 构建。
- 提交基线前再次通过 TypeScript、ESLint、Vitest 10 项、Python 1 项及两种 Compose 配置检查；在与后端源码匹配的 Go 构建容器中通过 `go test ./...`、`go vet ./...`，未连接集成测试数据库。已核对待提交文件清单，未发现识别规则覆盖的私钥、AWS Access Key、GitHub Token 或 Docker Hub Token；私有环境配置和本机登录凭证未纳入提交。
- 已将全部 89 个变更文件提交为 `c1d9e5325e8cca64486ec71a297c816d766cac6c`，创建带说明的标签 `v0.1.0`。从干净工作区重新构建正式镜像并核对 OCI 版本、提交和非 root 用户。正式 Web 镜像在无网络的独立容器中验证 `/login` 返回 200；Backend 验证可执行文件、迁移目录及动态库完整。本次未启动或变更生产服务，未重新运行完整业务端到端验收。
- `release:push` 成功推送两个版本标签，随后通过 Docker Hub 远端 manifest 检查，确认摘要与本地推送结果一致；完整摘要记录于 CHANGELOG.md。未设置模糊的 `latest` 标签。发布记录另行提交，`v0.1.0` 保持指向实际构建提交。

## Go 后端迁移

- 重写前在本地 `main` 保存 Git 基线 `241bf27`。Go API 接管管理员认证和业务接口，独立 Go Worker 使用 River，Next.js 保留页面和浏览器交互。Prisma 与旧 Worker 的代码和依赖留作开发期回归对照，生产镜像不使用它们。
- 使用隔离 PostgreSQL 验证全新安装和 Prisma 旧库接管，应用迁移 3 条、River 迁移 8 条。验证 Better Auth 密码哈希及使用合成密钥的旧云桶密文。Go 集成测试复现并发争抢最后一个名额、重复提交和撤销分享。
- 私有 SeaweedFS Compose 验证全部服务健康、Go 管理员初始化和退出后会话失效。Playwright 通过桌面与 Pixel 7 模拟移动端的项目和客户选片流程、历史 TXT/CSV/XLSX 和 ZIP、水印设置及桌面分片自动重试。分片和大相册独立用例限定桌面，真实外部云桶未连接。
- 在同一隔离旧库排空 pg-boss 后启动 Go。Go 读取基线生成的受密码保护链接、客户 Cookie 和原有私有图片。排空 River 并切回基线后，旧后台读取 Go 写入的分享令牌，旧相册接受 Go 签发的客户 Cookie 并读取 Go 生成的衍生图。

同一主机、同一隔离 PostgreSQL 和私有 SeaweedFS 上顺序测试。两版各使用同一批 1,000 张合成 JPEG，分辨率 2400 × 1600，经签名直传并处理到全部就绪。图库用例另用 1,000 张有真实对象的合成样片。内存为 Web、API 和 Worker 容器的 cgroup 用量合计，扣除 inactive file cache，批处理中每 100 ms 采样一次。镜像大小使用 `docker image inspect` 的 `Size`，同一版本中重复使用的镜像只计一次。延迟为单次本机 Chromium 实测。

| 指标 | 基线 `241bf27` | Go 版 |
| --- | ---: | ---: |
| 运行镜像合计 | 556.5 MiB | 242.5 MiB |
| 空闲内存 | 490.2 MiB | 130.2 MiB |
| 批处理峰值内存 | 926.7 MiB | 734.2 MiB |
| 上传和处理至 1,000 张全部就绪 | 502.0 s | 61.4 s |
| 相册首批图片 | 352 ms | 272 ms |
| 16 次翻页和滚动 | 2,969 ms | 2,952 ms |
| 精修筛选 | 82 ms | 68 ms |
| 末张照片标记保存 | 873 ms | 861 ms |

## 2026-11-26

- 新增一次性安装码保护的网页管理员初始化：空库访问 `/login` 会进入 `/setup`，服务端以 SHA-256 摘要校验安装码，和命令行共用 advisory lock、密码规则及原子事务；初始化后拒绝重复注册且不自动登录。初始化每 IP/全实例限流，登录增加规范化邮箱限流，可信代理仅来自 `TRUSTED_PROXIES`，Caddy 覆盖转发头，页面覆盖配置缺失、后端故障、键盘提交及移动端布局。Go race/vet、TypeScript、ESLint、Vitest、Python、桌面及移动端初始化和业务回归均通过。
- 新照片和新 ZIP 使用 `photo-proofing/` 前缀；衍生图沿用原图路径，数据库已有旧 Key 保持读取兼容。隔离私有 SeaweedFS 验证上传、衍生图、ZIP、匿名访问拒绝及项目删除后的对象清理；未迁移或删除历史测试对象。
- 修复七牛云 S3 匿名权限检查误报：兼容 HTTP 400 XML `NotSupportAnonymous`，仅针对七牛云 S3 域名及该明确错误码放行，其他异常仍拒绝。新增 9 个回归场景，后端 `go test ./...`、`go vet ./...` 及镜像编译通过。本地 API 已应用修复；华南七牛云真实连接测试返回 200，完成签名读写、CORS、匿名请求拒绝和测试对象清理，未保存或切换存储配置。
- 七牛云设置补充 S3 地域提示：华南 `z2` 应填写 `cn-south-1`。本地真实连接测试以 `cn-south-1` 通过输入校验，随后返回 CORS 未允许本站 PUT 和 Content-Type；尚未验证密钥及完整读写流程，未保存或切换存储。TypeScript 和该组件 ESLint 通过。
- 将系统设置拆为工作室、水印和对象存储。新安装默认使用服务器本地 SeaweedFS。后台提供阿里云 OSS、七牛云 Kodo、腾讯云 COS 的配置和连接测试。旧对象按原目标继续读取，云桶密钥加密保存。
- 生产构建、TypeScript、ESLint、Vitest 4 项与隔离 PostgreSQL 迁移通过。Playwright 桌面及 Pixel 7 模拟移动端设置和主流程通过，桌面分片上传与权限测试通过，另单独通过了 1,000 张真实存储对象的图库测试。实测 PNG Logo 上传和 WebP 水印预览。
- 两个隔离的私有 SeaweedFS 桶验证签名直传、Worker 处理、存储来回切换和旧图读取。切回本地后删除项目，确认原云配置对应的测试桶已清理。使用测试凭证验证了三家云端点签名和批量删除校验头。本次验收未连接真实云桶。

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
- 修复精修任务生成和排除状态显示。提交事务自动创建待精修任务，历史提交可从「客户选片」补建。客户相册的缩略图和大图均显示「已排除」。本机 Compose 镜像构建通过，桌面与 Pixel 7 模拟移动端验证了草稿不建任务、确认后出现任务、重复提交不重复建任务、补建不覆盖既有任务和排除标记可撤销。Playwright 3 项通过，3 项按配置跳过。TypeScript、ESLint、Vitest 4 项通过。
- 阿里云 OSS、七牛云 Kodo 和腾讯云 COS 的连接测试及保存增加匿名写入检查，与签名读写、匿名读取和测试对象清理一起验证。设置页和 README 补充私有桶配置说明。TypeScript、ESLint、Vitest 10 项通过。新增的 6 项回归测试生成真实格式的签名，使用模拟对象存储响应覆盖检查通过、匿名读写拒绝保存和清理命令。实际云桶及本次浏览器端到端流程待验收。
