# 文档目录

文档默认使用中文。先阅读现行说明；旧版设计和按日期记录的验收材料用于追溯当时决策，不能代替当前行为与验收。项目安装和开发命令见[项目 README](../README.md)。

本轮核对日期：2026-12-11。当前版本字段为 `1.1.0`，本地账本 schema 134、服务端 schema 27；正式兼容边界统一见[数据库](db.md#10-迁移兼容边界)，最新升级证据见下方按日期列出的验收记录。文档核对不代表重新执行全部平台验收。

## 现行使用说明 `guides/`

- **物品资产：**[整理、使用与维护](guides/physical-items.md)。

- **Web 与账号：**[Web 应用](guides/web.md)、[账号入口](guides/web-account-v2.md)、[快速打开与性能统计](guides/ledger-startup.md)、[注册与资料](guides/account-registration.md)、[账号安全](guides/account-security.md)、[周期报告与记账提醒](guides/reports-and-notifications.md)、[离线应用](guides/offline-app.md)。
- **账本与界面：**[账本保护](guides/ledger-protection.md)、[数据保护界面](guides/data-protection-ui.md)、[卡片与信息分组](guides/card-system.md)、[移动端页面与操作](guides/mobile-ledger.md)、[智能预选分类](guides/smart-category-defaults.md)、[本机截图识别](guides/local-order-ocr.md)、[从附件提取交易信息](guides/attachment-capture.md)、[平台订单与发票提取规则](guides/capture-platform-rules.md)、[分类选择器](guides/category-picker-layout.md)、[图标](guides/entity-icons.md)、[交易对象与平台](guides/payee-platform-design.md)。
- **客户端与管理：**[桌面端](guides/desktop.md)、[电脑端账本工作台](guides/desktop-ledger.md)、[首页日历与生日提醒](guides/home-calendar.md)、[资金账户与默认收支](guides/accounts-and-reconciliation.md)、[账单与还款](guides/bills-and-repayments.md)、[服务器管理后台](guides/server-admin.md)。

## 架构与数据 `architecture/`

- **存储和同步：**[持久化层](db.md)、[云同步](architecture/cloud-sync.md)、[账本副本架构](architecture/ledger-replica-architecture.md)。
- **计算和资产：**[转换与成本](architecture/conversion-display.md)、[物品与配件](architecture/fixed-asset-components.md)、[游戏记录](architecture/game-record-design.md)。
- **诊断：**[日志](architecture/logging.md)、[后台可观测性与宿主机探活](guides/observability.md)。

`db.md` 留在文档根目录，因为发布一致性检查直接读取该文件。

## 部署与发布 `deployment/`

- **服务器：**[Linux Docker 首次安装与生产部署](deployment/production-deployment.md)、[生产签名包自更新](deployment/production-self-update.md)、[Linux 测试机一键自更新](deployment/self-update-linux.md)、[自动备份执行器](deployment/backup-executor.md)；旧设计见[历史 1.0 升级方案](deployment/production-upgrade-1.0.md)。
- **反向代理：**[Cloudflare + 1Panel 完整配置与真实 IP](deployment/cloudflare-1panel-proxy.md)。
- **客户端更新：**[桌面与 Android 签名更新](deployment/client-self-update.md)。
- **桌面安装包：**[Windows 便携版](deployment/desktop-release.md)、[Windows 安装版](deployment/windows-installer.md)、[Linux 桌面版](deployment/linux-desktop-release.md)。
- **便携随包说明：**[启动、数据目录与手动升级](portable/README-便携版.txt)。历史发布包见 [0.2.0 本地发布包](deployment/local-release-0.2.0.md)。

## 验收记录 `acceptance/`

- **发布和性能：**[浏览器账本性能基线](acceptance/browser-ledger-scale-benchmark.md)、[0.7.5 发布验收](acceptance/release-0.7.5.md)、[2026-09 早期交付验收](acceptance/release-readiness.md)、[Windows 本机历史验收](acceptance/native-desktop-acceptance.md)。
- **重构升级：**[2026-12-11 Linux 与 Windows 本地数据升级验收](acceptance/refactor-linux-2026-12-11.md)。
- **安装器升级：**[2026-12-11 MSI / NSIS 旧账本、附件与设置升级验收](acceptance/windows-installer-upgrade-2026-12-11.md)。
- **桌面在线升级：**[2026-12-11 AppImage 1.x 在线升级与旧数据保留](acceptance/desktop-online-update-2026-12-11.md)，覆盖 1.0.4 → 1.0.5 → 1.1.0，列出 Linux JIT 环境限制和未覆盖平台。
- **部署和副本：**[生产镜像验收](acceptance/production-deployment-acceptance-2026-10-28.md)、[三节点验收清单](acceptance/three-node-acceptance.md)、[五逻辑节点跨机预验收](acceptance/five-node-acceptance-2026-10-28.md)、[节点路由与压力验收](acceptance/replica-routing-and-scale-acceptance.md)。
- **早期账号与管理：**[2026-09 账号入口验收](acceptance/web-account-2026-09.md)、[2026-09 管理后台验收](acceptance/server-admin-2026-09.md)。从现行手册归档，保留当时的测试数量与未覆盖项。

## 规划与实施记录 `planning/`

此目录同时保留设计依据、实施记录和未完成设想，不能把整篇方案都作为当前待办。

| 材料 | 状态与现行入口 |
| --- | --- |
| [本地订单识别与智能分类](planning/local-order-capture.md) | 早期分阶段方案，独立私密号码与强制脱敏条款已被替代；使用[附件指南](guides/attachment-capture.md) |
| [附件交互设计](planning/attachment-interaction-design.md) | 已实施的设计依据；后续交互以[附件指南](guides/attachment-capture.md)为准 |
| [统一日期与日历](planning/unified-date-and-daily-calendar.md) | 主体已实施，区间草稿／成对确认仍待实施；使用[首页日历](guides/home-calendar.md) |
| [电脑工作区重设计](planning/desktop-workspace-redesign.md) | 已实施，物品列排序也已交付；使用[电脑端工作台](guides/desktop-ledger.md) |
| [移动端页面组落地](planning/mobile-pages-implementation.md) | 已接入的交付记录；使用[移动端指南](guides/mobile-ledger.md)，真机验收独立进行 |
| [2026-10-17 手机视图审查](planning/mobile-view-review-2026-10-17.md) | 历史问题与改造依据，后续页面组已落地 |
| [管理后台日志工作区](planning/admin-log-workspace.md) | 已实施的归并记录；使用[管理手册](guides/server-admin.md)与[可观测性](guides/observability.md) |
| [管理后台路线图](planning/admin-experience-roadmap.md) | 阶段记录与后续设想；通知渠道表单、备份执行器已交付，按条目区分 |

## 旧版设计 `legacy-design/`

- **数据与记账：**[数据模型设计背景](legacy-design/data-model.md)、[账号模式实施](legacy-design/account-mode-implementation.md)、[记账初始化与账户规则](legacy-design/ledger-experience-plan.md)。
- **同步与管理：**[同步提交图](legacy-design/event-sync-design.md)、[管理后台方案](legacy-design/server-admin-plan.md)、[管理员预览方案](legacy-design/admin-ledger-preview-plan.md)、[重构实施记录](legacy-design/refactor-implementation.md)。
- **Web 与移动端：**[图表决策](legacy-design/web-chart-plan.md)、[视觉密度整改](legacy-design/web-visual-density-plan.md)、[手机适配](legacy-design/mobile-web-adaptation-plan.md)。

## 过程与版本

[反复问题与设计经验](lessons-learned.md)汇总跨版本复发的问题和新项目的避坑清单。[工作日志](worklog.md)保留重要操作、当时的验证证据及历史路径；这些记录不代表当前状态。[发布说明](release-notes.md)记录版本变化。两者留在文档根目录，便于查找。

功能或操作步骤变化时更新对应现行文档；运行日志、测试截图、构建缓存、个人 memory、数据库快照和密钥不提交到仓库。`.github/` 是 CI 配置，`.agents/` 和 `.codex/` 保存设计工具及钩子；它们的下载运行时由 `.gitignore` 排除。
