# 管理后台历史验收记录（2026-09）

> 从现行管理手册归档，保留当时的测试数量、平台限制、schema 与后续计划。当前操作以[服务器管理后台](../guides/server-admin.md)为准；本记录不代表现行版本已重新验收。

## 2026-09 验证记录

以下为 2026-09 的历史验收记录。记录中的 schema 11/117、测试数量和旧库升级说明仅对应当时版本，不代表当前支持边界。当前服务器 schema 27 及恢复要求见[云同步](../architecture/cloud-sync.md)，当前本地 schema 134 见[数据库](../db.md)。

2026-09-17 只读运维角色与任务权限复验批次验证：`npm test` 全部通过（sync-server 119、web 512、db 158 项）；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check`（schema 117）通过；`npm run test:e2e:account` 32 例通过（Chrome，10.0 分钟，含新增的只读运维用例）。本轮新增 `apps/sync-server/test/admin-viewer-role.test.ts` 4 项：只读运维可以读概览/用户/日志/审计，但 9 条管理写路径全部 403（账号写路径带 `READ_ONLY_ROLE`，所有者专属路径则在更前面就拒绝），角色变更不会把只读运维映成普通用户，以及用假 store 驱动任务执行器确认“发起人已无权 → 任务被放弃且处理器不执行”与反向对照（有权时照常执行）。只读运维是 `server_administrators.read_only` 追加式列（默认 0，已有管理员不受影响），schema 版本仍为 11。

2026-09-17 关联排障与维护计划批次验证：`npm test` 全部通过（sync-server 115、web 512 项）；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check`（schema 117）、`npm run test:scripts` 通过；`npm run test:e2e:account` 31 例通过（Chrome，10.0 分钟）。本轮新增 `apps/sync-server/test/admin-troubleshooting.test.ts`（3 项：按账号与动作筛选日志且两个账号不互相混入、非法时间边界与超长用户名拒绝而不是静默忽略、任务按账号筛选且无目标账号的任务不出现）、`apps/sync-server/test/backup-retention.test.ts`（4 项：只删校验成功的旧备份且保留最新、未通过校验的一律保留并列出、份数非法时拒绝而不是当“全删”、预演不删文件、非备份目录被跳过）与 `apps/sync-server/test/maintenance-plan.test.ts`（4 项：跨字段规则、自由文本与 URL 两种格式、环境变量覆盖同样受检）以及 `apps/web/test/admin-time.test.ts`（6 项：IC 与本地时间双向转换、空值不等于 0、不可解析值不发给服务端、反向区间提示）。保留策略另在命令行实际跑过：`server:backup` 两份 → `prune-backups --keep 1 --dry-run`（删 0）→ `prune-backups --keep 1`（删 1、保留最新、写入含删除项与大小的维护记录）。本轮仍只新增追加式可空列（`server_backup_records.retention_json`）与设置项，schema 版本仍为 11。

2026-09-17 运行概览趋势图与告警闭环验证：`npm test` 通过（sync-server 104、web 506 项）；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check`（schema 117）通过。本轮新增 `apps/sync-server/test/admin-alert-lifecycle.test.ts` 4 项（管理 API 上的静默 → 撤销静默 → 确认、审计含原因与到期时间、已静默不计入 `active`、静默期内记 `skipped`、活动与恢复各通知一次）与 `apps/web/test/admin-trend.test.ts` 4 项（柱子不出视图框、未采样的桶不编造高度、空区间不除零、合计/峰值/峰值时间）。仍只新增追加式列（`admin_alerts.silenced_until/silenced_by/silence_reason`）与一条设置项，由启动时 `ensureColumn` 补齐，schema 版本仍为 11。

2026-09-17 后台可靠性批次验证：`npm test` 全部通过（core 128、db 158、logger 7、sync-server 100、web 502 项，共 65 个 web 测试文件）；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check`（schema 117）、`npm run test:scripts` 通过；`npm run test:e2e:account` 31 例通过（Chrome，10.0 分钟）。本轮新增 `apps/sync-server/test/admin-reliability.test.ts`（12 项）：重试/取消的属主与受保护账号拒绝、幂等键绑定账号与并发只执行一次、任务 `outcome` 表与“执行完成但校验发现问题”事件、运行中检查点（轮询任务记录看到 `checkpointAt` 后再取消）、重启后从中断点续跑、重启时自动调度排队与恢复任务、备份健康三种时间点、告警“异常 → 正常 → 异常”仍为待确认；邀请页 E2E 扩到三页来回，并在临时改回“总是重置游标”后确实失败。本批仅新增追加式列（`admin_alerts.bad_streak`、`admin_idempotency.actor_account_id/state`），由启动时 `ensureColumn` 补齐，schema 版本仍为 11。

2026-09-17 后台一期（A–D）验证：单元/集成测试全部通过（`npm test`：core 17、db 17、logger 1、sync-server 12、web 65 个测试文件；sync-server 88 项、web 502 项）；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check` 通过；`npm run test:e2e:account` 通过账号与管理后台用例（Chrome，31 例）。本轮新增或改写了管理后台用例：独立 URL 与刷新/返回、用户详情写操作与 STALE_WRITE、审计可读句子与筛选、会话按会话分页与撤销报告、任务中心与结果详情、邀请分页与策略回显、跨标签退出提示、管理登录不创建记账会话。服务端另覆盖：轻量就绪探测、失败响应 requestId 与日志关联、幂等键重放/冲突/非法格式、任务参数白名单与属主专属任务、恢复演练、审计导出脱敏、撤销未使用重置码写审计、自己账号会话撤销（保留当前会话），以及告警需连续两次异常才生效。

2026-09-10 后台完善验证：608 项单元/集成测试通过，Chrome、Edge 各 9 项账号/后台 E2E 通过；类型检查、Lint、服务端/Web 构建及发布一致性检查通过。新增覆盖注册策略回显、邀请分页/筛选、连接重试、附件配额读取失败保护、设备搜索/撤销、校验问题展示、重置码到期隐藏、管理请求超时不重放。此轮不更改 schema、不重启实际服务、不清理用户数据；构建仍有原有 ledger 大分块提示。下方 2026-09-09 为历史验证记录。

当时 schema 11（`server_management_ops_v11`），包含一次性密码重置码摘要表、托管凭据表、维护任务、备份记录、指标分桶、同步诊断事件、告警、幂等请求记录与管理失败记录表。本轮新增的列是追加式的（告警的连续异常计数、幂等记录的发起账号与处理状态），由启动时的 `ensureColumn` 补齐，**当时不改变 schema 版本**，旧库可直接升级。从 schema 6/7/8/9/10 追加式升级，保留所有者、accountId、注册策略、凭据、账本绑定和数据。服务器备份当时允许这些可升级版本，恢复后下次启动升级；未知结构停止启动，不自动清库。通过恢复工具恢复备份时撤销所有旧会话、清除未完成登录及重置码，防止已使用的凭据恢复生效；用户需重新登录。

服务端与 Web 应成套更新。旧客户端可能不认识 `owner` 角色，桌面客户端也应升级。本轮没有重启用户服务、部署远端或迁移用户实际数据。

2026-09-09 验证：601 项单元/集成测试通过；类型检查、Lint、Web 和服务端构建、发布一致性检查通过；Chrome 的 13 项原有记账流程通过；Chrome、Edge 各通过 4 项账号/管理流程。测试覆盖后台不申请账本持久存储或创建账本 IndexedDB、越权拒绝、角色撤销、审计失败回滚、旧备份恢复、跨标签退出、独立 Cookie，以及密码恢复的单次消费、过期、并发兑换、旧会话/待完成登录失效和恢复备份后凭据不复活。Web 构建仍提示 ledger 分块大于 500 kB；桌面 Rust 安装包未重新构建。

命令：`npm test`、`npm run typecheck`、`npm run lint`、`npm run build:web`、`npm run build -w @zichan/sync-server`、`npm run test:e2e`、`npm run test:e2e:account`。本机用 `PLAYWRIGHT_EXECUTABLE_PATH` 指向 Chrome/Edge；默认 Playwright 浏览器未安装时，应指定已安装浏览器或先安装测试运行时。测试使用临时服务器和隔离浏览器资料。

本机没有 Docker 与真实 PostgreSQL/Redis，容器相关改动（镜像以非 root 运行、Compose 健康检查指向 `/api/ready`、CI 容器 job 对 `/state/server` 的写权限断言）本轮只做代码与配置核对，未实跑镜像；这些由 CI 的容器 job 覆盖，迁移类脚本用 fixture + CI service job 覆盖，不在本机声称已对真实库验证。

容器与运行维护：镜像以非 root 用户运行，只把数据卷 `/state` 视为可写；Compose 的健康检查打 `/api/ready`（轻量），注册策略默认 `invite`。自动备份由标准入口监督进程按维护窗口停服执行（容器需额外挂载可写备份卷）；手动备份、校验、恢复与所有者恢复继续由部署侧维护程序执行（`npm run server:backup`、`server:verify-backup`、`server:restore`），后台只登记与展示结果；后台不提供清库、删除账号、远程停服或数据库替换。

早期原记账 E2E 曾在用例通过后发生 Windows 测试服务退出等待，核对测试 PID 与启动时间后仅停止该测试进程。新版已改为每例独立的进程内服务器 fixture，不复用用户服务，也不依赖外部进程树清理。

## 当时的后续范围（2026-09）

本轮补齐（一期末期）：管理后台按页面拆分并拥有独立 URL；用户详情页集中写操作；审计服务端筛选与受控导出；会话按会话分页并逐项报告撤销结果；任务中心与异步校验；指标、同步诊断、告警与系统设置页；管理登录不再创建记账会话。

网页版设置提供“退出记账账号”，锁屏提供“退出并切换账号”：撤销记账 Cookie、清理内存凭据、关闭账本并锁定密钥，保留配置及分账号加密缓存，不撤销管理 Cookie；其他记账标签页同步锁定。断网退出标记服务端撤销未确认。现已接入主存储账号分区，退出后可以登录其他账号，不需清除网站数据。

记账 E2E 已改为真实账号注册、登录和缓存解锁，不再模拟旧本地模式。账号 E2E 单独覆盖初始化、登录、退出、重新解锁及换账号缓存隔离。

当时尚未交付的事项包含管理员 MFA、所有权转移、浏览器下载整套服务器备份、归档与长期保留策略、告警历史趋势和按维护窗口自动执行。其后管理员 MFA 与维护窗口自动执行已实现；现行交付范围和待办以[后台优化路线图](../planning/admin-experience-roadmap.md)为准。
