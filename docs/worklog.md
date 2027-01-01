# 工作日志

记录项目的重要改动、原因与验证方式，按时间倒序排列。旧条目反映当时状态；现行行为以对应主题文档和代码为准。历史条目提到的已删除文件仍可从 Git 历史查看。

## 2027-01-01 — 移动端商家/标签改为弹窗面板、保留键盘态保存底栏并支持流水按金额搜索

- **背景**：移动端记账时点击商家输入框会直接弹出输入法，且因 `onSuggestionsMouseDown` 在触屏上放行失焦，第一次点选商家仅收起输入法、第二次才能选中；`PayeePicker`/`LocationPicker` 缺少 `onClick` 导致偶发点击面板出不来；选完标签后若输入框未失焦，软键盘规则将 `.zc-dialog-foot` 隐藏导致确认按钮消失；流水快速搜索未匹配金额字段。
- **改动**：
  - `apps/web/src/ui/PayeePicker.tsx` 与 `apps/web/src/ui/TagPicker.tsx`：移动端（`useCompactView()`）改为触发按钮 + `ActionSheet` 弹窗选择面板，打开时不自动聚焦搜索框，点选常用商家/场景或勾选标签不弹输入法；面板内提供按需搜索与新建入口。桌面端保留行内 combobox 并补齐 `onClick` 重开及触屏选完主动 `blur()`。
  - `apps/web/src/ui/picker-dismiss.ts` 与 `apps/web/src/ui/LocationPicker.tsx`：点击建议项不再在触屏上跳过 `preventDefault()`，放行关联 `<label htmlFor>` 防止误关，延长内部交互保护窗口至 `600ms`，并给 `LocationPicker` 补齐 `onClick` 与触屏选完 `blur()`。
  - `apps/web/src/styles/screens.css` 与 `apps/web/src/styles/mobile-base.css`：将 `html[data-keyboard-open="true"]` 下的 `.zc-dialog-foot` 从 `display: none !important` 改为紧凑内边距，保持保存按钮始终可见可点；移动端 `ActionSheet` 最大高度对齐 `--zc-vvh`。
  - `packages/db/src/repository/query-filters.ts`、`apps/web/src/screens/Transactions.tsx` 与 `apps/web/src/screens/transactions/AdvancedQueryBuilder.tsx`：流水 `search` 增加 `amount` / `transfer_amount` / `gross_amount` 模糊匹配与合法正数精确 `Decimal` 等值匹配（支持 `900.00`、`¥18.5` 等），并更新搜索框提示文案。
  - `packages/db/test/transaction.test.ts` 与 `apps/web/test/picker-dismiss.test.ts`：补充金额搜索与选择器交互契约测试。
- **验证**：`npm run build -w @zichan/db`、`npm run typecheck`、`npm test -w @zichan/db -- test/transaction.test.ts` 及 `npm test -w @zichan/web -- test/picker-dismiss.test.ts test/mobile-viewport.test.ts` 全部通过。

## 2026-12-29 — 物品资产清单默认仅显示使用中并在设置页提供开关

- **背景**：物品资产清单原先默认展示全部状态（含闲置与已处置物品），日常查看当前在用物品时容易被历史已售出或清退记录干扰。
- **改动**：
  - `packages/core/src/fixed-workspace.ts`：在 `FixedWorkspacePreferences` 中新增可选字段 `defaultActiveOnly?: boolean`（缺省为 `true`）、`fixedDefaultActiveOnly()` 辅助函数与 `parseFixedWorkspace` 校验，并支持 `defaultFixedFilters(activeOnly)`。
  - `apps/web/src/fixed-inventory-preferences.ts` 与 `apps/web/src/ui/FixedInventory.tsx`：物品清单默认按 `defaultActiveOnly` 设为仅筛选「使用中」（`status: 'active'`）；从提醒入口进入（`initialAttention`）或勾选「查看已归档」时自动放宽为全部状态；「清除筛选」按当前默认状态重置。
  - `apps/web/src/ui/FixedSettings.tsx` 与 `apps/web/src/screens/Settings.tsx`：在设置页新增「物品资产」卡片及「物品清单默认仅显示使用中的物品」开关，通过 `updateFixedWorkspace` 随账本同步并在切换时清除当前标签页筛选缓存以立即生效。
  - `packages/core/test/fixed-workspace.test.ts` 与 `apps/web/test/fixed-inventory-preferences.test.ts`：补充默认状态、关闭开关、待处理入口与会话缓存清理单元测试。
- **验证**：`npm run build`、`npm run typecheck`、`npm test -w @zichan/core -- test/fixed-workspace.test.ts` 及 `npm test -w @zichan/web -- test/fixed-inventory-preferences.test.ts test/fixed-inventory.test.ts` 全部通过。

## 2026-12-29 — 编辑记账流水金额时自动联动更新一对一全额关联的物品资产金额

- **背景**：物品资产的卖出、购买、维修、耗材和使用费用等记录将金额独立保存在 `fixed_asset_event` / `fixed_asset_consumable` 的 `amountBase` 及 `fixed_asset_cashflow_link` 中；此前在记账页修改关联流水金额（如将物品卖出收款从 `180` 改为 `100`）时，`saveTransactionAggregate` 未联动更新或校验物品资金关联，导致物品资产仍显示旧金额并触发一致性体检报「物品资金关联合计超过来源流水金额」。
- **改动**：
  - `packages/db/src/services/transaction.ts`：在 `saveTransactionAggregate` 中新增 `planFixedCashflowSync`，与流水写入在同一事务与审计批次中执行：
    - 当流水仅关联 1 条物品事件/耗材且原先为全额关联时，修改流水金额自动同步更新 `fixed_asset_cashflow_link` 的 `sourceAmount` / `amountBase` / `fxRateSnapshot` 以及对应 `fixed_asset_event`（含 `operating_cost` 的 `operatingCostJson.billedAmount`）或 `fixed_asset_consumable` 的 `amountBase` 与金额表达式；跨币种场景按冻结汇率换算并按物品记账币种精度舍入；撤销流水修改时也会自动还原。
    - 当流水存在部分分配或拆给多个物品资产时，不覆盖各物品金额；若修改后金额低于已分配合计则拦截保存并提示先调整物品资金关联。
    - 禁止在仍关联物品资产时直接修改流水类型或币种。
  - `packages/db/test/fixed-cashflow-sync.test.ts`：新增单元测试覆盖一对一全额卖出/耗材/使用费用同步与撤销、跨币种按冻结汇率换算、部分与多物品分配保护、类型/币种修改拦截及 `checkConsistency` 一致性校验。
- **验证**：`npm run typecheck`、`npm run build` 及 `npm test -w @zichan/db`（31 个测试文件、259 项测试）全部通过。

## 2026-12-21 — 修复安卓软键盘弹起时误判横屏导致底栏未隐藏及底部露底色块

- **背景**：在安卓浏览器（带底部地址栏与五排输入法）打开全屏记账弹窗并聚焦商家输入框时，可视高度会被压到小于屏幕宽度（如 `390×350`），`mobile-viewport.ts` 原先用 `window.innerWidth > window.innerHeight` 判断横竖屏，导致把软键盘弹起误判为旋转横屏并把 `baselineHeight` 重置为当前高度，`data-keyboard-open="true"` 未生效，底栏「再记一笔 / 保存」未能隐藏，下方也露出 `body` 的米色底（`--bg`）。
- **改动**：
  - `apps/web/src/ui/mobile-viewport.ts`：改用 `screen.orientation.type` 变化或 `window.innerWidth` 变化超过 80px 判断真正旋转，软键盘压缩高度时不再重置基准高度，稳定触发 `data-keyboard-open="true"`。
  - `apps/web/src/styles/screens.css` 与 `apps/web/src/styles/modals.css`：移动端打开全屏记账/转换/附件弹窗时同步将 `html` 与 `body` 底色切为 `var(--surface)`，消除底部米色色块；统一全站弹窗 `.zc-modal-header` 垂直居中对齐（消除标题与「常用 / 完整」、关闭钮高低不齐），并将移动端全屏顶栏上下内边距压缩至 `6px`（软键盘弹起时 `4px`），同时保留 `44px` 触控热区。
  - `apps/web/test/mobile-viewport.test.ts`：补充安卓 `resizes-content` 竖屏高度低于宽度时的软键盘检测与真旋转重置回归测试。
- **验证**：`mobile-viewport.test.ts`（6/6）、`npm run typecheck -w @zichan/web` 与 `npm run lint` 全部通过。

## 2026-12-21 — 网页端零额外请求版本感知、分阶段更新提示与同源同步保护

- **背景**：旧版网页标签页在服务端升级后不会主动轮询 `sw.js`，且必须等 Service Worker 下载完全部资源进入 `waiting` 才弹出「更新此页」横幅；期间若旧版网页抢先拉取新版同步提交（如 `v1.1.9` 的「直接重设余额起点」），会因旧校验规则误判为 `invalid` 并连锁阻塞后续提交。
- **改动**：
  - 服务端响应头搭便车：`apps/sync-server/src/server.ts` 在所有 `/api/*` 响应附带内存常量头 `X-Zichan-Server-Version`，`server-helpers.ts` 通过 `Access-Control-Expose-Headers` 放行，零额外请求开销。
  - 前端版本感知与同步保护：`packages/db/src/http-request.ts` 新增 `onHttpResponse` 观察钩子；`apps/web/src/version-check.ts` 监听响应头中的服务端版本，仅在同源浏览器环境且 `服务端版本 > 当前网页版本` 时记录过期状态并立即唤醒更新；`apps/web/src/sync-orchestrator.ts` 在 `connect` 前后检测到同源网页过期时暂缓拉取与重放（提示先点击顶部「更新此页」），避免旧版误标新版提交为无效。
  - 分阶段更新横幅与切回前台保底：`apps/web/src/ui/OfflineShellStatus.tsx` 收到过期通知立即跳过空闲延迟触发 `registration.update()`，并在 `installing` 阶段即展示「发现新版本 vX.Y.Z，正在后台准备更新…」，就绪后切换为「更新此页」；补充 `visibilitychange` / `online`（10 分钟节流）异步检查保底。
  - 测试：在 `packages/db/test/http-request.test.ts` 与 `apps/web/test/version-check.test.ts` 补充响应头观察、同源/跨源/原生端隔离单元测试。
- **验证**：`npm run build -w @zichan/db`、`npm run typecheck`、`npm run lint` 及 `http-request.test.ts`、`version-check.test.ts`、`sync-orchestrator.test.ts` 全部通过。

## 2026-12-21 — 后台新增邮件模板管理、全局发信外观与定向测试邮件

- **背景**：此前全部邮件模板硬编码在服务端，后台既无法查看、预览或编辑模板，也没有按 SMTP 渠道或模板定向发送测试邮件的入口。
- **改动**：
  - 模板与外观引擎：新增 `apps/sync-server/src/email-templates.ts`（内置 10 套「有本 · 大福帳」模板与 `EmailBranding` 全局配置），扩展 `email-theme.ts`、`smtp-client.ts`（支持 UTF-8 发件人显示名与 `Reply-To`）及 `settings.ts`（`emailBranding` / `emailTemplates`）。
  - 后台接口与事件触发：新增 `apps/sync-server/src/routes/admin/email-templates.ts`（模板读取/编辑/恢复、外观配置、实时预览、草稿/渠道定向测试邮件、邀请码发信、备份提醒发信）；现有验证码、重置码与系统通知统一走模板引擎，新增邮箱验证欢迎信、新设备登录提醒与密码修改安全确认触发器。
  - 管理界面：新增 `apps/web/src/admin/EmailTemplatesPanel.tsx`（接入「系统设置 → 邮件模板与测试」，含变量插入、桌面/手机实时预览与测试发送）；`NotificationChannelsEditor.tsx` 增加 SMTP 卡片内草稿直测；`InvitesPage.tsx` 支持生成邀请码后直接邮件发送。
  - 测试：新增 `apps/sync-server/test/email-templates.test.ts`。
- **验证**：`npm run typecheck -w @zichan/web`、`npm run typecheck -w @zichan/sync-server`、`npm test -w @zichan/sync-server -- test/email-templates.test.ts test/smtp-client.test.ts` 与 `npm test -w @zichan/web -- test/design-scale.test.ts` 全部通过。

## 2026-12-21 — 统一全站可搜索分组币种选择器并优化账户余额起点表单

- **背景**：全站存在四套不同实现的币种选择控件，桌面端 `ValuePicker` 丢失分组、已启用资产仅显示代码而预设资产带中文名且存在 `XRP · XRP` 重复文案、添加账户无法直接启用预设外币；同时新建账户表单中「余额截至 / 当前余额」与全站「起始余额 / 余额起点」术语不一致，编辑账户弹窗中的「修正余额起点」按钮与上方下拉框焦点框及币种文字存在遮挡。
- **改动**：
  - 统一币种选择器：新增 `apps/web/src/ui/AssetPicker.tsx`、`formatAssetLabel` 与 `assetPresetGroupsForScope`（`apps/web/src/assetPresets.ts`），桌面端锚定弹出可搜索分组面板、移动端使用 `ActionSheet`，按 `已启用` 与 `添加法币 / 稳定币 / 加密资产 / Meme 币` 分组，按 `code` 严格去重并消除重复名称；接入账户新建、通用表单（收支/转账/预算/模板/物品/游戏/价格/定投/周期计划）、快速记一笔、设置页及首次引导。
  - 账户表单文案与布局：`AccountSetupPanel.tsx`、`EarlierBalancePanel.tsx` 与引导文案统一使用「起始余额 / 起始时间」；为编辑账户的余额起点行与启用复选框补充 flex 间距（`.zc-account-opening-summary`、`.zc-account-active-toggle`）修复遮挡问题。
  - 测试：新增 `apps/web/test/asset-picker-helpers.test.ts`，同步更新受影响的 Playwright E2E 选择器。
- **验证**：`npm run typecheck` 与 `npm test -w @zichan/web`（151 个测试文件、1124 项测试）全部通过。

## 2026-12-21 — 升级标签选择器为展开式可搜索面板

- **背景**：`TagPicker` 原先常驻平铺最多 20 个标签按钮，未聚焦时也会撑高表单，且超过 20 个后只能搜索，交互与「商家 / 平台」不一致。
- **改动**：
  - `apps/web/src/ui/TagPicker.tsx` 改用与 `PayeePicker` 一致的展开式候选面板（`.zc-payee-suggestions` + `usePickerDismiss`）：平时仅展示已选标签与输入框，聚焦/输入时展开；无搜索词时支持按分组切换、默认展示前 12 个并提供「展开全部（N）」，触屏切换分组/展开时主动收起软键盘且保持面板开启；保留搜索、回车直选、新建标签分组与停用标签恢复。
- **验证**：`npm run typecheck -w @zichan/web`、`npm run lint` 与布局契约测试全部通过。

## 2026-12-21 — 分类关键字词库、自定义关键字、描述自动匹配与「显示全部」快捷切换

- **背景**：分类选择器搜索仅匹配字面分类名，搜 `A4` 等常见实物/品牌词无法命中对应分类；且顶部的「显示隐藏」按钮未计入未启用扩展目录（`catalogOnly`），导致未手动隐藏分类时无按钮可点、只能靠盲搜，也缺少快捷键与键盘直选。
- **改动**：
  - 核心词库与匹配：`packages/core/src/category-keywords.ts` 新增内置高频分类关键字词库、`parseCategoryKeywords`（从 `Category.note` 零迁移解析自定义关键字）、`scoreCategoryMatch`（按名称与关键字相关度打分）与 `matchCategoryByText`；`category-catalog.ts` 的 `categoryOptions` 自动附带合并后的 `keywords`。
  - 分类选择器：`apps/web/src/ui/CategoryPicker.tsx` 与 `apps/web/src/styles/modals.css` 将顶部按钮升级为带边框的「显示全部 (N) / 只看常用」（同时涵盖隐藏与未启用目录），新增 `Alt+H` 快捷键、搜索框 `↑/↓/Enter` 键盘直选、按相关度排序、关键字命中提示（`匹配：A4`）及桌面端底部快捷键提示条。
  - 资料管理与描述自动匹配：`apps/web/src/forms/master.ts` 将分类备注字段升级为「关键字 / 备注」；`apps/web/src/screens/Manage.tsx` 支持按关键字搜索并展示已配关键字；`category-defaults.ts`、`use-category-default.ts`、`EntityFormModal.tsx` 与 `QuickExpenseModal.tsx` 在未手动选分类时自动按描述/备注关键字推荐分类。
  - 测试：新增 `packages/core/test/category-keywords.test.ts`。
- **验证**：`npm run build`、`npm test -w @zichan/core -- test/category-keywords.test.ts test/category-catalog.test.ts`、`npm test -w @zichan/web -- test/category-defaults.test.ts test/responsive-contract.test.ts test/design-scale.test.ts`、`npm run typecheck` 与 `npm run lint` 全部通过。

## 2026-12-21 — 改造「批量修改流水」标签选择交互与追加/移除互斥

- **背景**：批量修改流水原先使用原生 `<select multiple>` 选择追加与移除标签，不支持搜索和新建标签，且允许同时选中同一标签造成预览矛盾、移除列表也会列出所选流水未挂载的无关标签。
- **改动**：
  - 弹窗交互：`apps/web/src/screens/transactions/BatchEditModal.tsx` 将「追加标签」改为复用 `TagPicker`（支持搜索、点选胶囊及直接输入创建新标签）；「移除标签」改为仅列出本次所选流水实际已挂载的标签胶囊并显示出现次数；追加与移除自动互斥联动，预览摘要准确展示新建/恢复标签名。
  - 事务保存：`apps/web/src/screens/Transactions.tsx` 的 `saveBatchEdits` 在批量事务内调用 `resolveTransactionTags` 原子创建或恢复追加的新标签后再写入各条流水。
- **验证**：`npm run typecheck -w @zichan/web`、`npm test -w @zichan/web -- test/responsive-contract.test.ts test/design-scale.test.ts` 与 `npm run lint` 全部通过。

## 2026-12-21 — 账户余额起点弹窗新增「直接重设起点」模式

- **背景**：此前「修正余额起点」仅支持严格核对一致（差额必须为 `0`）的「从更早日期核算」前移流程；当用户在建账户时原起点日期或余额本身填错时，无法凑出零差额且无法直接修正。
- **改动**：
  - 数据库层：`packages/db/src/account-onboarding.ts` 新增 `previewResetOpeningBalance` 与 `applyResetOpeningBalance`，支持在无对账记录、无多币种冲突前提下直接重设余额起点并预览「当前账面余额 → 重设后预计余额（含变动额）」；`packages/db/src/repository.ts` 同步支持跨设备重放直接重设余额起点。
  - 前端界面：`apps/web/src/ui/EarlierBalancePanel.tsx` 保留默认「核对一致前移」模式，新增「直接重设起点」切换按钮、重设效果预览与确认按钮；前移差额不为 0 时提示可切换直接重设。
  - 测试：`packages/db/test/account-onboarding.test.ts` 补充直接重设余额起点、对账记录安全拦截及跨设备同步重放测试。
- **验证**：`npm run build`、`npm run typecheck`、`npm test -w @zichan/db -- test/account-onboarding.test.ts` 与 `npm run lint` 全部通过。

## 2026-12-20 — 优化用户「操作历史」列表可读性、双栏浏览与明细导出

- **背景**：日常保存流水、物品及附件走 `runInAuditBatch`，导致操作历史列表满屏显示「批量操作 · 保存流水及附件 · 1 条变更」，不点进去看不出改了什么；桌面端查看详情时隐藏列表且变更嵌套在两层折叠中；导出 CSV/JSON 也缺少具体对象名与「改前 → 改后」明细。
- **改动**：
  - 提炼与导出模块：新增 `apps/web/src/history-format.ts`，自动从批次日志中提炼主业务对象，将单对象保存直接呈现真实操作标签（`新增 / 修改 / 删除`）与人话摘要（含流水金额、物品名称、关键字段变化及附件数），多对象批次展示代表性条目；修复「新增/修改/删除」筛选与搜索框对批次子日志的匹配；重写 CSV（按业务变更展开明细行，含对象类型、对象名称、操作摘要与 `字段: 改前 → 改后`）与 JSON（补充 `readableSummary` 与 `readableChanges`）。
  - 页面与样式：`apps/web/src/screens/History.tsx` 与 `apps/web/src/screens/history.css` 列表改为双行展示（主摘要 + 关键变化预览），宽屏（`>= 1100px`）点选记录时保持左列表 + 右吸顶详情双栏联动，`BatchDetail` 默认直接展开业务变更与字段对比（仅技术信息与原始快照折叠）。
  - 测试：新增 `apps/web/test/history-format.test.ts` 覆盖单对象提炼、多对象同步摘要、筛选搜索与 CSV/JSON 明细导出。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web -- test/history-format.test.ts test/responsive-contract.test.ts test/design-scale.test.ts`（40 项）全部通过。

## 2026-12-20 — 优化手机端全屏表单键盘弹起空间与商家候选滚动体验

- **背景**：手机端记账弹窗在软键盘弹起时，固定底栏与内层候选框的 `max-height` / `overflow-y: auto` 造成双滚动条嵌套，且商家候选标签被底栏截断；同时确认输入与选择控件的双层朱色焦点框作为有意识别特色保留。
- **改动**：
  - 设计文档：`apps/web/DESIGN.md` 明确记录输入与选择控件保留「朱色边框 + 外扩 2px 朱色轮廓」双层焦点框的设计约定，以及手机端软键盘弹起时临时隐藏全屏表单底栏的交互规则。
  - 键盘空间释放：`apps/web/src/styles/screens.css` 在 `html[data-keyboard-open="true"]` 下临时隐藏 `.zc-entity-modal` 与 `.zc-conversion-modal` 的 `.zc-dialog-foot`，收起键盘后恢复。
  - 商家选择优化：`apps/web/src/styles/responsive.css` 将 `.zc-payee-suggestions` 的固定 `max-height`、内部滚动条与浮层阴影收敛到桌面端（`>= 768px`），手机端随表单正文单层滚动；`apps/web/src/ui/PayeePicker.tsx` 与 `apps/web/src/ui/picker-dismiss.ts` 将「最近使用 / 常用对象 / 按场景浏览」合并为顶部并排三按钮，触屏点击切换模式或场景时主动收起软键盘且保持候选区展开，聚焦输入时自动将字段滚至正文顶部。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web -- test/picker-dismiss.test.ts test/responsive-contract.test.ts test/design-scale.test.ts`（41 项）全部通过。

## 2026-12-20 — 优化数据库页两列对齐与日历周/月视图交互稳定性

- **背景**：数据库页下方左侧用量条与右侧键值表顶部错位且间距失衡；首页日历周视图未显示农历、收支汇总及选中态，且仅列头可点击并直接跳离周视图；月视图收起态因左侧网格 `height: 100%` 随右侧面板拉伸，切换日期时出现格子行高跳动。
- **改动**：
  - 数据库页对齐：`apps/web/src/admin/admin.css` 对 `.zc-admin-monitor-grid > .zc-admin-ops-facts` 移除外边距并增加左分隔线、收紧标签列宽；`MetricTile.tsx` 与 `DatabaseDiagnostics.tsx` 在数值读数与百分比间补齐文本空格分隔。
  - 日历周视图：`apps/web/src/ui/HomeCalendar.tsx` 与 `apps/web/src/ui/home-calendar.css` 为周视图每列补齐农历/节气/节日、休班角标、当天收支汇总、今日与选中态高亮及空态提示；点击整列即可选中该天并同步下方详情，双击或点击列头「日」按钮可进入日视图。
  - 日历月视图防抖动：`apps/web/src/ui/home-calendar.css` 将宽屏收起态月视图改为 `align-items: start` 与固定 `grid-auto-rows: 64px`，右侧详情栏设为固定高度区间（`min-height: 396px; max-height: 460px; overflow-y: auto`），并同步更新 `apps/web/test/responsive-contract.test.ts`。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web -- test/responsive-contract.test.ts test/design-scale.test.ts test/calendar-reminders.test.ts test/admin-list-controls.test.ts`（45 项）全部通过。

## 2026-12-20 — 升级「存储与备份」页双库空间占比与备份范围展示

- **背景**：拆分独立监控日志库后，「存储与备份」页空间组成仍只展示主库 `server.sqlite`，未体现 `observability.sqlite` 的磁盘与 WAL 占用，也未说明默认备份范围（主库与附件纳入、监控日志库跳过）。
- **改动**：
  - 后端：`apps/sync-server/src/routes/admin/settings-audit.ts` 的 `GET /api/admin/storage` 补充返回 `observabilityStorage`。
  - 前端：`apps/web/src/admin/StoragePage.tsx` 升级为统一页头（执行器状态胶囊 + 折叠「备份范围与流程」+ 10s 自动刷新控制）；「空间组成」新增数据卷磁盘占用 `UsageBar`、四项构成水平占比条（主库、监控库、有效附件、回收站/暂存/隔离区）与带「默认备份（纳入/不纳入）」标记的四列明细表；「备份执行状态」「维护计划」「附件清理状态」统一采用连续墨线指标带与两栏明细表。
- **验证**：`npm run typecheck`（全工作区）、`@zichan/web` 设计与响应式测试及 `@zichan/sync-server` 测试全部通过。

## 2026-12-20 — 统一管理后台页头刷新控件、靠左标签对齐与搜索焦点间距

- **背景**：日志页搜索框与下方时间条间距为 0，聚焦外框容易压住下方控件；日志 6 标签被旧 CSS 拉成等分全宽，与运维页靠左紧凑标签不一致；各页面的「刷新」「暂停自动刷新」与状态胶囊分散在页头左侧、时间条下方和子面板内部。
- **改动**：
  - 样式统一：`apps/web/src/admin/admin.css` 为 `.zc-admin-log-quick-query` 增加 `12px` 底部间距，将输入/选择控件焦点态改为贴边朱色边框 + 2px 浅朱光晕（不外溢压住相邻控件）；移除桌面端 `.zc-admin-log-nav` 的 6 等分网格覆盖，使全后台标签统一靠左紧凑对齐（窄屏保持网格适配），并清理已废弃的 `.zc-admin-log-provenance` 等死样式。
  - 页头与刷新控件统一：`apps/web/src/admin/ui.tsx` 新增共用 `RefreshControls`（`[刷新]` + 可选 `[自动刷新：30s / 已暂停]`）；`OperationsPage`、`TrafficPanel`、`StartupTimingPanel`、`DatabaseDiagnostics`、`MonitorPage`、`OverviewPage` 统一将状态胶囊、最近时间与「口径与来源」折叠收进页头左侧，将刷新与自动刷新开关统一收进页头右侧，移除时间条下方和子面板中散落的重复刷新按钮。
  - 其余列表页：`UsersPage`、`SessionsPage`、`InvitesPage`、`JobsPage`、`SyncPage`、`StoragePage`、`AlertsPage` 统一去掉冗长页头副标题与操作指南提示，并将 `[刷新]` 统一置于页头右侧操作区首位。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web` 全部通过。

## 2026-12-20 — 管理后台全列表与日志支持总页数展示及手动跳页

- **背景**：后台所有 7 个分页列表（用户、会话、邀请码、任务、同步事件、备份记录、6 类日志工作区）此前仅使用纯游标分页，无法查看总条数/总页数，也不能手动跳转页码。
- **改动**：
  - 后端存储与路由：`accounts-sessions.ts`（`listUsers`）、`replicas.ts`（`listInvitesPage`）、`admin-ops.ts`（`listSyncEvents`、`listSessionsPage`、`listJobs`、`listBackupRecords`）、`log-workspace.ts` 与 `container-log-source.ts` 统一按当前筛选条件统计并返回 `total`、`page`、`totalPages`，同时支持 `?page=N` 偏移跳转与原有 `?cursor=` 游标分页（向后兼容）。
  - 前端共用分页：`apps/web/src/admin/ui.tsx` 的 `Pager` 新增总条数、总页数、首页/末页按钮和页码跳转表单；`useCursorPager` 优先使用干净的 `?page=N` 查询参数并兼容旧 `?cursor=` 链接；全部 7 个列表页（含 `JobsPage`、`SyncPage`、`StoragePage`、`LogWorkspacePage`）统一接入共用 `Pager`。
- **验证**：`npm run typecheck`（全工作区）、`@zichan/web` 测试与 `@zichan/sync-server` 分页测试（含新增日志页码跳转回归测试）全部通过。

## 2026-12-20 — 精简管理后台顶部结构与口径说明（渐进披露）

- **背景**：运维中心（请求分析、访问分析、打开性能、数据库、主机与采集任务）、运行监控与日志工作区在数据上方堆叠了 7 层元素（含双行标签副标题、时间范围长篇说明、重复的最后读取/响应/采样时间以及面板底部多段解释文字），导致首屏噪点过多。
- **改动**：
  - 共用层：`apps/web/src/admin/ui.tsx` 为 `PageHeader` 新增紧凑同行状态插槽 `meta` 与通用折叠组件 `InfoDisclosure`，并移除 `Loading` 独立打印的「最后读取」行；`WorkspaceTabs.tsx` 与 `LogWorkspaceNav.tsx` 改为清爽单行标签（副标题移至 `title` 提示）；`filters.tsx` 与 `TrendTimeRange.tsx` 移除顶行重复标签与默认摊开的长篇说明，新增 `extra` 同行扩展位。
  - 页面层：统一收敛 `OperationsPage.tsx`、`TrafficPanel.tsx`、`StartupTimingPanel.tsx`、`DatabaseDiagnostics.tsx`、`MonitorPage.tsx`、`LogWorkspacePage.tsx` 的顶部为「单行页头 + 单行标签 + 单行时间/状态条」三层结构，重复时间去重，长篇口径与保留期说明收进 `InfoDisclosure`（默认折叠、按需展开）；`admin.css` 同步收紧间距并新增 `.zc-admin-disclosure` / `.zc-admin-subline`。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web` 全部通过。

## 2026-12-20 — 优化运行监控、请求分析与 SQLite 数据库页图表及宿主信息采集

- **背景**：运行监控的趋势线只有折线和 3 档虚线网格，每条线单独取色，看不出数值大小；样本、均值、峰值散落在不同位置，数值卡与趋势图分离；同时缺少操作系统、CPU 型号与宿主负载字段，请求分析与 SQLite 数据库页也尚未同步新的可视化风格。
- **改动**：
  - 后端采集：`apps/sync-server/src/runtime-stats.ts` 新增 `readHostInfo()`（操作系统名称、架构、主机名、环境、CPU 核数与型号、1/5/15m 负载及主机运行时长，Windows 负载显式返回 `null`），并透传到 `metrics.ts` 的 `process.host`；`admin-ops.ts` 新增 `observabilityStorageBytes()`，随 `/api/admin/resources` 返回监控库文件与 WAL 大小。
  - 前端图表：新增 `apps/web/src/admin/metric-series.ts`（零起点坐标轴、取整刻度、断线分段、状态阈值）、`MetricTile.tsx`（当前读数 + 迷你走势 + 样本/均值/峰值，“放大”在原位展开完整图）、`UsageBar`（占用条，仅超过阈值才变色）；重写 `MetricLineChart.tsx`（面积填充、十字准线与浮层、仅悬停与最新点显示标记、缺失样本断线）。
  - 页面升级：`MonitorPage.tsx` 改用指标带并补齐“运行时与宿主信息”栏；`OperationsPage.tsx` 请求分析页将 4 项核心指标改用 `MetricTile`，并统一请求量/5xx 与 P95/P50 延迟大图配色；`DatabaseDiagnostics.tsx` 升级为主库与监控库双库面板、WAL/可回收页占用条，以及表占用扫描前 8 项水平分布条与所属库标识。
- **验证**：`npm run typecheck`（全工作区）、`@zichan/web` 完整测试（149 文件 1117 项，含新增 `test/admin-metric-series.test.ts`）及 `@zichan/sync-server` 资源与可观测性测试全部通过。

## 2026-12-20 — 将同步服务器日志与监控数据拆分至独立 SQLite 数据库

- **背景与目标**：此前所有高频遥测（HTTP 聚合桶、系统/服务指标、PV、启动耗时）和运行日志（`server_logs`、`obs_login_events`、`sync_events`、`obs_http_events`）与核心业务共享 `server.sqlite`（`synchronous = FULL`），存在单写者写锁争用、fsync 压力和主库备份膨胀问题。
- **主要改动**：
  - 消除跨库依赖：将 `obs_record_context` 字段内联至 `server_admin_audit`、`admin_audit_failures`（`actor_role`、`ip`）、`admin_jobs`（`instance_id`、`request_id`）和 `obs_http_events`（`instance_id`、`user_agent`、`origin`、`ttfb_ms`），并在 `sync_users` 上新增 `last_sync_at` 列以移除 `USER_SORT_OPTIONS.lastSync` / `listUsers` 对 `sync_events` 的相关子查询。
  - 引入独立监控日志库 `apps/sync-server/src/store/observability-schema.ts`（`DATA_DIR/observability.sqlite`，采用 `WAL`、`synchronous = NORMAL`、`auto_vacuum = INCREMENTAL`、独立 `obs_schema_migrations`），启动时若检测损坏则自动隔离为 `.corrupt.*` 并重建，不阻塞主服务启动。
  - 在 `SyncServerStoreCore`、`ObservabilityStore`、`LogWorkspaceStore` 及各 store 模块中建立双 driver 路由：`server_logs`、`sync_events`、`server_metric_buckets`、`system_metric_buckets`、`traffic_page_views`、`startup_timing_buckets` 及 `obs_*` 全部写入 `observability.sqlite`；核心业务表、管理审计（`server_admin_audit`/`admin_audit_failures`）、管理任务与告警（`admin_jobs`/`admin_alerts`）继续留在 `server.sqlite` 以保障强一致事务与备份完整性；监控表裁剪后渐进执行 `PRAGMA incremental_vacuum(200)`，退出时分别 checkpoint 并关闭两库。
  - 更新 `/api/admin/ops/database/current`、`/api/admin/resources`、`/api/admin/database/stats` 与 `databaseTableUsage()` 以同时汇报主库与监控库状态；`createServerBackup` 默认仅快照 `server.sqlite`，并支持 `includeObservability` 按需附加监控库与完整性校验。
  - 同步更新 `docs/guides/observability.md` 并新增 `apps/sync-server/test/observability-database.test.ts`。
- **验证**：`npm run typecheck`（全工作区）通过；`@zichan/sync-server` 受影响的 12 个测试文件（114 项测试，含新增 `observability-database.test.ts`）全部通过。

## 2026-12-13 — 准备 1.1.4 发布

- 将根工作区、六个 npm 工作区、`package-lock.json`、Tauri 配置、`Cargo.toml`/`Cargo.lock`、`installed-mode.json`、`compose.yml`、`README.md` 与生产部署文档默认镜像标签统一更新至 `1.1.4` / `v1.1.4`，并补充 `docs/release-notes.md` `# 1.1.4` 发布说明（本地 schema 134 / 服务端 schema 27 不变）。

## 2026-12-13 — 统一原生端首次打开快照恢复并按服务端 seq 顺序重放历史提交

- 修复 `packages/db/src/sync-types.ts`、`packages/db/src/repository.ts` 与 `packages/db/src/event-sync.ts`：`syncGraph()` 从既有 `sync_replica_acks` 表读取各提交的 `server_seq`（不改 schema），`applyPendingCommits` 批量重放 `pending` 提交时优先按 `server_seq` 排序（无服务端序号时再回退 `createdAt` + `commitId`），确保新设备从头全量重放的冲突判定顺序与服务端增量构建完全一致，避免因客户端时钟偏移选中相反分支导致后续提交被 `blockedBy` 扣留。
- 改进 `apps/web/src/ledger-open-snapshot.ts` 与 `apps/web/src/ui/FirstRemoteLedgerRestoreGate.tsx`：新增 `installOpenSnapshotIntoNativeStore()`，使原生端（Android / 桌面端）在托管密钥登录首次恢复远端账本时与浏览器一致，优先直接下载并验证服务端加密打开快照（`/api/v4/ledger-open-snapshot`）再原子导入本机 SQLCipher 数据库；若服务端返回 404/501/503（旧版服务端或快照不可用），自动回退到按 `server_seq` 排序的完整加密提交验证恢复。
- 补充回归测试：`packages/db/test/event-sync.test.ts`（客户端时钟偏移并发冲突下的全量重放与增量观察者一致性）、`apps/web/test/remote-ledger-join.test.ts`（`installOpenSnapshotIntoNativeStore` 快照导入与同步游标恢复）。

## 2026-12-12 — 准备 1.1.3 发布

- 将根工作区、六个 npm 工作区、`package-lock.json`、Tauri 配置、`Cargo.toml`/`Cargo.lock`、`installed-mode.json`、`compose.yml`、`README.md` 与生产部署文档默认镜像标签统一更新至 `1.1.3` / `v1.1.3`，并补充 `docs/release-notes.md` `# 1.1.3` 发布说明（本地 schema 134 / 服务端 schema 27 不变）。

## 2026-12-12 — 修复 importLedger 写入顺序导致含资金关联/定投批次的账本恢复报「资金流水不存在」

- 修复 `packages/db/src/services/export-import.ts` 中 `importLedger` 的实体导入顺序：
  - 将 `gameCashflowLinks` 与 `fixedAssetCashflowLinks` 移至 `transactions`（及 `fixedAssetConsumables`）之后导入，解决原生端首次从服务器恢复账本或导入 `.zcbak` 备份时因资金流水/耗材尚未写入而触发「资金流水不存在」校验失败的问题。
  - 将 `dcaPlans` 与 `dcaExecutions` 移至 `lots` / `lotConsumptions` 之前导入，避免带 `sourceDcaExecutionId` 的定投持仓批次导入失败。
- 在 `packages/db/test/domain-validation.test.ts` 新增回归测试，覆盖游戏资金关联、物品事件/耗材资金关联与定投来源批次的 `exportLedger` → `importLedger` 往返。
- 校验：`npm test -w @zichan/db`（30 文件 250 项）、`npm run build`、`npm run typecheck` 全部通过。

## 2026-12-12 — 准备 1.1.2 发布

- 将根工作区、六个 npm 工作区、`package-lock.json`、Tauri 配置、`Cargo.toml`/`Cargo.lock`、`installed-mode.json`、`compose.yml`、`README.md` 与生产部署文档默认镜像标签统一更新至 `1.1.2` / `v1.1.2`，并补充 `docs/release-notes.md` `# 1.1.2` 发布说明（本地 schema 134 / 服务端 schema 27 不变）。

## 2026-12-12 — 容器启动器支持镜像感知自动升级与 Worker 自动补齐

- **背景与目标**：此前 `apps/sync-server/scripts/update-launcher.mjs` 仅在 `/state/runtime/current` 不存在时拷贝镜像内置版本，导致 1Panel / Docker Compose 用户拉取新镜像重建容器后仍停留在旧软链版本，或在线更新后重建同版本镜像仍缺少独立 `dist/materializer-worker.mjs`。
- **主要改动**：
  - `apps/sync-server/scripts/update-launcher.mjs`：新增 `syncBootstrapRelease()`，支持通过 `ZICHAN_BOOTSTRAP_RELEASE_DIR`（默认 `/app/bootstrap/release`）读取镜像内置版本并与 `runtime/current` 做语义化比较：
    - 镜像版本更高：在不覆盖已有 `pending.json` 且该版本过渡未尝试过的前提下，暂存镜像版本、原子写入 `pending.json` 与防死循环标记 `image-upgrade-<from>-to-<to>.json`，直接复用现有停服离线备份、校验、60 秒健康检查与失败回滚事务。
    - 镜像版本相同：若镜像含 `dist/materializer-worker.mjs` 而当前运行目录缺失，启动前自动原子补齐。
    - 镜像版本更低：保持当前已安装版本不动，绝不降级。
  - `tools/release/tests/update-launcher-integration.test.mjs`：补充 Linux 软链端到端集成测试，覆盖更高版本镜像自动升级并验证备份、同版本缺失 Worker 自动补齐、旧镜像不降级、以及失败新镜像自动回滚且二次重启不循环重试。
  - `docs/deployment/production-deployment.md`、`docs/deployment/production-self-update.md`：同步更新重建容器与镜像升级说明。
- **验证结果**：
  - `node --check apps/sync-server/scripts/update-launcher.mjs` 与 `npm run lint`（0 errors / 0 warnings）通过。
  - Linux 测试机（`192.168.2.167`）运行 `node --test tools/release/tests/update-launcher-integration.test.mjs tools/release/tests/image-upgrade.test.mjs` 全部通过（含新增 4 场景综合测试，测试临时目录已清理）。

## 2026-12-11 — 准备 1.1.1 发布

- 将根工作区、六个 npm 工作区、`package-lock.json`、Tauri 配置、`Cargo.toml`/`Cargo.lock`、`installed-mode.json`、`compose.yml`、`README.md` 与生产部署文档默认镜像标签统一更新至 `1.1.1` / `v1.1.1`，并补充 `docs/release-notes.md` `# 1.1.1` 发布说明（本地 schema 134 / 服务端 schema 27 不变）。

## 2026-12-11 — 治理服务端容器内存占用放大与补齐内存回归门禁

- **背景与根因**：1.1.0 发布后核查容器内存占用，定位到多处叠加放大因素：① 容器常驻 3 个 Node 进程（`update-launcher` → 备份守护进程 → HTTP 服务进程）加 `hash-offload` 启动即预开的 2 个常驻 Worker；② `server-main.ts` 顶部静态导入 `server.ts` 导致纯备份守护进程也加载完整 4 MB 业务模块；③ 1.1.0 新增的 `LedgerMaterializer` 缓存 16 份明文账本且无定时过期清理、定时报表结果也落入缓存、`materializer-worker.ts` 跨页累积 `decrypted[]` 不释放、每次重放新建/销毁 Worker 易在 Alpine musl 下滞留碎片；④ `compose.yml` 每 30 秒拉起一次 `node -e` 做健康检查；⑤ `system-monitor.ts` 直接读取 cgroup v2 `memory.current` 未扣除 `inactive_file`。
- **主要改动**：
  - `packages/db/src/sync-replay.ts`、`packages/db/package.json`、`apps/sync-server/scripts/build-server.mjs`：新增不含 OPAQUE/HTTP 的 `@zichan/db/sync-replay` 子入口，并在 `materializer-worker.mjs` 构建中排除未使用的 `lunar-typescript`。
  - `apps/sync-server/src/materializer-worker.ts`、`ledger-materializer.ts`、`ledger-preview.ts`、`user-reports.ts`、`server.ts`、`main.ts`：默认并发收口为 1、缓存上限收口为 4 并增加 `unref()` 过期定时清理；定时报表扫描传 `{ cache: false }` 旁路缓存；移除 `decrypted[]` 跨页累积改为逐页返回；改为单 Worker 复用（设 `maxOldGenerationSizeMb: 192`）并在空闲 30 秒后自动销毁，服务关闭时统一释放 per-server `LedgerMaterializer`。
  - `apps/sync-server/src/hash-offload.ts`：改为启动 0 常驻 Worker，按需懒启动并在空闲 30 秒后自动回收（单 Worker 堆上限 64 MiB）。
  - `apps/sync-server/src/server-pid.ts`、`backup.ts`、`backup-supervisor.ts`、`backup-executor.ts`、`server-main.ts`、`scripts/update-launcher.mjs`、`Dockerfile`：拆出轻量 `server-pid.ts` 并延迟加载 `backup.ts` 与 `server.ts`，避免备份守护进程初始化业务模块；为外层守护进程设置 `--max-old-space-size`（`update-launcher` 64 MiB、守护进程 128 MiB）。
  - `compose.yml`、`apps/sync-server/docker-compose*.yml`、`apps/sync-server/src/system-monitor.ts`：健康检查改为 Alpine BusyBox `wget`；`containerMemory()` 扣除 cgroup v2 `inactive_file`（及 v1 `total_inactive_file`）以对齐 `docker stats` 口径。
  - `apps/sync-server/test/hash-offload.test.ts`、`ledger-materializer.test.ts`、`system-monitor.test.ts`、`.github/workflows/ci.yml`：补齐懒启动/空闲回收、缓存定时清理、`cache: false` 旁路、cgroup 工作集计算单测，并在容器 CI 中新增 `wget` 健康检查与空载工作集内存上限（`<= 256 MiB`）门禁。
- **实测与验证**：
  - 本机 Node 26 空载实测（守护进程 + HTTP 服务进程）：HTTP 进程 Private Bytes 由 `73.8 MiB → 44.8 MiB`（-39%）、Working Set 由 `89.8 MiB → 71.8 MiB`；两进程合计 Private Bytes 由 `117.9 MiB → 84.1 MiB`（-29%）。
  - Linux 测试机（`192.168.2.167`，Docker 29.9.2，独立容器对比 `1.0.3` / `1.1.0 修复前` / `修复后`）：
    - 空载 `docker stats`：`1.0.3` `146.9 MiB` / `修复前` `105.6 MiB`（`anon=90 MiB`，旧后台 `memory.current=257 MiB`）→ `修复后` **`91.1 MiB`**（`anon=69 MiB`，新工作集读数 `92 MiB`）。
    - 推入 60 条加密流水 + 连续 5 轮 Worker 重放峰值：`修复前` 峰值 **`314.9 MiB`**（`anon=289 MiB`，`cur=468 MiB`）→ `修复后` 峰值 **`195.8–206.1 MiB`**（`anon=172–182 MiB`），**峰值下降约 35%–38%**。
    - 压测后空闲 40 秒回落：`修复前` 停留在 `159.8 MiB`（`anon=135 MiB`，旧后台 `cur=314 MiB`）→ `修复后` 回落至 **`120.8 MiB`**（`anon=98 MiB`，`pids` 从 30 精确回落到空载 29，新工作集读数 `121 MiB`，较旧后台读数 **-61%**）。
    - Alpine `wget` 健康检查实测返回 `200 / {"ok":true,"mode":"light"}`，测试容器与临时目录已清理。
  - `npm run build -w @zichan/sync-server`、`npm run typecheck`、`npm run lint`（0 errors / 0 warnings）、`npm run release:check`、`npm run test:release`（43 通过 / 8 项 Linux 专用跳过）及 `sync-server` 定向回归（7 文件 33 项，含真实打包 `backup-supervisor.test.ts`）全部通过。

## 2026-12-11 — 1.1.0 正式发布

- 将根包、六个 npm 工作区、npm/Cargo 锁文件、Tauri 配置和安装标记统一为 1.1.0；Compose 默认镜像、首次安装命令及随包示例同步更新。本地 schema 134／服务端 schema 27 不变，历史验收中的基线与测试构件版本不改写。
- 将 1.0.4 发布后尚未发布的在线更新、服务端兼容、模块重构、查询与启动优化归入独立的 1.1.0 发布说明，保留已发布 1.0.4 的功能记录。明确旧客户端手动引导、桌面签名更新需单独配置、Linux JIT 限制和测试构件不能替代正式资产。
- 发布前版本／标签一致性、文档链接和差异格式检查通过；发布回归在 Windows 为 43 项通过／8 项平台条件跳过，前一轮已在指定 Linux 测试机补齐这 8 项；启动脚本回归 16/16 通过。工作区、Rust、类型和 lint 复用本轮已有通过结果，标签流水线还会重新执行完整发布门禁。
- 正式发行走现有 `v1.1.0` 标签流水线，分别构建 Windows 便携、MSI/NSIS、Linux deb/AppImage、Android、签名服务端更新包和容器镜像，全部校验通过后才公开 Release。本机临时密钥、合成账本和测试包继续留在忽略目录。
- 已于北京时间 21:25:51 公开 [v1.1.0](https://github.com/602star/zichan/releases/tag/v1.1.0)，标为 Latest；标签指向 `b521f9c32aa250b140fbdbc89d0f7c292e5509da`。[正式流水线](https://github.com/602star/zichan/actions/runs/48784272384) 16 个任务全部成功，包括完整工作区覆盖率、浏览器与账号端到端、Rust/schema 契约、容器，以及 Windows MSI/NSIS 和 Linux 包生命周期验收。
- Release 共 17 项资产，正式包由 CI 重建。CI 读取完整包字节校验；发布后下载清单与旁车，对照 GitHub 上传资产摘要复验五个桌面包，并用仓库生产 Ed25519 公钥验证服务端与 Android 清单签名及包摘要，确认发布说明和 Latest 指向一致。复核记录留在 `.tmp/release-1.1.0/verification.json`，正式构件哈希与前一轮临时密钥测试包分别保存。
- 已发布镜像为 `ghcr.io/602star/zichan-sync@sha256:f750560e1bf61a7d9f4ec67e6a5646f36bdf96d5aa2727ddeaab457ef9afea52`，流水线完成 Cosign 签名与身份校验；本轮发布没有执行服务器部署或替换用户已安装客户端。

## 2026-12-11 — 打包并实测 1.x 桌面在线升级

- 在指定 Linux 测试机的独立 XDG、原生 Tauri 窗口及回环 HTTPS 更新源中，以已发布 1.0.2 创建密码账本、支出、物品、PNG/PDF 凭证和非默认设置。手动替换一次为含修复的 1.0.4 时全部 31 个数据文件字节哈希一致；随后由应用内更新器完成 1.0.4 → 1.0.5 → 1.1.0 下载、验签、替换和自动重启。目标运行文件 SHA-256、界面版本与“已安装”记录一致。
- 各步创建实际原生加密备份，独立解密并逐表逐 ID 比对旧实体的所有字段，逐个核对附件明文哈希；原密码、记账／日历设置和设备外观保留。升级后分别新增 9.87、3.21 支出并冷启动再核对；最终 1.1.0 再次预览原 PNG、PDF。错误签名实际下载后被拒绝，1.0.4 程序哈希与原数据保持可用。
- 三个实际版本均构建 AppImage、deb、签名与哈希旁车，核对 318 项服务资源及 Node；构件下载回本机后再次校验。首次打包发现 Rust Tauri 2.11.5 与 JS API 2.12.4 错配，最终保留 Rust SDK、将 JS API 约束为 ~2.11.1，并在发布一致性检查补充版本门禁和回归用例。
- 当前工作区测试 Windows 302 文件、2,043 项通过／1 项 Linux 专用跳过，再到指定 Linux 测试机补跑该专用文件 2/2 通过、无跳过；发布测试 Windows 43 项通过，另外 8 项在 Linux 补跑通过；Rust 29 项及单独 schema 134 契约项合计 30 项完成，类型、lint、发布一致性及文档链接检查通过。真实备份审计与全部首次失败证据保留在忽略目录 `.tmp/client-update-native-20261211/`，收尾已关闭本轮测试进程并恢复暂存的原 bundle 目录。
- Windows 原生启动被自动审批拦截后按用户要求转 Linux。本轮 Linux WebKit 默认 JIT 解锁触发非法指令，关闭 JIT 后完成测试；虚拟画面停滞通过调整窗口尺寸重绘后检查截图。没有将这些限制记为已修复，也未把 deb、Windows 或跨主版本记作本轮实装通过。完整范围、构件哈希、复现入口及失败记录见[在线升级验收](acceptance/desktop-online-update-2026-12-11.md)。没有发布 Release 或操作个人账本。

## 2026-12-11 — 桌面签名在线更新支持 1.x 与跨版本升级

- 移除检查更新后的 `0.3.` 前缀限制，使用 Tauri 更新器的语义化版本比较回调：只提供高于当前版本且没有预发布／构建元数据的稳定目标。支持 1.x 补丁、次版本与跨主版本，按数值比较 1.9／1.10，安装前再次校验目标版本；已检查版本与用户请求版本仍必须一致。
- 桌面平台显式依赖已锁定的 `semver` 1.0.28，未升级依赖版本。新增 5 项 Rust 回归，含真实静态清单反序列化、0.3.x → 1.x、1.x 补丁／次版本／跨主版本、同版／降级／预发布／元数据／非法版本拒绝及当前版本特殊标记；清单测试扩展到 MSI、NSIS、便携 ZIP、AppImage 与 deb，并验证平台、签名字段、文件字节与版本名不一致拒绝。
- 更新[客户端更新手册](deployment/client-self-update.md)、桌面／Linux 指南、便携随包说明与未发布说明。旧客户端仍运行其原有硬编码，需先手动安装一次含本修复的新客户端；远程清单不能解除旧代码限制。新版本仍需 HTTPS 更新源、匹配签名公钥及同通道资产。
- Windows 本机验证：Rust 格式检查、`cargo check --release --locked` 通过；Rust 全量先为 29 通过／1 项需外部 schema 契约而忽略，导出 schema 134 契约后单独补跑该项通过，合计 30 项完成。更新清单 Node 测试 6/6 通过，发布一致性与文档链接检查通过。运行日志留在忽略目录 `.tmp/client-update-1x/`。本轮验证版本策略、清单与编译，不将其记作五种平台安装器／替换重启的实测；手册保留真实安装矩阵与既有历史证据。未打包发布或替换本机已安装应用。

## 2026-12-11 — 清理过时文档与统一现行说明

- 按当前源码、npm 入口、Tauri 配置和发布工作流核对现行手册：统一应用名称、便携包名称、本地 schema 134／服务端 schema 27、邀请注册与显式 Owner 初始化、管理安全路径、局域网 HTTP 及启动器停止范围。更换程序版本不能被误写成要求清空同基线正式数据库。
- 合并 Web 与账本保护中互相冲突的附件说明，统一为本机识别、三种附件保留方式和普通业务号码同步规则；纠正 Stronghold 保存会话而非账号密码、托管服务器具备解密能力，以及操作审计并非同步 outbox 的说明。补齐 Worker 交付方式、CSS Modules 与实际 Android／Windows 发布入口。
- 将管理与账号手册内 2026-09 的详细测试批次分别归档到[后台历史验收](acceptance/server-admin-2026-09.md)和[账号历史验收](acceptance/web-account-2026-09.md)，将旧浏览器首次引导并入历史实施记录；明确已完成规划与仍待实现项，更新[文档目录](README.md)。历史测试数量与未覆盖项保留，不改写成当前验收结果。
- 更新便携包实际携带的 README 与声明标题，手动升级改为新空目录加完整 `data/` 复制，避免残留旧资源触发清单拒绝。核实当前桌面在线更新仍只接受目标 `0.3.x`，在客户端更新手册明确正式版手动升级路径；本轮没有修改更新实现或发布资产。
- 修复工作日志中 181 个被误写为文档目录相对路径的链接。文档链接与锚点检查通过，发布一致性通过（1.0.4／134）；Windows 发布脚本回归 38 项通过、8 项按平台／Compose 条件跳过，再在指定 Linux 测试机的独立目录以 Node 26.13.0 和 Docker Compose 5.7.0 补跑这 8 项，全部通过、无跳过。证据位于忽略目录 `.tmp/docs-cleanup-20261211/`，仅操作隔离合成数据，未修改测试机现有服务或用户账本。

## 2026-12-11 — 补齐 MSI / NSIS 原生旧账本升级验收

- 在独立 Windows runner 中实际安装发布版 1.0.2，使用原生 Tauri 界面建立 SQLCipher 旧账本、两笔支出、带 PNG/PDF 发票的物品，以及账本、日历和设备外观设置；分别覆盖安装包含本次重构的 1.0.4 候选 MSI、NSIS。
- 两种格式均完成原密码解锁、SQLCipher 完整性、旧流水与物品事件比对、附件解密内容 SHA-256 和预览、设置保留、升级后新增记账、冷启动、卸载保留数据、重装再读取。升级、卸载和重装前后逐文件哈希一致；最终两条原生数据用例均通过、无跳过。
- 新增可复用数据验收工作流与原生用例，扩展 VM 脚本 `-NativeData`；修正 WebView2 管理员调试入口与安装器进程树等待，增加安装器客户端等待上限和完整证据。首次 MSI 等待异常主动取消，修正等待后使用相同候选包重跑通过；保留原始运行与最终证据，不改写为首次通过。
- 候选构建、两种格式安装/卸载检查、工作区 302 文件 / 2,043 项测试（1 项 Linux 专用跳过）、本机 lint、语法检查和 Windows 便携打包回归 14/14 通过。记录、构件 SHA-256、数据范围、复现方法及平台范围见[安装器升级验收](acceptance/windows-installer-upgrade-2026-12-11.md)。未安装到本机个人环境，未创建新 Release 或覆盖正式资产。

## 2026-12-11 — 重构后的 Linux 真升级与 Windows 本地数据验收

- 在用户指定 Linux 测试机的独立目录、回环端口与容器中，从真实 `v1.0.3` 基线构建生产镜像。首次实测发现新增 `dist/materializer-worker.mjs` 会被旧更新器白名单拒绝；这不能靠修改新版更新器解决。现将启动实现原样移到 `server-main.ts`，由 `main.ts` 分派服务进程／重放 Worker；签名包恢复为两个兼容的程序路径，无独立 worker 时在线程中执行 `server.mjs`，Docker 继续保留专用 worker。
- 完成真实签名包 `1.0.3 → 1.0.4 → 保留数据以旧镜像强制重建 → 1.0.3 回滚 → 1.0.4 再升级`；另通过篡改包摘要拒绝，以及有效签名但目标启动失败时自动退回 1.0.4 的演练。各步核对 60 条加密流水、附件解密哈希、托管预览、月报 HTML、服务器身份与独立离线备份校验。
- Windows 独立账本同样完成历史服务程序与当前程序的升级、回退和再升级；实际生成的桌面捆绑服务资源也重复通过该流程，不操作私人账本或已安装程序。
- 修复容器 CI 仍要求两个 `.mjs` 的过期断言，增加 bootstrap／运行目录 worker 检查；Compose 交付脚本比较统一换行。新增 server bundle 线程重放与旧签名包路径回归，打包时显式检查维护入口；更新两份自更新手册及开发分支发布说明。浏览器全量另发现四项旧测试断言／等待问题，现按真实引导阶段等待，并按鼠标／触控打开者验证日历焦点，不改日期、时区或转换业务断言。
- Linux 完整 `npm run ci` 通过（302 文件、2,044 项、无跳过）；Windows 修复后完整 CI 通过（302 文件、2,043 项、1 项 Linux 专用跳过）；Linux Compose／启动器专项 8/8 无跳过通过。浏览器常规 152 项和账号 108 项全量覆盖，原始四项失败修正后相关 6 项各复跑两轮，Linux 12/12 通过，Windows 对应复测通过。最终 Linux lint、全仓类型、发布脚本（43 通过、3 项 Windows 专用跳过）、worker／备份进程专项 2/2 及生产镜像构建与三 bundle／非 root／无源码检查通过。范围、原始失败及最终证据见[本次验收记录](acceptance/refactor-linux-2026-12-11.md)。未发布、推送或改写任何已发布资产。

## 2026-12-10 — 按需性能优化：`lunar-typescript` 真懒加载、万级流水 SQL 热点优化与 CSS Modules 渐进迁移

- **`lunar-typescript`（312 kB / gzip 105 kB）真懒加载**：
  - 移除 `packages/core/src/calendar.ts` 顶层静态 `import { Lunar, LunarYear, Solar } from 'lunar-typescript'`，新增 `loadLunarCalendar()`、`isLunarCalendarLoaded()` 与 `subscribeLunarCalendar()` 按需动态加载；未加载时 `calendarDayInfo()` 安全回退仅返回法定节假日与周末且不污染缓存，加载完成后自动清空缓存并通知订阅者。
  - 在 Web 端新增 `apps/web/src/ui/useLunarCalendar.ts` 接入 `CalendarDatePicker`、`DateTimeInput`、`HomeCalendar`、`CalendarEntryEditor`、`CalendarSettings`，并在 `calendar-reminders.tsx`、`packages/db/src/calendar.ts` 与 `apps/sync-server/src/user-reports.ts` 遇到农历事项时自动预加载。
  - 验证构建产物 `apps/web/dist/index.html` 中已彻底移除 `lunar-*.js` 预加载，冷启动首屏静态加载直降 **312 kB（gzip 105 kB）**。
- **基于 `EXPLAIN QUERY PLAN` 实测的大账本 SQL 热点优化（不改 Schema 版本）**：
  - 将 `packages/db/src/repository/query-filters.ts` 与 `read-models.ts` 中的 `COALESCE(record_state, 'active') = 'active'` 改写为可命中 `idx_transactions_record_report_date` 组合索引的 `(record_state IS NULL OR record_state = 'active')`（及非 `active` 直接 `record_state = ?`）。
  - 将 `transactionReportAggregate` 与 `transactionBrowseAggregate` 的 4 路 `UNION ALL` + `NOT EXISTS` 改写为单次索引范围扫描 + `LEFT JOIN transaction_splits / refund_allocations`；将 `accountBalanceAggregates` 的双次全表扫描合并为单次扫描。
  - `npm run bench:transactions` 实测对比：
    - `10k filtered first page`：p50 `6.69ms → 5.18ms`、p95 `7.43ms → 5.99ms`（-22.6%）
    - `100k filtered first page`：p50 `69.20ms → 56.98ms`、p95 `70.13ms → 57.42ms`（-18.1%）
    - `100k six-month aggregate`：p50 `205.98ms → 85.39ms`、p95 `210.70ms → 89.14ms`（**-57.7% / 2.4x**）
    - `100k account balances`：p50 `145.99ms → 126.05ms`、p95 `172.53ms → 127.01ms`（-26.4% p95）
- **全局 CSS 渐进式迁移至 CSS Modules**：
  - 将 `AppearanceSection`（视觉方案与明暗切换）与 `FirstEntryGuideBanner`（新手引导）的样式迁至独立 `AppearanceSection.module.css` 与 `FirstEntryGuideBanner.module.css`，从 `styles/components.css`（-117 行）、`styles/screens.css`（-57 行）及 `screens/settings.css`（-7 行）净删 181 行全局样式（含重复 `.zc-appearance-option` 与死代码 `.zc-theme-paper-swatch`），保留 E2E 语义钩子 `.zc-first-entry-guide`。
- 校验：`npm run release:check`、`npm run build:web`、`npm run build:server`、`npm run lint`（0 errors, 0 warnings）、`npm run typecheck`、`npm run bench:transactions`、`npm test -w @zichan/core`（26 文件 211 项）、`npm test -w @zichan/db`（30 文件 249 项）、`npm test -w @zichan/web`（146 文件 1,096 项）全部通过。

## 2026-12-10 — 深度工程优化：彻底剥离根入口同步/报表依赖、Web 拆包瘦身与重放 Worker 化

- **彻底切断 `@zichan/db` 根入口的同步与 OPAQUE 依赖**：将剩余 61 个测试与脚本文件迁至 `@zichan/db/sync`，并从 `packages/db/src/index.ts` 正式移除 `http-request`、`http-transport`、`event-sync` 与 `sync-types` re-export。
- **`@zichan/core/reports` 子入口剥离与 Web 拆包瘦身**：新增 `packages/core/src/reports.ts` 并在 `packages/core/package.json` 导出 `./reports`（承载服务端周期报表与提醒评估 `report-digest.ts`），迁移 `apps/sync-server/src/user-reports.ts` 及对应测试；在 `apps/web/vite.config.ts` 独立拆分 `opaque`（422 kB）、`lunar`（310 kB）与 `ledger-sync` chunk，使 `ledger-core` 产物由 497 kB（gzip 164 kB）降至 187 kB（gzip 60 kB，-62%），且 0 体积告警。
- **前端大页面子卡片解耦**：从 `Transactions.tsx` 与 `Sync.tsx` 拆出独立子组件 `transactions/VoidedTransactionsCard.tsx` 与 `sync/InvalidCommitsCard.tsx`。
- **服务端托管重放 `worker_threads` 隔离**：新增 `apps/sync-server/src/materializer-worker.ts` 并在 `apps/sync-server/scripts/build-server.mjs` 输出独立 `dist/materializer-worker.mjs`；`LedgerMaterializer` 在提交数达到阈值（默认 50）且存在构建产物时自动在独立 Worker 线程执行 Argon2id 解密与内存 SQLite 重放，避免阻塞主事件循环，并补充真实 Worker 卸载回归测试。
- 校验：`npm run release:check`、`npm run test:scripts`、`npm run test:release`、`npm run build:server`、`npm run lint`、`npm run typecheck` 及全工作区 `npm test`（`core`、`db`、`web`、`sync-server`）全部通过。

## 2026-12-10 — 工程减耦深化：单测补齐、`@zichan/db/sync` 全量迁移与 `repository`/`admin` 拆分

- 补齐 3 套确定性单元测试：
  - `packages/db/test/asset-cost-cache.test.ts`：覆盖 `readAssetCostState` 重复读缓存命中、无关表（`payees`）写入不失效、成本相关表写入失效及事务内绕过缓存。
  - `apps/web/test/snapshot-cache.test.ts`：覆盖 `loadSnapshot` 按表粒度缓存失效及 `loadLedgerReferenceData` 低频主数据缓存。
  - `apps/sync-server/test/ledger-materializer.test.ts`：覆盖 `LedgerMaterializer` 并发单飞去重、`headSeq` LRU 命中、新 Commit 推进失效与 `clear()`。
- 完成 `apps/web/src` 与 `apps/sync-server/src` 全部 29 个文件的 `@zichan/db/sync` 迁移，并在 `tools/eslint/eslint.config.mjs` 新增防回流规则，禁止应用代码再从 `@zichan/db` 根入口导入同步传输与协议符号。
- 将 `packages/db/src/repository.ts` 中的重型只读 SQL 报表与流水浏览聚合查询抽入 `packages/db/src/repository/read-models.ts`（`SqlReadModelQueries`），主仓储文件累计从 4,418 行精简至 ~2,350 行。
- 将 `apps/sync-server/src/admin.ts`（1,955 行）拆分为薄装配层与 `apps/sync-server/src/routes/admin/` 下 5 个子域模块（`helpers`、`ops-updates`、`monitoring`、`settings-audit`、`users-invites`）；从 `apps/web/src/screens/Settings.tsx` 拆出独立 `settings/AppearanceSection.tsx`。
- 校验：`npm run release:check`、`npm run test:scripts`、`npm run test:release`、`npm run build:server`、`npm run typecheck`、`npm run lint`、`npm test -w @zichan/core`（26 文件 211 项）、`npm test -w @zichan/db`（30 文件 249 项）、`npm test -w @zichan/web`（146 文件 1,096 项）及 `sync-server` 管理/重放定向测试（4 文件 45 项）全部通过。

## 2026-12-10 — 分三阶段工程架构优化与减耦重构（1A–3C）

- **阶段一（包内垂直拆分、跨端契约统一与架构护栏）**：
  - 跨端契约收口：`@zichan/core` 导出统一 `isLedgerKeyEnvelope` 校验，`@zichan/db` 导出 `PulledCommitRow`，消除 `apps/sync-server` 重复定义；在 `tools/eslint/eslint.config.mjs` 新增架构边界护栏（限制 `@zichan/core` 平台无关、隔离 Web 重型 OCR/WASM/PDF 依赖、禁止 `screens/` 直连底层 `SqlDriver`）。
  - 垂直拆分 `packages/db/src/services.ts`（5,580 行）为 `services/` 下 10 个无环子域模块（`shared`、`conversion`、`master-data`、`transaction`、`compensation`、`reconciliation`、`schedule`、`game`、`fixed-asset`、`export-import`），原文件保留为纯 re-export 桶文件。
  - 拆分 `packages/db/src/domain-validation.ts` 为 `validation/`（`helpers`、`references`、`entities`、`aggregates`），拆分 `packages/db/src/repository.ts` 公共类型、同步投影助手、墓碑预览与 SQL 查询过滤器至 `repository/`。
  - 拆分 `apps/sync-server/src/store.ts`（7,850 行）为 `store/` 下 7 个子域模块（`types`、`schema`、`core`、`accounts-sessions`、`federation`、`replicas`、`admin-ops`），原文件保留 `SyncServerStore` 门面与类型导出。
- **阶段二（控制面与数据面解耦）**：
  - 拆分 `apps/sync-server/src/server.ts`（3,310 行 → 983 行装配层），抽离 `server-helpers.ts` 与 `routes/`（`context`、`group-replication`、`node-replication`、`auth-federation`、`account-profile`、`ledger-sync`）。
  - 新增 `apps/sync-server/src/ledger-materializer.ts` 隔离托管账号密文重放计算，支持并发限流（默认 2）、单飞去重与基于 `headSeq` 的短周期 LRU 检查点缓存，由 `ledger-preview.ts` 委托调用。
  - 拆分 `apps/web/src/db/store.tsx`：将生命周期工具抽入 `lifecycle-runner.ts`，将引导/解锁门禁 UI 抽入 `bootstrap/BootstrapGates.tsx`。
- **阶段三（前端读模型细化、巨型页面切片与同步传输子入口剥离）**：
  - 在 `packages/db/src/asset-cost-service.ts` 为 `readAssetCostState` 增加事务安全的事件驱动缓存；在 `apps/web/src/db/snapshot.ts` 增加按表粒度的读模型缓存与 `useLedgerReferenceData()` 低频主数据 Hook。
  - 将 `Transactions.tsx`、`Sync.tsx`、`Settings.tsx` 按 Feature 目录拆出 `transactions/`（`helpers.ts`、`FirstEntryGuideBanner.tsx`）、`sync/`（`helpers.ts`）、`settings/`（`helpers.ts`、`HealthTile.tsx` + `HealthTile.module.css` CSS Modules 试点）。
  - 为 `@zichan/db` 新增独立同步客户端子入口 `@zichan/db/sync`（`packages/db/src/sync.ts`），并将 `apps/sync-server/src/ledger-materializer.ts`、`apps/web/src/sync-orchestrator.ts` 与 `apps/web/src/sync-auth.ts` 迁至新入口，保留根入口向后兼容。
- 校验：`npm run release:check`、`npm run build:server`、`npm run typecheck`、`npm run lint`、`npm test -w @zichan/core`（26 文件 211 项）、`npm test -w @zichan/db`（29 文件 247 项）、`npm test -w @zichan/sync-server`（阶段一全量 98 文件 479 项 + 阶段二路由/预览/报表定向 62 项）、`npm test -w @zichan/web`（145 文件 1,094 项）全部通过。

## 2026-12-10 — 修复历史同步重放与合并主数据触发重名拦截导致原生端无法恢复

- 修复 `packages/db/src/domain-validation.ts`：在历史提交重放与备份导入上下文（`options.allowInactiveReferences`，由 `withBackupImportContext` 启用）中放行 `DuplicateMasterDataError` 校验，仅在交互式本地新建/编辑时拦截重复主数据，避免移动端/桌面端首次从头重放历史提交（或服务端全量重建打开快照）时因早期或并发创建的重名主数据被标为 `invalid` 并级联触发「父提交无效」。
- 修复 `packages/db/src/master-data-identity.ts`：`duplicateMasterData` 忽略已合并记录（`mergedIntoId`）及已合并候选，避免商户合并（将源商户名写入目标 `aliases`）在备份导入或乱序重放时误触发重名报错，同时保留对目标活跃别名的新建拦截。
- 在 `packages/db/test/master-data-identity.test.ts` 补充回归测试：覆盖商户合并后的备份导出/导入往返，以及双端离线并发创建重名商户后新设备从头全量重放同步提交。
- 校验：`npm test -w @zichan/db`（29 文件 247 项）、`npm run build`、`npm run typecheck` 全部通过。

## 2026-12-07 — 准备 1.0.4 发布

- 将根工作区、全部子包、`package-lock.json`、Tauri 配置与 `Cargo.toml`/`Cargo.lock`、`compose.yml`、`README.md` 及生产部署文档默认镜像标签更新至 `1.0.4` / `v1.0.4`，并补充 `docs/release-notes.md` `# 1.0.4` 发布说明。
- 校验：`node scripts/release/check-consistency.mjs --tag v1.0.4`、`node scripts/release/extract-release-notes.mjs v1.0.4`、`npm run typecheck`、`npm run lint`、`npm run build -w @zichan/web` 与定向单测全部通过。

## 2026-12-07 — 优化报表图表防重叠与列表表头点击排序

- 优化 `apps/web/src/ui/charts.tsx`、`apps/web/src/styles/components.css` 与 `apps/web/src/screens/Reports.tsx`：
  - `TimeTrendChart`（按日/按月/按年期间变化）与 `RankBars` 最小列宽由 `42px` 放宽至 `84px`，金额启用 `nowrap` + 溢出省略与 `title` 悬停提示，消除日期截断和金额跨列重叠。
  - 新增 `HorizontalRankBars` 横向条形排名图，用于报表「物品资产单位净投入」「赛季净收益」「资产转换手续费」及「日常收支」条形视图，默认按数值降序展示前 8 项并支持展开全部，同时兼容物品溢价转卖的正向净收益色标。
- 新增 `apps/web/src/table-sort.ts` 通用表格排序工具（支持 `Decimal` 精确数值、带货币/正负号/单位字符串、ISO 日期与中文排序，空值/未折算自动置底），为报表全部 5 个页签主表（含同步到 CSV/MD/PDF 导出）、报表「流水明细」表以及 `apps/web/src/ui/FixedInventory.tsx` 物品清单表格增加表头点击排序（降序 ↓ → 升序 ↑ → 默认）。
- 优化 `apps/web/src/ui/FixedItemDetail.tsx` 与 `apps/web/src/styles/modals.css`「配件耗材」页签：为可追踪配件与耗材补充显式状态徽标（使用中 / 待安装 / 需更换 / 已更换 / 已丢弃 / 已报废 / 已出售），并将已处置配件与已更换／已丢弃耗材默认折叠到历史分组中，同时补充购入日、更换／丢弃日与净投入／净收益摘要。
- 加固 `scripts/windows/test-installer-vm.ps1`：`Stop-Process -Force` 后补上 `WaitForExit` 并等待残留 `zichan` 进程退出再执行卸载。
- 校验：`npm run typecheck`、`npm run lint` 与 `npm test -w @zichan/web -- test/table-sort.test.ts test/reports.test.ts test/fixed-inventory.test.ts`（3 文件 29 项）全部通过。

## 2026-12-07 — 优化物品资产溢价转卖（净收益）展示

- 在 `apps/web/src/format.ts` 新增 `netMoney`（负数保留 `−` 号、正数不加 `+` 号），并在 `apps/web/src/reportCurrency.ts` 新增 `formatNetReport` / `formatNetNative`。
- 修复物品资产回款超出累计投入（`netCost < 0`）时因 `money()` 取绝对值而将净收益误显示为正支出的问题：
  - 物品详情（`FixedItemDetail.tsx`）、物品卡片（`FixedInventoryCard.tsx`）与清单汇总条（`FixedInventory.tsx`）在净收益场景下动态切为「累计净收益 / 实际净收益」「持有日均收益 / 平均持有收益 / 总体日均收益」，以 `+` 号与正向色（`positive`）展示，并同步修正主指标与使用量指标的单位净收益文案。
  - 清单表格（`FixedInventory.tsx`）、CSV/PDF 导出（`fixed-inventory.ts`）与报表「物品资产」表（`reports.ts`）保留 `−` 负号并以正向色标出。
- 校验：`npm run typecheck`、`npm run lint` 与 `npm test -w @zichan/web -- test/format.test.ts test/fixed.test.ts test/fixed-inventory.test.ts test/fixed-inventory-summary.test.ts test/reports.test.ts`（5 文件 51 项）全部通过。

## 2026-12-07 — 准备 1.0.3 发布

- 将根工作区、全部子包、`package-lock.json`、Tauri 配置与 `Cargo.toml`/`Cargo.lock`、`compose.yml`、`README.md` 及生产部署文档默认镜像标签更新至 `1.0.3` / `v1.0.3`，并补充 `docs/release-notes.md` `# 1.0.3` 发布说明。
- 校验：`node scripts/release/check-consistency.mjs --tag v1.0.3`、`node scripts/release/extract-release-notes.mjs v1.0.3`、`cargo check` 与 `cargo test` 全部通过。

## 2026-12-07 — 修复 Android 新装首屏冷启动白屏竞态

- 在 `apps/desktop/src-tauri/src/lib.rs` 中将移动端插件（`tauri_plugin_biometric`、`tauri_plugin_barcode_scanner`、`tauri_plugin_geolocation`）移入 `app_builder()` 提前注册，并在 `run_platform()` 中对齐 `run_windows()`：先将 `window.create = false`，待 `PortablePaths::from_platform_app`、`install_stronghold` 与 `app.manage(paths)` 全部就绪后再通过 `WebviewWindowBuilder::from_config(...).build()?` 创建 WebView 窗口，避免首次冷启动时 WebView 页面加载与 `.setup()` 里的目录创建/插件 JNI 注册争抢 Android 主线程。
- 在 `apps/desktop/android/MainActivity.kt` 中重写 `onWebViewCreate`，将 WebView 默认底色同步设为当前纸张色（浅色 `#ebe7dc` / 深色 `#1b1a18`），消除冷启动首帧纯白闪烁。
- 校验：`cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`（24 passed, 0 failed, 1 ignored）通过；Android APK 真机构建与冷启动回归仍需在具备 Android SDK/NDK 的 CI 或真机环境验收。

## 2026-12-07 — 准备 1.0.2 发布

- 将根工作区、全部子包、`package-lock.json`、Tauri 配置与 `Cargo.toml`/`Cargo.lock`、`compose.yml`、`README.md` 及生产部署文档默认镜像标签更新至 `1.0.2` / `v1.0.2`，并补充 `docs/release-notes.md` `# 1.0.2` 发布说明。
- 校验：`node scripts/release/check-consistency.mjs`、`node scripts/release/extract-release-notes.mjs v1.0.2`、`npm run build`、`npm run typecheck`、`npm run build -w @zichan/web`、`npm run lint` 以及 `@zichan/db` / `@zichan/web` 同步与快照定向测试全部通过。

## 2026-12-07 — 1.0.1 正式发布

- `v1.0.1` 发布提交为 `6be3622`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47757139519)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows MSI／NSIS 安装卸载验收。
- [1.0.1 正式 Release](https://github.com/602star/zichan/releases/tag/v1.0.1)已公开并确认是最新稳定版，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-07 — 1.0.1 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 1.0.1，更新默认生产镜像标签及发布说明；数据库保持本地 schema 134、服务端 schema 27。更新手动同步的账目优先／后台附件边界及同步页状态说明。
- 新增跨越 50 条批次边界的 55 条依赖提交链回归，验证完整应用、无冲突／无效／待处理残留及重复同步幂等；数据库 243 项、Web 1084 项测试通过。全仓类型检查、lint、服务与 Web 生产构建通过。
- 对齐同步明细折叠区新标题，并将登录失败断言限定到顶部即时提示，保留 HTTP 503／403、服务器身份变化和会话隔离验证。跨服务器同步、三站收敛、管理预览、多服务器登录、首启、纸张主题和设备矩阵共 13 项浏览器用例完成复验，均通过；已检查同步页截图，证据留在忽略目录。
- 完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-07 — 优化 Web 端同步性能、拆分附件锁并修正未收敛状态展示

- 修复 `apps/web/src/db/attachment-storage.ts` 中 `reconcileAttachmentStorage` 对已是 `missing` 状态的按需附件重复无条件写入 `putBlob` 的问题，并将状态更新与清理合并到单次事务内；`apps/web/src/attachment-sync.ts` 在对账后直接复用 `attachmentState.listBlobs()`，避免手动同步时反复触发全库导出落盘与重复 IndexedDB 扫描。
- 在 `packages/db/src/event-sync.ts` 的 `applyPendingCommits` 中按每批 50 条可执行提交合并外层事务，将单条远端提交在浏览器 `sql.js` 下的 3 次全库导出落盘降为每批 1 次，同时保留单条提交的 `SAVEPOINT` 隔离与循环依赖检测语义。
- 在 `apps/web/src/sync-lock.ts` 与 `apps/web/src/db/shared-browser-driver.ts` 拆分提交同步锁（`sync`）与附件传输锁（`attachment-sync`），并按 `taskName` 隔离移动端无 SharedWorker 时的回退队列；`apps/web/src/screens/Sync.tsx` 手动“同步账本”（非浏览器桥接中继模式）改为先完成账目提交同步，再通过 `requestBackgroundAttachmentSync()` 唤醒后台分批附件同步。
- 修正 `apps/web/src/screens/Sync.tsx` 顶部同步状态卡片：将 `pending` 未应用提交与未收敛错误纳入判断，避免同步尚未完全收敛时误显示绿色“客户端同步完成”，并在手动同步提示中展示拉取/推送条数。
- 优化“设置 → 服务器与同步”页面布局与信息层级（`Sync.tsx`、`NodeReplicaPanel.tsx`、`Settings.tsx`、`sync.css`）：在顶部状态卡直接展示当前服务器/账号/在线状态摘要、行内自动同步设置与即时同步提示，移除重复的“恢复数据”按钮与中间冗余的“服务器”标题；单服务器未加入同步组时将副本面板收起为紧凑单行；将“新增服务器”降级为次级按钮、精简技术说明文案并收窄连接链接输入框宽度。
- 修复多设备打开同步页必现 `setting.syncServersJson` 冲突的乒乓 Bug：`apps/web/src/sync-server-directory.ts` 的 `saveSharedSyncDirectory` 按 `serverId` 复用共享目录已有条目的 `id`（避免每台设备用各自随机 `serverRef` 互相覆盖 `syncServersJson` 并连带阻塞后续提交），`apps/web/src/screens/Sync.tsx` 仅在用户实际变更服务器目录后才写回 `setting`，不再在首次打开同步页 500ms 后自动写库。
- 优化多设备定期交易自动入账防冲突：`packages/db/src/services.ts` 的 `saveScheduleExecution` 在 `created`/`skipped` 状态改用确定性的期次时间作为 `attemptedAt` 与 `completedAt`，使两台断网设备独立生成同一期定期交易时同步自动无感合并；`apps/web/src/db/store.tsx` 在线且启用自动同步时等待首次启动同步完成（3 秒超时兜底）后再执行启动维护与到期定期交易。
- 强化类 Git 同步健壮性（3 项）：
  - **按记录粒度隔离冲突**：`packages/db/src/event-sync.ts` 的 `blockingConflictCommitIds` 仅隔离与未解决冲突提交在聚合、父修订或非 `setting` 实体引用上存在重叠的后续提交，不再让单条设置冲突连坐阻塞后续无关流水与标签。
  - **旧设备加密快照追平**：`packages/db` 与 Web 浏览器驱动新增 `replaceWithSnapshot`（`installSnapshot(bytes, { replace: true })`）；`apps/web/src/sync-orchestrator.ts` 在本机无未推送改动、无开放冲突且落后 ≥100 条提交时自动拉取 SHA-256 校验加密快照一步追平，并在同步页“同步结果”提供手动“从服务器快照追平”入口。
  - **设备本地状态投影隔离**：`packages/db/src/repository.ts` 的 `projectEntity` 增加 `canonicalSyncServersJson`，在生成提交与无变更去重前统一按 `serverId` 规范化 `id` 并排序 `sharedUrls`，从底层阻止设备本地随机 ID 进入同步提交。
- 校验：`npm run build`、`npm run typecheck`、`npm run build -w @zichan/web` 通过；`npm test -w @zichan/db`（29 文件 242 项）与 `npm test -w @zichan/web`（含 `design-scale.test.ts`、`sync-server-directory.test.ts` 12 项与同步定向测试）全部通过。

## 2026-12-06 — 1.0.0 正式发布

- `v1.0.0` 发布提交为 `6d47401`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47664770822)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows MSI／NSIS 安装卸载验收。
- [1.0.0 正式 Release](https://github.com/602star/zichan/releases/tag/v1.0.0)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-06 — 1.0.0 发布复核

- 复核已准备的版本、Compose 默认镜像、字体渐进加载和文档改动；收敛发布说明中的加载性能与加密／签名描述，避免把预热优化描述为绝对无闪烁，或把多平台安装包描述为全部已签名。
- 补充并通过 0.9.7 ↔ 1.0.0 版本比较和 1.0.0 签名清单解析断言；更新源／更新器 26 项回归通过。重新验证版本一致性、全仓类型检查、lint、服务与 Web 生产构建，均通过。
- 字体及其离线缓存、断网／503／冷启动恢复、多页版本切换与会话安全共 9 项浏览器回归通过，已检查字体渲染截图。Windows 发布脚本 38 项通过、8 项平台或条件跳过；指定 Linux 测试机相关专项 12 项通过、1 项 Compose 条件跳过。
- 实际生成 1.0.0 候选更新包，服务端 schema 27、315 个文件、65,593,171 字节，确认低于旧更新器 500 文件及当前 512 MiB 限制；证据保存在忽略目录。完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-06 — 1.0.0 正式版发布准备与全仓文档完善

- 同步根工作区、各子包（`core`、`db`、`logger`、`web`、`sync-server`、`desktop`）、`package-lock.json`、Tauri `Cargo.toml` / `Cargo.lock` / `tauri.conf.json` / `installed-mode.json` 至 `1.0.0`，撰写 `docs/release-notes.md` `# 1.0.0` 正式版发布说明，并将 `compose.yml`、`README.md` 与 `docs/deployment/production-deployment.md` 默认镜像标签更新为 `v1.0.0`；同步更新 `tools/e2e/tests/typography.spec.mjs` 适配 4 级字体分包命名。
- 全面核对 `README.md`、`scripts/README.md` 与 `docs/` 全部 70 份现行与历史文档，确认全仓现行文档无断链、无漏索引，并更正与补充 7 份核心现行文档：
  - `docs/guides/web.md`：修复页面总表 `Sync` 行被正文隔断的表格断行问题；补充期间动态中文事件回退说明，并将字体与冷启动说明更新为 4 级按页面渐进加载大包。
  - `docs/guides/offline-app.md`：更新 Service Worker 延迟空闲注册、并发 4 预缓存、无痕/隐私模式在线静默降级、4 级渐进字体大包（仅登录页 142 KB 预缓存）以及 PDF 查看器／管理后台按需运行时缓存策略。
  - `docs/guides/ledger-startup.md` 与 `docs/guides/web-account-v2.md`：补充首次或无痕访问（无本机绑定）立即渲染登录页、后台静默探测 Cookie 会话、避免重复 `/api/health` 与误报离线的路径说明，以及分级字体预热边界。
  - `docs/architecture/cloud-sync.md`：补充「无效提交重试与升级自愈」小节，说明 `retryInvalidCommits(store)`、版本变化自动重检与同步页「重试同步」入口。
  - `docs/db.md`：补充 schema 134 启动时移除旧同日拆装唯一索引的说明，并将兼容边界段落中的“127–132 → 133”更正为与当前一致的“127–133 → 134”。
  - `scripts/README.md`：补充 `scripts/split-wenkai-font.mjs` 字体分包脚本说明与目录项。
- 补充发布前收敛项：`apps/web/src/font-loader.ts` 在 Tauri 原生壳运行时跳过后台字体预热，避免本地打包资源重复内存拉取；`docs/db.md` 明确自 `1.0.0` 起冻结本地 schema 134 与服务端 schema 27 为首个长期兼容基线。
- 校验：`node scripts/release/check-consistency.mjs` 通过（`version=1.0.0 schema=134 workspaces=6 node=26.13.0 webview2=151.0.4129.101`）；`npm run build:server`、`npm run typecheck`、`npm run lint` 通过；全量 `npm test`（含 Web 144 个文件 1082 项）与 `npm run test:scripts`（16 项）全部通过；Playwright 定向回归 `typography.spec.mjs` 与 `offline-cache.spec.mjs` 共 4 项全部通过；全仓现行 Markdown 断链 0 处、未索引文档 0 份。

## 2026-12-06 — 霞鹜文楷字体改为 4 级按页面渐进加载大包

- 解决 108 个碎分片切页时仍偶现黑体闪烁的问题：改造 `scripts/split-wenkai-font.mjs`，以 `languageAreas: false` + 1.8 MB 大包粒度重新切分为 4 个严格互斥的分级集合（总文件数由 108 降至 26），并自动生成 `apps/web/src/assets/fonts/wenkai-manifest.ts`：
  - Tier 1 登录页：`wenkai-login-1.woff2`（1 个文件，142.5 KB），保留在 SW 首屏预缓存。
  - Tier 2 首页：`wenkai-home-1.woff2`（1 个文件，117.3 KB），登录页空闲或进入主应用时优先加载。
  - Tier 3 常用字大包：`wenkai-common-1..3.woff2`（3 个大包，共 1.00 MB，含全站剩余 UI 字符与 GB2312 一级常用汉字 3755 字），进入首页稳定后后台并发 2 下载缓存。
  - Tier 4 不常用字大包：`wenkai-rare-1..21.woff2`（21 个大包，共 11.84 MB），常用字就绪后后台空闲单并发静默缓存（省流模式 / 2G 自动跳过）。
- 新增 `apps/web/src/font-loader.ts` 并接入 `WebAccountApp.tsx` 与 `LedgerApp.tsx`。
- 本地验证：`npm run build -w @zichan/web` 与 `npm run typecheck` 通过；`dist/sw.js` 仅预缓存 1 个登录页字体文件（142.5 KB）。

## 2026-12-06 — 修复期间动态英文回退、同步无效提交重试与 Web 首屏/字体/SW 瘦身

- 仪表盘“期间动态”与游戏附件展示：在 `apps/web/src/entity-labels.ts` 抽出共享的 `GAME_RECORD_TYPE_LABELS` / `gameRecordTypeLabel`，修复游戏记录无备注或空白备注时直接回退英文 `recordType`（如 `season_pass`、`boosting_cost`），以及资产转换无标题时回退英文类型的问题；`Game.tsx` 同步复用同一映射。
- 同步无效提交自愈：在 `packages/db/src/event-sync.ts` 新增并导出 `retryInvalidCommits(store)`，将远端已封装但先前被旧版标为 `invalid` 的提交重置为 `pending` 后重新执行 `applyPendingCommits`；`apps/web/src/sync-orchestrator.ts` 在客户端版本变更时自动触发一次重检，`apps/web/src/screens/Sync.tsx` 无效提交卡片新增「重试同步」按钮。
- Web 首屏与无痕离线误报修复：`apps/web/src/WebAccountApp.tsx` 在无本地 `binding`（首次/无痕访问）时立即渲染登录页并在后台静默探测 cookie 会话，消除首屏串行等待与重复 `/api/health` 请求；`apps/web/src/ui/OfflineShellStatus.tsx` 改为 `load` 后空闲延迟注册 Service Worker，且在无痕模式禁用 SW（在线状态）时静默降级，不再误报“离线启动资源尚未准备好”。
- 霞鹜文楷字体按 `unicode-range` 切片与 SW 预缓存瘦身：新增 `scripts/split-wenkai-font.mjs`，将 10.08 MB 单文件 `wenkai-screen-1.530-full.woff2` 切分为 108 个 `unicode-range` 分片，其中登录页专属分片 `wenkai-login-1.woff2` + `wenkai-login-2.woff2` 仅 155.4 KB（降幅 98.5%）；`apps/web/offline-build.ts` 与 `apps/web/offline-worker.js` 将扩展字体、PDF 查看器（`pdf.worker` / `PdfAttachment` / `openjpeg.wasm`）与 `AdminApp` 移出首屏 SW 预缓存改为运行时按需缓存，并将安装预缓存并发数限制为 4（SW 预缓存总量降至 5.56 MB）。
- 本地验证：`npm run build`、`npm run build -w @zichan/web`、`npm run typecheck` 通过；`@zichan/db` `event-sync.test.ts`（26 项）与 `@zichan/web` `dashboard.test.ts` / `game.test.ts` / `attachment-presentation.test.ts` / `order-offline-cache.test.ts`（36 项）全部通过。

## 2026-12-06 — 0.9.7 正式发布

- `v0.9.7` 发布提交为 `6e352af`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47650634735)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows MSI／NSIS 安装卸载验收。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.7)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-06 — 0.9.7 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 0.9.7，纳入游戏中文名称、旧无效远程提交重试、首次／无痕登录首屏、Service Worker 延迟注册与字体分片和资源按需缓存优化；数据库保持 schema 134。
- 更新 Web 文档的重试入口与离线资源边界，明确 PDF 阅读器和扩展字形需先在线加载缓存。字体浏览器回归改为验证常用及扩展字形分片加载、同源资源、登录字形预缓存，以及已使用分片断网后仍可获取。
- 本地验证：数据库 242 项、Web 1082 项测试、全仓类型检查、lint、服务与 Web 生产构建通过。游戏与字体 2 项、离线缓存／多页版本切换／会话安全 8 项浏览器回归通过，检查了字体渲染截图；证据留在忽略目录。
- 实际生成候选更新包，版本 0.9.7、396 个文件、67,940,563 字节，符合当前签名包及更新器限制。完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-06 — 0.9.6 正式发布

- `v0.9.6` 发布提交为 `5c6ffc8`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47625445614)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows MSI／NSIS 安装卸载验收。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.6)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-06 — 0.9.6 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 0.9.6，整理独立物品转配件、同日拆装、原配件成本分摊和参考现值、独立成本归属，以及时间线／单日视图与记录类型筛选的发布说明，并更新配件记账文档。
- 数据库保持 schema 134，启动时移除旧同日拆装唯一索引。补齐既有 134 账本索引移除、数据保留和幂等启动回归，并在 133 升级回归中确认旧索引移除；相关 schema 回归 9 项通过。
- 本地验证：Core 211 项、数据库 240 项及 Web 1081 项测试通过，新增兼容回归另通过；全仓类型检查、lint、服务与 Web 生产构建通过。物品／桌面表单 11 项浏览器回归完成复验，新增同日安装→拆下→再安装 1 项及全设备布局矩阵 1 项通过；对齐了已处置配件保留在清单中的断言，查看了手机物品记录截图，证据留在忽略目录。
- 完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-06 — 0.9.5 正式发布

- `v0.9.5` 最终发布提交为 `39f4618`；[修复后的完整发布流水线](https://github.com/602star/zichan/actions/runs/47609875195)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows MSI／NSIS 安装卸载验收。
- 首轮发布因物品默认金额及触屏控件高度回归被门禁阻止；修复并完成本地复验后，在正式 Release 公开前更新标签并重新执行完整验收。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.5)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-06 — 修复 0.9.5 发布表单回归

- 首轮发布 CI 的静态检查、覆盖率、Rust 和容器验收通过，浏览器回归发现物品默认购买金额被移除后，“仅登记”只填名称的既有流程被必填校验拦住；后加载的桌面 42px 控件样式也覆盖了手机横屏的触控高度。
- 恢复购买金额默认值 0，并恢复无手填金额的表单回归断言；关联流水自动预填仍只覆盖未手动修改的字段。对粗指针设备在表单样式中明确保留 44px 最小高度，桌面继续使用统一控件高度。
- 修复后 Web 1080 项测试、lint 和生产构建通过；物品保存、各主题卡片、完整记账和移动页面 17 项浏览器回归，以及手机记账和全设备布局矩阵 2 项通过，已检查手机物品页面截图。正式 Release 尚未公开，在修复提交上重新执行完整发布门禁。

## 2026-12-06 — 0.9.5 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 0.9.5，纳入物品流水一次性创建并关联、关联预填与入口改进，以及桌面表单控件高度和标签空容器间距调整；数据库保持 schema 134。
- 更新物品架构、数据库服务和 Web 使用说明：修改／删除物品来源只调整关联，不联动改写或作废流水，历史创建关联也遵循此行为。更新浏览器文案断言，并验证修改物品费用后，既有流水金额仍为最初创建的金额。
- 本地验证：Web 1080 项及数据库 239 项测试、全仓类型检查、lint、服务与 Web 生产构建通过。物品操作和桌面表单共 11 项浏览器回归，8 项首轮通过、3 项旧断言更新后复验通过；检查桌面使用费用表单截图，产物留在忽略目录。
- 完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-06 — 0.9.4 正式发布

- `v0.9.4` 发布提交为 `79ff5b6`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47599680092)最终全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及所有平台产物和 Windows 安装卸载验收。
- 首轮 NSIS 验收在卸载后检测到主程序残留并阻止发布；安装器逻辑与上一版一致，同一构建产物在新的 CI 环境复验通过，未更改安装器或绕过门禁，随后发布作业成功。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.4)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-06 — 0.9.4 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 0.9.4，整理日期／时间输入框尾部空白点击区域修复，以及移除流水和游戏记录“复制为新记录”操作的发布说明；数据库保持 schema 134。
- 本地验证：版本一致性、全仓类型检查、lint、服务与 Web 生产构建，以及 Web 1079 项测试全部通过。日期时间、桌面表单、手机选择器和管理后台范围筛选共 12 项浏览器回归通过，检查了桌面日期时间输入截图；测试产物留在忽略目录。
- 完整 CI、多平台构建及安装卸载验收由正式发布流水线继续执行。

## 2026-12-06 — 0.9.3 正式发布

- `v0.9.3` 发布提交为 `2ebdcce`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47534458916)全部通过，包含静态检查、覆盖率、两组完整浏览器回归、容器与 Rust 验收，以及 Windows 便携版、MSI／NSIS 安装卸载、Linux DEB／AppImage、Android APK、签名同步更新包与容器镜像。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.3)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-05 — 0.9.3 发布准备

- 同步工作区、桌面壳、安装配置及锁文件至 0.9.3，发布 GitHub 更新精准查询、16 MiB 列表限制、元数据超时与超限诊断修复；更新生产自更新文档，数据库保持 schema 134。
- 纳入签名端和服务端验包 20,000 文件上限，并补齐 20,000 文件通过、20,001 文件拒绝及拒绝时不生成签名清单的边界回归。512 MiB 总量、路径、重复文件、摘要和签名校验继续生效。
- 本地验证：更新源／更新器 26 项回归、发布一致性、全仓类型检查、lint、服务与 Web 生产构建通过；Windows 发布脚本 38 项通过、8 项平台或条件跳过，指定 Linux 测试机相关专项 12 项通过、1 项 Compose 条件跳过。完整 CI、多平台构建与安装验收由正式发布流水线继续执行。
- 实际生成候选更新包，版本 0.9.3、289 个文件、61,015,451 字节，确认仍低于旧更新器的 500 文件及 512 MiB 限制；候选与测试证据保存在忽略目录。

## 2026-12-05 — 修复 GitHub 更新查询超限并清理旧 Release

- 确认 GitHub `/releases?per_page=100` 的 37 条发布列表响应为 1,049,421 字节，超过已发布更新器的 1 MiB 限制，导致“检查更新”阶段就报告文件超限。
- 更新源改用 `/releases/latest` 与 `/releases/tags/v<版本>` 精准查询单个稳定版，保持单版本响应 1 MiB 上限；只有版本列表仍查询最近 100 项，采用独立的 16 MiB 上限。请求阶段显式区分更新包与元数据，避免调大元数据限制时误启用下载包的 10 分钟空闲超时；元数据保持 30 秒总超时，超限错误显示阶段及字节数。
- 按用户要求删除 v0.3.0、v0.4.0–v0.4.1、v0.5.0–v0.5.9、v0.6.0 共 14 个旧 Release 及附件，保留 v0.7.0 起的 23 个发布。删除前后完整比对远程标签名称和对象 SHA，全部未变；核对保留发布 ID，列表降至 718,279 字节，GitHub 最新稳定版仍为 v0.9.2（17 项附件）。相关元数据证据保存在忽略目录。
- 验证：更新源与更新器 25 项回归通过，覆盖精确旧标签查询、超过 1 MiB 列表、16 MiB 流式超限、30 秒元数据超时、非稳定／不匹配版本拒绝及授权头不随资产重定向泄露。服务端整套 98 个测试文件、478 项测试通过（另 1 项跳过），服务端类型检查、生产构建和全仓 lint 通过。
- 已更新生产自更新排障说明。此代码修复尚未随新版本发布，未修改 v0.9.2 标签或现有发布资产；旧服务器可先通过缩小后的列表重新检查更新。

## 2026-12-05 — 0.9.2 正式发布

- `v0.9.2` 发布提交为 `1f85b46`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47521449347)全部通过，包含静态检查、覆盖率、两组浏览器回归、容器与 Rust 验收，以及 Windows 便携版、MSI／NSIS 安装卸载、Linux DEB／AppImage、Android APK、签名同步更新包与容器镜像。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.2)已公开，包含 17 项产物。已核对稳定版状态、标签内发布说明、下载元数据哈希、SHA-256 旁车与汇总、镜像摘要，以及更新清单版本和目标文件哈希；服务端与 Android 共 3 份更新清单的 Ed25519 签名均以仓库公钥验证通过。

## 2026-12-05 — 0.9.2 发布准备

- 同步工作区、桌面壳、安装配置和锁文件至 0.9.2，整理分段日期时间、CSV 导出、复制记录、快捷键及前端模块拆分的发布说明；数据库保持 schema 134。
- 发布回归修正分段日期时间连续键入时被父组件值回传重置的问题，以及嵌套标签点击输入段时误激活旁侧日历按钮的问题；保留外部日历选值、焦点和触屏选择器行为。
- 浏览器辅助函数统一支持分段输入、原生输入和触屏日期按钮，并对齐自定义范围按需显示、账单完成文案和拆分后的样式类；保留列顺序、窄屏布局、账单不重复入账及草稿恢复断言。
- 验证：版本一致性、服务与 Web 生产构建、类型检查、lint（0 错误、0 告警）通过；全量单元测试 core 210、db 239、logger 7、Web 1078、服务端 469 项通过（另 1 项跳过），脚本测试 16 项通过。Windows 发布测试 37 项通过，8 项平台跳过已在指定 Linux 测试机补测通过（相关专项共 12 项）。
- 完整浏览器回归：主界面 147 项首轮通过，4 项旧断言更新后独立复验全部通过，合计覆盖 151 项；账号与同步 108 项全部通过。检查了桌面日期时间输入、账单和多尺寸流水卡片截图，产物留在忽略目录。多平台构建和安装卸载验收由正式发布流水线继续执行。

## 2026-12-05 — 0.9.1 正式发布

- `v0.9.1` 发布提交为 `742567f`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47500639118)全部通过，包含静态检查、覆盖率、两组浏览器回归、容器与 Rust schema 契约验收，以及所有平台产物和 Windows 安装卸载验收。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.1)已公开，包含 17 项产物。已核对发布说明、稳定版状态、附件元数据哈希、SHA-256 旁车、更新源版本和目标文件哈希，并以仓库公钥验证服务端和 Android 更新清单签名。

## 2026-12-05 — 前端交互一致性、CSV 导出、大文件按域拆分与构建告警清理

- 日期时间输入与文本选择修复：全站替换原生 `<input type="date">` 与 `<input type="time">` 为分段式输入 `SegmentedDateInput`（`YYYY/MM/DD`）与 24 小时制 `SegmentedTimeInput`（`HH:MM(:SS)`），统一全站时间戳格式为 `formatDateTime`，并补充防回归契约测试；修正 `::selection` 选中高亮与卡片拖拽选字误触发点击的问题；优化 `DateRangeBar` 窄屏换行、补齐游戏页「本赛季」快捷区间，修正账单执行历史未入账文案。
- 窄屏排版与内联样式清理：将物品卡片与物品汇总卡片的投入／回收说明改为双行结构；全站移除最后一处浏览器原生 `window.confirm`（开发重置改为主题化 `ConfirmDialog`）；为流水、账单、游戏记录补齐当前筛选结果 CSV 导出（带 UTF-8 BOM 与公式注入防护）；将 `Transactions`、`Sync`、`Game`、`Manage`、`Settings`、`Convert`、`History` 的大量内联 `style={{ ... }}` 收归至各页面专属样式表。
- 代码结构按域拆分与构建告警清理：
  - 将 `styles.css` 拆分为 `styles/{tokens,base,components,layout,responsive,screens}.css`，`forms.tsx` 按业务域拆分为 `forms/{shared,transaction,fixed,game,account,convert}.ts`，`Transactions.tsx` 拆出 `SavedViews`、`AdvancedQueryBuilder`、`TransactionList`、`RefundHistoryDialog`、`BatchEditModal`、`TransactionCharts`、`BudgetTab`、`BillsTab`，`Sync.tsx` 拆出 `SyncSection`、`LedgerKeyCard`、`SyncWizardPanel`、`SyncConflictPanel`。
  - 将 `packages/core/src/crypto-provider.ts` 对 `@noble/hashes/sha2.js` 及 `packages/db/src/{repository,services}.ts` 对 `./account-onboarding.js` 的无效动态导入改为静态导入，消除 Vite 生产构建的 2 条 `INEFFECTIVE_DYNAMIC_IMPORT` 告警。
- 质量门禁、分包与高频效率补齐：
  - 清零全仓 208 条 ESLint 告警（拆分残留未使用导入及 `App.tsx` / `store.tsx` 2 项历史告警）；对齐 `apps/sync-server/test/admin-resources-api.test.ts` 在 Windows 磁盘 I/O 计数器不可读时的 `unavailable` 降级断言；`apps/web/vite.config.ts` 迁移至 Vite 8 `rolldownOptions.output.codeSplitting`，将 `sync-config`（954 kB）拆分为 `crypto` / `icons` / `ledger-core` / `ledger-db`，消除 `> 500 kB` 告警。
  - 为「资产转换（Convert）」补齐当前筛选结果 CSV 导出；升级「操作历史（History）」CSV 导出至统一 `buildCsv`（UTF-8 BOM、中文表头与公式注入防护）；为「流水」与「游戏记录」新增一键「复制为新记录」；新增桌面端非输入态快捷键（`N` 记一笔、`/` 聚焦搜索）及侧栏提示；为 `BatchEditModal` 与 `AccountSetupPanel` 补齐 `Ctrl/Cmd + Enter` 快捷保存；将 `Sync.tsx` 与 `History.tsx` 重复的实体／字段中文映射抽至 `apps/web/src/entity-labels.ts`。
  - 收尾 `Manage.tsx`、`AttachmentManagerSection.tsx`、`store.tsx`、`Settings.tsx`、`AddConversionModal.tsx` 约 280 处内联样式至专属样式表；在 `tsconfig.base.json` 启用 `noUnusedLocals: true` 从编译器层面防回归。
- 验证：`npm run lint`（0 错误、0 告警）、`npm run build`、`npm run typecheck`、`npm run build -w @zichan/web`（无 chunk 体积与动态导入告警）全部通过；`@zichan/core` 210 项、`@zichan/db` 239 项、`@zichan/logger` 7 项、`@zichan/web` 1078 项、`@zichan/sync-server` `admin-resources-api.test.ts` 6 项全部通过。

## 2026-12-05 — 0.9.1 发布准备

- 同步工作区、桌面壳、安装配置和锁文件至 0.9.1，补齐 schema 134、金额算式输入／恢复、物品与游戏记录布局的使用说明及发布说明。
- 发布回归发现游戏汇率预览和关联流水筛选仍直接读取原始金额，修正为解析加减算式后的净额；新增汇率、关联收支及手续费匹配回归，并在浏览器验证 `25-5` 保存后重新编辑仍恢复原算式。
- 新增 schema 133 → 134 回归，验证既有流水算式、应付／补贴与游戏金额保留、新字段为空及重复启动幂等；适配物品历史行选择器和游戏明细列定位。
- 验证：版本一致性、服务与 Web 生产构建、类型检查和 lint（无错误，2 项既有警告）通过；core、db、logger 测试通过，Web 1062 项测试、相关浏览器回归 23 项通过。全量服务端测试 468 项通过、1 项跳过，本机 Windows 磁盘计数器不可用导致资源接口测试 1 项失败，同组 6 项已在指定 Linux 测试机全部通过。
- Windows 发布测试 37 项通过，8 项平台跳过已在指定 Linux 测试机补测通过（相关专项共 12 项）。已检查窄屏物品历史和游戏记录截图，产物保留在忽略目录。多平台产物及完整 CI 由统一发布流水线继续验收。

## 2026-12-05 — 全量金额算式明细持久化与物品／游戏记录流布局优化

- 新增 Schema v134（`current_schema_2026_12_05_module_amount_expressions`）：为 `fixed_asset_events`、`fixed_asset_consumables` 补齐 `amount_expression`，为 `game_records` 补齐 `settlement_amount_expression`、`fee_amount_expression`，并支持从 v133 及更早基线无损迁移；物品购入／事件／耗材「同时创建流水」时同步向生成的流水写入算式、应得／应付及扣减／补贴明细。
- 全站金额表单统一接入 `parseAmountInput` 与 `amountExpressionHint`（覆盖物品档案、物品事件、耗材、使用费用、游戏记录、拆分明细、预算、定期交易、定投计划与交易模板），支持 `+/-` 算式实时拆分预览、保存净额与编辑恢复原始算式，并在物品时间线和游戏记录流展示拆分明细。
- 优化物品详情「记录与凭证」和游戏「记录流／赛季概览」卡片布局：将金额提前紧跟事件／类型列并配收支语义色与等宽数字，去除重复日期、复读类型名与未设置位置文案，收紧筛选条与按需显示分页栏；物品清单汇总副文改为「N 件合计持有 M 天」。
- 验证：`npm run build`、`npm run typecheck` 及受影响工作区 `@zichan/core`、`@zichan/db`、`@zichan/logger`、`@zichan/web` 全部单元测试通过。

## 2026-12-05 — 0.9.0 正式发布

- `v0.9.0` 最终发布提交为 `345f325`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47487904031)全部通过，包括静态检查、覆盖率、两组浏览器回归、Rust 与容器验收，以及 Windows 便携版、MSI／NSIS 安装卸载、Linux DEB／AppImage、Android APK、签名同步更新包和 Docker 镜像。
- 发布前修正了旧分类文字箭头断言及三站同步测试的保存时序；修复后重新完成全部验收。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.9.0)已公开，包含 17 项产物。已核对稳定版状态、发布说明、下载元数据哈希、SHA-256 旁车、镜像摘要格式及更新源版本和目标文件哈希，并以仓库公钥验证服务端和 Android 更新清单签名。

## 2026-12-05 — 稳定三站同步浏览器测试的保存断言

- 第二轮发布的三站同步测试在保存收支后，短暂同时匹配到新流水与正在关闭的表单文本框，触发严格定位错误。保存辅助函数改为等待表单关闭，并将结果断言限定在流水行。
- 验证：三站真实记账、离线记录与副本收敛完整流程 1 项通过；第二轮静态检查、覆盖率、Rust 和容器验收通过。正式 Release 尚未公开，包含修复后重新执行完整发布。

## 2026-12-05 — 修复 0.9.0 发布分类浏览器断言

- 首次发布流水线的分类筛选和高级查询测试仍把文字箭头「▲／▼」视作分类名称的一部分；分类控件改用装饰图标后，更新断言以验证完整分类路径。
- 验证：分类筛选、高级查询与批量修改回归 3 项全部通过；首次流水线普通浏览器回归其余 149 项、账号浏览器回归、静态检查、覆盖率和容器验收均通过。正式 Release 尚未公开，修复后在新提交上重新执行完整发布。

## 2026-12-05 — 0.9.0 发布准备

- 物品清单按当前筛选结果汇总状态数量、实际净耗、平均持有成本和总体日均成本；多币种不直接合计金额，日期不足的物品不参与日均。调整状态／待处理筛选、卡片购置年月及回款展示。
- 登记原配件沿用整机购买日期及精度，配件草稿按整机和原配／购入场景隔离，表单明确所属整机与费用归属；统一分类箭头和只读字段样式。
- 游戏记录按日期、创建时间与编号倒序排列，概况记录流支持限高滚动及查看全部，调整双栏布局。
- 同步工作区、桌面壳、安装配置与锁文件至 0.9.0，更新物品使用说明、Web 指南和发布说明。
- 验证：版本一致性、服务与 Web 生产构建、全工作区类型检查通过；lint 无错误，有 2 项既有警告；Web 1058 项测试（含新增物品汇总与游戏排序回归）、相关浏览器回归 19 项通过。Windows 发布测试 37 项通过，8 项平台跳过已在指定 Linux 测试机补测通过（该机执行相关专项 12 项）。已检查桌面与 320px 物品卡片截图，产物保留在忽略目录。完整覆盖率、浏览器与多平台产物由统一发布流水线继续验收。

## 2026-12-05 — 0.8.9 正式发布

- `v0.8.9` 发布提交为 `cdbbf08`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47454044866)最终全部通过，包括覆盖率、两组浏览器回归、Rust 与容器验收，以及所有平台构建和 Windows 安装卸载验收。
- Android 首次构建在下载 Kotlin 依赖时遇到 Maven HTTP 429 限流；保留其他成功任务，仅重试失败任务后完成 APK 构建与签名验证。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.8.9)已公开，包含 17 项产物。已核对稳定版状态、发布说明、下载元数据哈希、SHA-256 旁车、镜像摘要格式及更新源版本和目标文件哈希，并使用仓库公钥验证服务端和 Android 更新清单签名。

## 2026-12-05 — 0.8.9 发布准备

- 共用日历日期字段在桌面改为可直接输入，保留右侧日历按钮及 Alt+向下键／F4 入口；触屏继续使用按钮打开日历。修正管理后台日期／时间字段的边框、内边距和按钮布局，改善窄屏时间范围显示。
- 同步工作区、桌面壳、安装配置和锁文件至 0.8.9，更新使用说明与发布说明；浏览器测试适配桌面输入框与触屏按钮，覆盖手输、快捷键、焦点恢复、清空、范围校验及筛选语义。
- 验证：版本一致性、服务与 Web 生产构建、全工作区类型检查通过；lint 无错误，有 2 项既有警告；Web 1054 项测试、受影响浏览器回归共 24 项通过。Windows 发布测试 37 项通过，8 项平台跳过已在指定 Linux 测试机补测通过（该机共执行相关专项 12 项）。已检查桌面及 320px 后台日期面板截图，产物保留在忽略目录。
- 完整覆盖率、浏览器与多平台产物由统一发布流水线继续验收。

## 2026-12-04 — 0.8.8 正式发布

- `v0.8.8` 最终发布提交为 `9147e3d`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47357421969)全部通过，包含静态检查、覆盖率、两组浏览器回归、容器与 Rust 验收，以及 Windows 便携版、MSI／NSIS 安装卸载、Linux DEB／AppImage、Android APK、签名同步更新包和 Docker 镜像。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.8.8)已公开，包含 17 项产物；已核对公开稳定版状态、发布说明、下载元数据哈希、SHA-256 旁车及更新源版本和目标文件哈希，并以仓库公钥验证服务端与 Android 更新清单签名。
- 首次流水线因手机测试未适配游戏记录类型分组而停止；修复后重新完成全部验收。

## 2026-12-04 — 修复 0.8.8 发布手机浏览器测试

- 首次发布流水线的手机记账测试仍按纯名称匹配游戏记录类型；新增分组后，可访问名称同时包含分组，改为兼容「通货流转」前缀的精确选项匹配。
- 验证：手机记账完整流程 1 项通过；首次流水线账号浏览器回归其余 107 项通过。正式 Release 尚未公开，停止旧流水线并在修复提交上重新触发发布。

## 2026-12-04 — 0.8.8 发布准备

- 同步工作区、桌面壳、安装配置与锁文件版本，整理赛季管理、新增游戏收支类型、多区服与多账号统计的发布说明。
- 验证：版本一致性、服务与 Web 生产构建、lint（无错误，有 2 项既有警告）、全工作区类型检查通过；core 210 项、db 238 项、logger 7 项、Web 1054 项、游戏浏览器回归 4 项和启动脚本 16 项通过。Windows 发布测试 37 项通过，8 项平台跳过已在指定 Linux 测试机全部补测通过。
- 本机服务端资源接口测试因 Windows 磁盘 I/O 计数器返回不可用而失败，同组 6 项已在指定 Linux 测试机全部通过；完整覆盖率、浏览器与多平台产物由统一发布流水线继续验收。

## 2026-12-04 — 游戏赛季多区服与多账号展示及隔离统计

- 原因：数据层已支持同一赛季下挂多个区服与账号，但界面各处仅显示账号名不显示区服、缺少区服筛选与区服效率统计、同名通货跨区服被混加，且多账号时顶部斜杠拼接过长。
- 改动：
  - `@zichan/core`：新增 `formatGameAccountLabel`（`区服 · 账号名`）与 `formatGameAccountSummary`（多账号紧凑汇总）；扩展 `seasonActivitySummary`，在多区服记录共存时按 `区服 · 游戏币名` 隔离参考余额，单区服筛选下仍保持简洁币名。
  - `@zichan/web`：游戏赛季页新增与账号筛选联动的「区服筛选」，多区服时自动展示「区服效率」面板；记录表单账号下拉、记录流、账号效率及资料管理表格统一展示区服（多区服下拉自动按区服分组，资料管理补齐区服与角色列）。
- 验证：`npm run build`、`npm run typecheck` 全工作区通过；`packages/core/test/game.test.ts`（20 项）、`apps/web/test/game.test.ts`（18 项）、`apps/web/test/form-validation.test.ts`（90 项）全部通过。

## 2026-12-04 — 游戏赛季选择器、赛季管理与记录类型完善

- 原因：赛季数量增多时平铺按钮栏容易换行拥挤；默认创建的「当前赛季」在游戏赛季页缺少编辑、结束与合并入口；表单已有赛季编号（`seasonNo`）字段但界面未展示；记录类型缺少账号卖出、代练／带车收入、月卡／战令等常见场景且下拉项未分组。
- 改动：
  - `@zichan/core` / `@zichan/db`：新增 `season_pass`（月卡／战令）、`sell_account`（账号卖出）、`boosting_income`（代练／带车收入）三种记录类型并同步记账过账、校验与诊断逻辑；新增 `formatGameSeasonLabel` 统一拼接编号与名称（避免重复前缀）；放宽赛季合并目标限制，允许合并到同游戏任意未归档赛季。
  - `@zichan/web`：将游戏赛季页平铺按钮改为「全部记录 / 未分配赛季 + 按状态分组的赛季下拉选择器」，隐藏已合并／归档赛季；在选中赛季时直接提供「编辑赛季」「结束赛季」（含撤销）与「合并赛季」弹窗；全站（赛季选择器、记录表单、记录流、报表、资料管理）统一展示赛季编号；统一「游戏币买入／游戏币卖出」命名，按 4 组对记录类型分组，并为「提现」补充避免与卖币重复计入收入的提示。
- 验证：`npm run build`、`npm run typecheck` 全工作区通过；`packages/core/test/game.test.ts`（18 项）、`apps/web/test/game.test.ts`（17 项）、`apps/web/test/form-validation.test.ts` 与 `test/reports.test.ts`（108 项）、`packages/db/test/domain-validation.test.ts` 与 `test/doctor.test.ts`（23 项）全部通过。

## 2026-12-03 — 0.8.7 正式发布

- `v0.8.7` 发布提交为 `84a86de`；[完整发布流水线](https://github.com/602star/zichan/actions/runs/47102283922)最终通过，Windows 便携版、MSI／NSIS 安装与卸载验收、Linux DEB／AppImage、Android APK、签名同步更新包及 Docker 镜像全部完成。
- 镜像构建遇到 npm 下载超时，Android 遇到 Maven 429 限流；保留已通过任务，仅重试失败任务后成功。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.8.7)包含 17 项产物。已核对公开状态、文件完整性、发布说明、更新源版本与目标文件哈希、SHA-256 旁车及下载元数据哈希。

## 2026-12-03 — 修复 0.8.7 发布账号浏览器测试

- 首次流水线有 4 项后台时间范围测试仍用模糊标签匹配，统一精确匹配起始／结束时分，避免同时匹配日期控件新增的图标按钮。
- 独立服务器启动测试在 Windows 清理临时目录时出现一次权限占用错误；等待子进程 `close` 事件确认进程和输出流关闭后再清理，并延长有限的文件占用重试。
- 验证：受影响账号浏览器回归 7 项通过，独立服务器启动及清理连续重复 3 次通过；修正后重新执行完整发布流水线。

## 2026-12-03 — 0.8.7 发布准备

- 同步工作区、桌面壳及安装配置版本，整理游戏赛季日期与默认币种、桌面日期手输、物品二级分类与图标的发布说明，并更新使用与设计文档。
- 适配日期控件浏览器测试：桌面通过右侧按钮打开面板，验证输入区可直接填写且不弹面板；时间与成本起点字段改用精确标签匹配，避免同时匹配新增图标按钮。
- 验证：相关单元测试 121 项、日期／游戏／物品／资产转换／流水浏览器回归 29 项通过；版本一致性、服务与 Web 生产构建、lint 和全工作区类型检查通过。Windows 发布测试 37 项通过，平台跳过的升级、启动器及 Docker Compose 专项在指定 Linux 测试机补测 8 项全部通过。多平台产物由统一发布流水线构建验证。
- 前一版本 0.8.6 的完整发布流水线已通过，正式 Release 及多平台产物已发布。

## 2026-12-03 — 修复 0.8.6 发布浏览器测试

- 首次发布流水线中，对账工作区的 3 项测试仍使用已拆分的「余额截至」字段，更新为分别填写「余额日期」和「余额时间」，保留原有对账行为断言。
- 验证：对账及账户工作区浏览器测试 5 项全部通过；首次流水线的静态检查、覆盖率、账号浏览器回归及容器验收已通过。修正后重新执行完整发布流水线。

## 2026-12-03 — 0.8.6 发布准备

- 同步工作区、桌面壳及安装配置版本，整理 CSV 中文编码修复和日期／时间控件统一的发布说明；将尚未发布的对应条目从 0.8.5 移至 0.8.6。
- 验证：相关单元测试 123 项、桌面及触屏日期控件浏览器测试 6 项、版本一致性、服务与 Web 生产构建、lint 和全工作区类型检查通过。Windows 发布测试 37 项通过，8 项平台条件跳过；在指定 Linux 测试机补测升级、启动器及 Docker Compose 专项 8 项全部通过。多平台产物由统一发布流水线构建验证。

## 2026-12-03 — 排查并补齐日期／时间控件适配

- 排查 `apps/web/src` 的静态与动态日期／时间入口，补齐账本日、历史记录整理起止日期、新增账户余额截至时间、前移余额起点截至时间及流水高级查询。源码中已无直接声明日期／时间类型的原生输入；共用 `DateTimeInput` 内部的鼠标输入保留键盘编辑。
- 共用日期／时间输入在鼠标点击（包括日历图标）及 Alt+向下键、F4、空格时打开应用内面板，取消浏览器默认弹出行为；触屏继续只使用按钮。桌面和手机共用本地日期／时间组合字段，改日期保留秒数，不额外转换账本时区；同步更新账户浏览器测试的填写方式。
- 验证：相关单元测试 106 项、既有浏览器回归 16 项、新增桌面／触屏专项 4 项通过；Web 生产构建（含类型检查）和受影响源码 lint 通过。专项覆盖秒数保留、日历图标点击、键盘唤起、Escape 及焦点恢复、日期筛选清空、账本日和高级查询。已检查两端面板截图，产物留在忽略的 `tools/e2e/test-results/`。

## 2026-12-03 — 统一游戏赛季日期选择器

- 原因：赛季使用的 `DateTimeInput` 在鼠标设备回退到原生日期输入，与应用内日历的界面不一致。
- 赛季开始、结束日期显式使用现有 `CalendarDatePicker`，保留日期默认值、必填状态、结束日期清空、范围校验及错误关联。通用字段通过 `datePicker` 配置复用日历渲染分支。
- 验证：游戏、表单与表单校验定向测试 106 项通过；Web 生产构建（含类型检查）及受影响源码 lint 通过；桌面 1280×900、触屏手机 390×844 的浏览器测试 2 项通过，已检查两端日历截图、选日、范围错误、清空及保存行为。截图留在忽略的 `tools/e2e/test-results/`。

## 2026-12-03 — 修复 CSV 导出中文乱码

- 原因：部分 CSV 下载只声明 UTF-8 MIME 类型，文件正文没有编码标记，Excel 直接打开时可能按本地编码解释中文。
- 报表与操作历史共用文本下载函数，在 CSV 文件开头写入 UTF-8 BOM；流水明细的分段下载与直接保存到磁盘均覆盖。后台审计及运行日志流式导出同样补齐 BOM。JSON、Markdown 与 Mermaid 下载内容保持原有编码字节。
- 验证：Web 下载、报表和物品清单定向测试 29 项通过；后台日志导出与日志工作区定向测试 17 项通过；Web 和同步服务器类型检查通过。新增测试直接断言文件开头为 `EF BB BF`，并验证中文正文和多段拼接结果。

## 2026-12-02 — 0.8.5 发布准备

- 同步工作区及桌面版本，整理流水排序、备份校验和管理后台改进的发布说明。
- 验证：流水及备份定向测试 102 项、后台定向测试 32 项、版本一致性和发布测试通过；Linux 升级、启动器及 Compose 专项补测 8 项通过。多平台产物由发布流水线构建验证。

## 2026-12-02 — 0.8.4 发布准备

- 同步工作区及桌面版本，整理订单截图识别和移动端弹窗布局的发布说明。
- 验证：订单识别定向测试 52 项、版本一致性、发布测试、服务与 Web 生产构建、lint 和类型检查通过；Windows 跳过的 Linux 升级、启动器及 Compose 检查在指定 Linux 测试机补测 8 项通过。多平台产物由发布流水线构建验证。

## 2026-12-02 — 修复 0.8.3 发布浏览器测试

- 手机「更多」页面保留底栏并移除关闭按钮后，更新浏览器测试以通过底栏返回总览。
- 验证：受影响账号浏览器测试 11 项及侧栏流程测试 1 项通过。首次发布流水线的账号测试因此失败，重新发布前同步修正。

## 2026-12-02 — 0.8.3 发布准备

- 同步工作区及桌面版本，整理移动端解锁、隐私、导航和指标显示的发布说明。
- 验证：版本一致性、发布测试、服务与 Web 构建、lint 和类型检查通过；Windows 跳过的 Linux 升级及启动器测试在指定 Linux 测试机补测通过，含 Compose 配置检查。多平台产物由发布流水线构建验证。

## 2026-12-02 — 修正双标签页空闲同步测试时序

- 发布 Trace 显示启动同步后排队的请求落入固定延时后的空闲测量窗口；改为两个标签页连续 4 秒无同步请求后开始测量，保留原请求数量断言，并以 30 秒超时检测持续同步循环。
- 验证：双标签页账号浏览器测试重复运行 3 次全部通过。

## 2026-12-02 — 修复 0.8.2 发布浏览器测试

- 更新 320px 深色记账测试，适配分类选择器恢复双栏后的操作，移除已删除的返回按钮引用。
- 验证：手机记账及分类布局浏览器测试 11 项通过；原发布流水线其余 144 项浏览器测试通过。

## 2026-12-02 — 0.8.2 发布准备

- 同步工作区、桌面壳及安装配置版本，整理手机分类双栏和 Android 启动图标的发布说明。
- 验证：发布一致性检查、全工作区类型检查、lint、服务及 Web 生产构建通过；Windows 发布测试 37 项通过、8 项因平台条件跳过，跳过的 8 项在 Linux 和 Docker Compose 环境补测全部通过。分类选择器浏览器测试 8 项通过。发布产物和多平台构建仍需发布流水线验证。

## 2026-12-02 — 手机分类选择恢复双栏

- 分类选择器在窄屏同时显示一级和二级分类，取消分步返回；320px 下调整两栏比例，使一级分类名称更易阅读，同时保留独立滚动、搜索和选中状态。
- 验证：服务和 Web 生产构建通过；分类选择器浏览器测试覆盖 320／390／768／1280px、焦点、搜索、边界与长名称，8 项通过，320px 截图已检查。

## 2026-12-02 — 0.8.1 发布准备

- 修复后台日志请求 ID 查找、分页与审计链接，改善手机认证和密码输入的软键盘遮挡；同步版本与发布说明。
- 验证：Web 单元测试 1028 项、日志工作区测试 6 项、相关浏览器测试 6 项通过；全工作区类型检查、lint、服务与 Web 生产构建、发布一致性检查通过。Windows 发布测试 37 项通过、8 项平台条件跳过；最终多平台构建和完整回归由发布流水线验证。

## 2026-12-02 — 0.8.0 发布准备与回归修复

- 同步工作区及桌面壳版本至 0.8.0，补充发布说明和本地账本 schema 133 升级说明；更新「有本」便携包名称的发布测试。
- 修复报表加载时 Hook 调用顺序变化造成的页面崩溃、金额算式检测误将普通数字识别为运算符，以及触屏设备日期重置按钮高度不足；更新退款提示与附件命名、预览和日期控件的浏览器测试。
- 验证：核心 206、数据库 236、日志 7、同步服务 466 项通过（1 项跳过）；Web 1027 项通过。类型检查、lint、服务端与 Web 构建、`cargo check --release --locked`、`release:check` 通过。Windows 发布测试 37 项通过、8 项因平台条件跳过；浏览器主套件 145/145、账号套件 108/108 通过。启动脚本测试并行运行时出现一次就绪超时，浏览器退出后单独复跑 16/16 通过。
- 发布包及其 CI 尚未执行；安装与生产升级以发布流水线的实际验收结果为准。

## 2026-12-02 — 收入算式支持「应得 / 扣减」预览与展示

- 在 `apps/web/src/forms.tsx` 与 `apps/web/src/screens/Transactions.tsx` 补齐收入类型（`type === 'income'`）的 `+-` 算式明细：输入 `200-6-3` 或 `5000-350` 时实时预览并保存为 `实收 / 应得 / 扣减`（如 `实收 191 · 应得 200 · 扣减 9`），编辑时自动回显原算式，且严格不计入支出侧的「支付补贴」汇总。
- **验证**：`npm run typecheck -w @zichan/web` 与 `apps/web/test/form-validation.test.ts`（90/90）通过。

## 2026-12-01 — 邮件报告接入补贴汇总、周/月多维度排行与隐私明细隐藏开关

- **核心报告摘要**（`packages/core/src/report-digest.ts`）：`buildLedgerReportDigest` 接入 `tags`、`payees`、`locations`、`accounts`，在 `ReportCurrencySummary` 中新增本期支付补贴（`subsidyTotal` / `subsidyGrossTotal` / `subsidyCount`）及支出排行（`topPayees` Top 5、`topTags` Top 5 含 `groupName`、`topLocations` Top 3、`topAccounts` Top 3），退款按原支出自动冲减对应维度。
- **邮件排版与分层策略**（`apps/sync-server/src/user-reports.ts`）：日报仅补充本期支付补贴条保持极简；周报与月报在有数据时以轻量 HTML 细墨线排行清单展示常用商户、标签消费（`分组 / 标签名`）、常去地点与支出账户，大额支出 Top 3 同步标注 `含补贴`，纯文本版同步补齐。
- **隐私脱敏细粒度开关**（`user-reports.ts`、`apps/web/src/ui/AccountNotificationsPanel.tsx`）：在「隐私脱敏模式」下新增可选项 `privacyMaskDetails`（“同时隐藏商户、标签、地点、账户与明细标题”），用户可按需选择只隐藏金额还是连同明细名称一并隐藏。
- **验证**：`npm run build`、`npm run typecheck`、新增 `apps/sync-server/test/user-report-dimensions.test.ts` 与 `packages/core/test/report-digest.test.ts` 全部通过。

## 2026-12-01 — 报表多维度统计（标签/商户/地点/账户）、钻取与补贴汇总

- **数据库多维度与补贴聚合**：在 `packages/db/src/repository.ts` 新增 `transactionDimensionAggregate`（支持 `tag` / `payee` / `location` / `account`，退款按原消费归属冲减对应标签、商户、地点，全程使用 `json_group_array` 交由前端 `decimal.js` 精确折算）与 `transactionSubsidyAggregate`。
- **报表界面与流水钻取**：新增 `apps/web/src/selectors/report-dimensions.ts` 与 `apps/web/src/ui/ReportDimensionPanel.tsx`，在 `Reports.tsx`「日常收支」增加 `按分类 / 按标签 / 按商户 / 按地点 / 按账户` 切换、排行条、汇总表（标签按 `分组 / 标签名` 展示并标注重叠说明）及点击直达流水页筛选；总览下方新增本期累计支付补贴条；同步支持 CSV / Markdown 导出当前维度表。
- **文档同步**：在 `docs/guides/web.md` 补充标签分组（`groupName`）用法说明以及报表多维度统计与补贴汇总说明。
- **验证**：`npm run build`、`npm run typecheck`、新增 `transaction-dimension-report.test.ts`、`report-dimensions.test.ts` 与 `design-scale.test.ts` 全部通过。

## 2026-12-01 — 记账金额支持 +- 算式与应付/补贴明细

- **核心解析与数据模型**：在 `packages/core/src/amount-expression.ts` 新增基于 `decimal.js` 的 `parseAmountExpression`，仅支持 `+` / `-`（含全角符号）精确计算；在 `Transaction` 及 SQLite `transactions` 表（schema v133，`migrations.ts` 支持从 v127–v132 无损升级）新增 `amountExpression`、`grossAmount`（应付）、`subsidyAmount`（补贴）三个可空字段，账务核心 `amount` 仍严格存最终实付，不影响账户余额、对账、报表、预算、拆分和退款上限。
- **录入与展示**：在完整流水表单（`forms.tsx`、`EntityFormFields.tsx`、`EntityFormModal.tsx`）和快速记账弹窗（`QuickExpenseModal.tsx`）支持直接输入如 `20-1.37`、`20-1-0.37` 并实时预览 `实付 18.63 · 应付 20 · 补贴 1.37`，编辑时自动回显原算式；流水列表与详情（桌面端/移动端）保持主金额为实付，有补贴时附加显示 `应付 / 补贴`。
- **验证**：`npm run build`、`npm run typecheck`、`npm test -w @zichan/core`（含新增 `amount-expression.test.ts`）以及 DB 迁移与 Web 表单/快记/图标/设计契约测试全部通过。

## 2026-12-01 — 补充高频跨品类聚合支出分类

- 在 `packages/core/src/category-catalog.ts` 新增 5 个默认启用二级分类：`商超采购`（`supermarket_shopping`）、`电商合单`（`online_bundle_shopping`）、`平台会员`（`platform_membership`）、`理发个护`（`personal_care`）以及 `报销垫付`（`reimbursable_expense`）；老账本启动维护时会自动补齐。
- 在 `apps/web/src/ui/EntityIcon.tsx` 补齐对应图标映射（`store` / `package` / `membership` / `haircut` / `receipt`），并在 `apps/web/src/payee-catalog.ts` 将新分类关联到「商超与生鲜」「电商购物」「会员与数字服务」场景。
- **验证**：`npm run build -w @zichan/core`、`npm test -w @zichan/core`（25 个文件、202 个测试）及 `apps/web` 分类图标/标签/商户/账本初始化测试全部通过。

## 2026-12-01 — 附件页可读关联、源头自动命名与无效附件清理

- **关联可读化与直达**：新增 `apps/web/src/attachment-presentation.ts`，按附件引用的 `entityType + entityId` 按需批量解析流水、物品、物品事件、耗材、使用记录、资产转换、游戏记录等关联摘要与状态（`active` / `voided` / `missing`），点击关联摘要可直接跳转至对应流水或物品；搜索同步覆盖文件名、备注、用途标签、商户、物品名、日期与 SHA-256。
- **文件命名与元数据编辑**：抽取 `apps/web/src/ui/AttachmentManagerSection.tsx` 替换资料管理页旧附件表，补充图片缩略图、用途标签、上传日期/大小/备注展示以及在线重命名/用途/备注编辑（内置「建议名称」按钮）；在 `Transactions.tsx` 和 `Fixed.tsx` 保存新附件时，对 `订单凭证.png`、`IMG_*`、`Screenshot_*`、`微信图片_*`、`image.png` 等默认文件名自动按日期与摘要生成可读名称（不破坏脱敏核对校验，也不覆盖用户自定义名）。
- **分类筛选与无效附件清理**：附件页新增 `全部 / 关联失效 / 已作废 / 正文缺失` 筛选条和「清理无效附件」弹窗，支持按类型勾选清理孤立附件、已作废记录附件与正文彻底丢失记录，并在 `attachment-storage.ts` 新增 `getLocalAttachmentTrashSummary` / `purgeLocalAttachmentTrash` 支持单独清空本机回收区缓存。
- **验证**：`npm run typecheck -w @zichan/web` 与 `npm test -w @zichan/web`（含新增 `attachment-presentation.test.ts` 与 `design-scale.test.ts`）通过。

## 2026-12-01 — 后台 UI 风格对齐、日志汉化、消闪屏与全平台高刷优化

- **「有本 · 大福帳」风格对齐**：将后台面板内多指标统计组收拢为连续墨线信息带（消除卡套卡）；`Badge` 改为 `var(--r-seal)` 方寸批注签，`Notice`、只读横幅与全局告警对齐前端左侧 1px 墨色短线；管理员登录／初始化页采用 2px 浓墨天头边、双线“题签”抬头、密码显隐切换与细墨线权限说明；顶栏外观切换按题记格分组；右侧详情抽屉补齐 2px 浓墨天头边与子母标题线；只读预览横幅抽离样式；图表 0 轴采用 `--border-strong` 浓墨基座线与 `--font-numeric` 等宽数字；清理内联样式与硬编码色。
- **日志管理汉化与时间控件**：日志工作台接入 `log-presentation.ts` 中文事件词典，补齐系统日志组件／消息、登录日志认证事件／原因码与操作日志兜底对象名的中文映射（详情抽屉保留原始代码）；后台时间范围筛选的起始／结束时分替换为共用 `DateTimeInput`（`type="time"`）。
- **消除后台刷新闪屏**：`AdminApp` 新增独立 `booting` 启动态，避免会话恢复前闪现登录页和红色告警条；`AdminClient.restore` 复用刚完成的健康检查，减少一次启动期 `/api/health` 往返。
- **全平台 120Hz 高刷性能优化**：`useRecordGestures` 改用 `requestAnimationFrame` + 直接 DOM `translate3d` 与被动 `scroll` 监听，实现横滑零 React 重渲染；iOS `Info.ios.plist` 新增 `CADisableMinimumFrameDurationOnPhone` 解锁 120Hz ProMotion；流水日卡与后台用户卡片增加 `content-visibility: auto`，移除金额输入 `box-shadow` 过渡。
- **文档同步**：更新 `apps/web/DESIGN.md`，修正 `.impeccable/surfaces/src-admin-adminapp-tsx.md` 并删除旧孤立 brief，同步 `.impeccable/design.json`。
- **验证**：`npm test -w @zichan/web`、定向日志／设计／手势／时间测试、`npm run typecheck` 及 `impeccable detect --json src/admin`（0 告警）全部通过。

## 2026-12-01 — 统一全平台应用名称与「有本」图标

- 将全平台原生配置应用名统一为「有本」（`tauri.conf.json`、`Cargo.toml`、`installed-files.json`、`portable.rs`、`native_backup_export.rs` 及 Windows/Linux 发布校验脚本）；Linux 发布包保留 ASCII 名 `Zichan`，`portable.rs` 清单校验同时兼容新版 `"有本"` 与旧版 `"资产生命周期"`。
- 基于 `apps/web/src/assets/brand-mark.svg` 生成暖纸底（`#ebe7dc`）+ 朱红账本线框（`#b63226`）的高分辨率图标，并通过 `tauri icon` 同步替换 Windows（`.ico`/SquareLogo）、macOS（`.icns`）、Linux、Android（`mipmap-*` + `ic_launcher_background.xml`）、iOS（`AppIcon-*`）以及 PWA（`apps/web/public/icons/*.png`）全部旧占位图标。
- 验证：`npm run release:check` 与 `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib portable`（13/13）全部通过。

## 2026-12-01 — 修复移动端指纹 / 人脸解锁重复验证与本地模式快捷解锁

- 新增 `markAppRecentlyUnlocked()`，在本地密码解锁（`store.tsx`）、服务器账号解锁（`AccountProtectionGate.tsx`）和离线密码解锁（`OfflineAccountGate.tsx`）成功后记录最近解锁时间，避免进入主界面时 `AppSecurityGate` 再次弹窗要求指纹/人脸。
- 为本地账本模式补齐冷启动生物识别快捷解锁：`offline-access.ts` 增加本地模式 7 天加密快捷凭据存取（非导出 AES-256-GCM 密钥 + AAD 绑定），`DeviceSecurityPanel` 开启/关闭开关时同步保存/清理，`DeviceStorageGate` 冷启动支持直接刷指纹/人脸进入并保留密码回退。
- 将 `DeviceSecurityPanel`（指纹 / 人脸解锁开关）从设置页「本机备份」折叠面板移至「解锁与安全」分区直接展示。
- 验证：`npm run typecheck` 全工作区通过；`npm test -w @zichan/web`（135 个文件、1021 个测试，含新增生物识别解锁用例）全部通过。

## 2026-12-01 — 图表抗锯齿，周报与 PDF 加图表

- 网页环形图由 `conic-gradient` + `border-radius` 改为 SVG 扇形路径，消除外缘与扇区交界处的毛刺。
- 新增 `apps/sync-server/src/chart-png.ts`：无依赖的 4×4 超采样 PNG 光栅器，画环形图与分组柱状图；`smtp-client.ts` 把邮件 HTML 中的 `data:image/png` 改写成 `cid:` 内嵌附件。日报、周报、月报邮件新增支出分类占比环和上期对比柱（隐私模式不画对比柱）。
- PDF 导出（日常收支）首页新增支出构成环与图例，浏览器本地用画布绘制。
- 验证：`chart-png.test.ts`（解码 PNG 断言抗锯齿过渡、分隔缝、柱高、cid 拆分）、`report-pdf.test.ts` 及类型检查。

## 2026-12-01 — 修复发布 CI 测试竞态

- Windows 测试夹具对保留端口的 `EACCES` 增加重试，避免监听失败后等待测试超时；PDF 多页识别测试等待 OCR 完成后再断言候选与脱敏结果。
- 验证：`admin-traffic.test.ts`、PDF 提取定向浏览器测试及同步服务类型检查通过。

## 2026-12-01 — 修复发布锁文件

- 发布 CI 发现版本替换误改 `arrayvec` 的 Cargo 依赖版本，导致校验和不匹配；恢复为原锁定的 0.7.8，项目版本保持 0.7.9。
- 验证：`cargo check --release --locked`、Cargo 格式检查和 `npm run release:check` 通过。

## 2026-12-01 — 0.7.9 发布准备与界面测试修复

- 统一工作区、桌面壳、安装标记及部署示例版本为 0.7.9，补充发布说明。
- 按新版手机入口、账户工作区、日期范围弹片和表单关闭方式修复浏览器测试；等待草稿弹窗关闭后再导航，消除时序竞争。主套件与账号套件的结果目录改为同级，账号操作设置 15 秒超时以便及时发现失效定位器。
- 验证：`npm test` 全工作区通过（同步服务 1 项跳过），`npm run typecheck`、`npm run lint`、`npm run release:check`、`npm run build:server` 通过。发布测试 Windows 下 37 通过、8 跳过；Linux 专项验证见下方记录。
- 浏览器测试修复后完整复跑：主套件 `npm run test --prefix tools/e2e` **145/145 通过**（11.0 分钟）；账号套件 `npm run test --prefix tools/e2e -- --config account.config.mjs` **108/108 通过**（8.7 分钟）。两组并行运行，结果分别保存在同级目录。

## 2026-12-01 — CI 提速优化

- **原因**：PR 连续推送时旧运行不会取消；Playwright 浏览器与 `tools/*` 依赖未缓存；Dockerfile 先复制全部文件导致 `npm ci` 层频繁失效；部分步骤重复运行。
- **改动**：CI 增加仅取消 PR 旧运行的 concurrency、依赖及 Playwright Chromium 缓存，移除重复测试与冗余 cargo 检查；容器作业使用 Buildx GHA 缓存，Dockerfile 先复制各 package.json 再安装依赖。Android 发布缓存 Gradle，镜像升级测试增加 PR 触发。
- **验证**：workflow YAML 解析通过；实际提速需在 GitHub 上观察。静态检查在 Linux 测试机通过。
- **Linux E2E 局限**：主套件 145 例中 141 通过、3 个偶发、1 个请求超时；账号套件在高负载机器上多例超时且未跑完。因此暂时保留 Windows CI，待干净 runner 复测。

## 2026-12-01 — 全量 CI 跑通、E2E 测试契约对齐与文档/配置校准

- **保持 `db907e2` 与 `cc4ff8f` 完整设计，对齐 E2E 测试用例**：
  - 保持 `apps/web` 中移动端与桌面端设计优化 100% 完整，绝不劣化或回滚任何产品端设计。
  - **记账触发与导航适配**：移动端采用底栏高亮操作「快速记账」（记一笔），桌面端使用标题栏「+ 记账」；测试助手 `openNewTx` 及相关用例根据视口自适应调用，避免在视口切换与元素重绘时尝试点击已卸载的桌面按钮。
  - **模态表单关闭与草稿生命周期**：移动端紧凑表单精简底部冗余「取消」按钮，统一使用头部无障碍关闭按钮（`aria-label="关闭"`）；未保存草稿确认弹窗对齐「保留草稿」与「放弃修改」操作契约；草稿列表附件计数统一对齐 `${count} 附件` 格式。
  - **「更多」导航中心布局**：移动端「更多」页面（关闭按钮 `关闭更多页面`）采用 2×2 磁贴（报表、资产转换、资料管理、同步与备份）与下属任务列表布局；预算与账单计划直达流水二级页签，测试用例相应对齐进入路径与文案正则。
  - **账户工作区归拢至资产**：移动端账户体系与核对工作区归入「资产」（`assets/accounts`），对账与编辑在 `.zc-account-workspace-detail` 详情容器下开展，测试自适应桌面（`transactions/accounts`）与移动端（`assets/accounts`）路径。
  - **移动端总览与日历精简**：移动端总览展示概况、日程条（带「月历」展开按钮）与最近流水，账单提醒收归日历与收支账单页；时间范围选择在移动端采用底部弹片；修复 `page.reload()` 导致测试固定时钟丢失跨月的问题；事件详情通过 `.zc-calendar-detail` 定位断言农历周岁。
  - **分类与类型分段条单选适配**：移动端交易类型采用顶部单选分段条（`role="radiogroup"`），测试 `selectValue` 增强对单选按钮组的自适应支持。
  - **批量选择模式与手势**：移动端流水默认隐藏行复选框，必须先在「更多操作」进入「批量选择」模式再执行多选与批量修改。
  - **视口滚动锁定断言**：将断言目标由 `body` 改为 `html`，匹配 `useBodyScrollLock` 锁定 `scrollingElement` 的新契约。
  - **月初跨月时序注入**：在测试用例中注入固定测试时钟（`page.clock.setFixedTime`），防止月初跨月默认筛选导致测试失败。
- **文档与部署编排校准**：
  - [`README.md`](README.md)、[`compose.yml`](../compose.yml) 与 [`docs/deployment/production-deployment.md`](../docs/deployment/production-deployment.md)：修正长期残留的 `v0.6.0` 历史默认镜像与全新安装命令，统一校准为当前版本 `v0.7.8`。
- **Linux 测试机（192.168.2.167）全量 CI 验收**：
  - 更新启动器集成测试：`node tools/release/tests/update-launcher-integration.test.mjs` 通过（1/1）。
  - 镜像跨版本平滑升级测试：`node tools/release/tests/image-upgrade.test.mjs` 通过（6 通过，1 跳过）。
  - Cloudflare 真实 IP 恢复测试：`bash tools/deployment/test-cloudflare-realip.sh` 在隔离 OpenResty 环境下验证 IPv4/IPv6 恢复、伪造头拒绝及非法 IP 丢弃，全部通过。

## 2026-11-30 — 桌面端总览、日历、报表与弹窗滚动锁定优化

- **桌面端总览、日历与报表对齐打磨**：[`Reports.tsx`](../apps/web/src/screens/Reports.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 为报表图表卡片启用等高拉伸（`stretch`），统一头部标题与图表主体基线；[`Dashboard.tsx`](../apps/web/src/screens/Dashboard.tsx) 与 [`dashboard.ts`](../apps/web/src/selectors/dashboard.ts) 在桌面端去重动态流水流与近期交易列表，并自动折叠未配置资产时的空投资指标；[`HomeCalendar.tsx`](../apps/web/src/ui/HomeCalendar.tsx) 与 [`home-calendar.css`](../apps/web/src/ui/home-calendar.css) 统一顶部栏控件尺寸、按钮高度及左右分栏对齐；[`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 在桌面视图下自动隐藏触控手势提示。
- **弹窗背景视口滚动锁定重构**：[`body-scroll-lock.ts`](../apps/web/src/ui/body-scroll-lock.ts) 改为仅锁定 `document.scrollingElement`（即 `<html>`），不再同时对 `<body>` 施加破坏性定位，彻底解决在长页面弹窗弹出时导致 sticky 顶栏、侧边栏吸附闪烁以及吸附元素错位的问题；同步更新 [`body-scroll-lock.test.ts`](../apps/web/test/body-scroll-lock.test.ts) 与 [`responsive-contract.test.ts`](../apps/web/test/responsive-contract.test.ts)。
- **验证**：Web 工作区测试全量通过，设计契约与无障碍测试通过。

## 2026-11-30 — 手机 Web 与 Android 端 UI/UX 及壳层全面优化

- **手机 Web 基建、安全区与离线流量减负**：新增 [`manifest.webmanifest`](../apps/web/public/manifest.webmanifest) 与 PNG/`apple-touch-icon` 图标，将 [`appearance.ts`](../apps/web/src/appearance.ts) 主题与 `theme-color` 同步前移至 [`main.tsx`](../apps/web/src/main.tsx) 入口覆盖所有登录前门禁页；新增 [`mobile-viewport.ts`](../apps/web/src/ui/mobile-viewport.ts) 监听 `visualViewport`，软键盘弹起时自动隐藏普通页底栏并同步 `--zc-vvh` 与 `--zc-vv-top`，搭配全屏弹窗顶对齐与不透明纸面底色解决 iOS Safari 键盘弹起时暴露底层页面及遮挡底栏的问题；修正 [`styles.css`](../apps/web/src/styles.css) 安全区作用域（去掉底部 `ActionSheet` 顶部刘海留白并补齐底部安全区）及 [`WebAccountApp.tsx`](../apps/web/src/WebAccountApp.tsx)、[`FirstServerConnectionGate.tsx`](../apps/web/src/ui/FirstServerConnectionGate.tsx) 顶部安全区；修复 [`Reports.tsx`](../apps/web/src/screens/Reports.tsx) 390px 顶栏「更多报表」与「导出」重叠及空明细提示；[`offline-build.ts`](../apps/web/offline-build.ts) 移除未使用的 `11.34 MB` 重复 OpenCV `worker-entry-*.js` 并将 PDF `.bcmap`/`.pfb`/`.ttf` 移出首屏原子预缓存，[`offline-worker.js`](../apps/web/offline-worker.js) 复用已缓存内容哈希资源，消除首开及升级时 10.3 MB 字体双倍下载。
- **Android 壳层适配、返回栈与备份导出打通**：[`MainActivity.kt`](../apps/desktop/android/MainActivity.kt) 改用 `windowInsets.inset(bars)` 消除软键盘上方导航栏双重留白，并同步深浅色纸面启动底色与系统栏图标明暗；扩展 [`SystemSharePlugin.kt`](../apps/desktop/plugins/system-share/android/src/main/java/com/zichan/systemshare/SystemSharePlugin.kt)、[`models.rs`](../apps/desktop/plugins/system-share/src/models.rs)、[`device-capabilities.ts`](../apps/web/src/device-capabilities.ts) 与 [`backups.ts`](../apps/web/src/db/backups.ts) 支持移动端 `base64` 二进制系统分享 `.zcbak` 加密备份，解决 Android 端调用桌面另存为报错的问题；[`mobile-dialog-history.ts`](../apps/web/src/ui/mobile-dialog-history.ts) 与 [`App.tsx`](../apps/web/src/App.tsx) 解耦 `767px` 限制保护折叠屏/平板未保存表单、清除刷新残留 `zcDialog`、接入 `isMobileDialogHistorySettling()`、修复 [`AppSecurityGate.tsx`](../apps/web/src/ui/AppSecurityGate.tsx) 返回穿透与 30s 后台宽限期、[`DcaPlans.tsx`](../apps/web/src/screens/DcaPlans.tsx) 详情返回及 [`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 同级页签 `replaceState`，并为「更多」进入的二级页补齐顶栏 `← 更多` 返回入口与手机「账本日滞后」徽章；[`mobile_updates.rs`](../apps/desktop/src-tauri/src/mobile_updates.rs) 与 [`ClientUpdatePanel.tsx`](../apps/web/src/ui/ClientUpdatePanel.tsx) 改用连接/读超时、复用已校验缓存 APK 并增加进度条；[`DeviceSecurityPanel.tsx`](../apps/web/src/ui/DeviceSecurityPanel.tsx) 在移动原生壳下正确标记不支持 Web 通知。
- **手机端菜单重构与单一归属收拢**：彻底消除多处重复入口——[`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 手机端「收支」页签收敛为 `流水 / 预算 / 账单与还款` 并新增 `accountsOnly` 模式，[`Assets.tsx`](../apps/web/src/screens/Assets.tsx) 手机端「资产 → 账户」直接承接完整账户工作区（原币余额、默认收支、账户流水、对账与增删改）成为唯一账户入口，[`App.tsx`](../apps/web/src/App.tsx) 在手机端自动将旧 `transactions:accounts` 深链重定向至 `assets:accounts`；[`App.tsx`](../apps/web/src/App.tsx)「更多」菜单升级为全屏纸面页面（去掉半屏抽屉、圆角和假拖拽条，采用顶部「常用功能」2×2 卡片宫格 + 下方「账本与我的」分组列表，右上角 `×` 或系统返回退出）并精简为 8 项（移除重复的预算、账单与还款、物品资产），为二级页补齐顶栏 `← 更多` 返回与手机「账本日滞后」徽章；[`Manage.tsx`](../apps/web/src/screens/Manage.tsx) 手机端目录移除重复「账户」，[`SettingsPage.tsx`](../apps/web/src/screens/SettingsPage.tsx) 手机端首页移除底部重复的「资料管理 / 我的账号」；同步移除账户详情、持仓详情、[`History.tsx`](../apps/web/src/screens/History.tsx) 及 [`Manage.tsx`](../apps/web/src/screens/Manage.tsx) 手机端重复标题。
- **手机端首页总览 3 卡重构**：[`Dashboard.tsx`](../apps/web/src/screens/Dashboard.tsx) 手机端将时间切换器嵌进「账本概况」抬头（副标题同步展示当前选中日期区间，仅自定义时展开起止日期），概况带升级为「1 主大字 + 3 辅列」结构并去掉冗余副文案；[`HomeCalendar.tsx`](../apps/web/src/ui/HomeCalendar.tsx) 与 [`home-calendar.css`](../apps/web/src/ui/home-calendar.css) 升级为第二位「日程与提醒」紧凑卡（合并个人日程、账单计划与信用卡还款日，支持一键展开月历或跳转账单管理），展开月历时手机端默认折叠筛选面板、将 `月/周/日/年/议程` 升级为低噪声分段器、月历单元收紧至 `54px` 居中并以朱色小圆点标记日程/提醒替代文字角标、隐藏重复期间大字及选中日期的 3 个冗余新建钮并保留当天收支小计，同时移除重复的独立「账单与还款」卡与空「期间动态」卡；[`DashboardRecent.tsx`](../apps/web/src/ui/DashboardRecent.tsx) 移除卡内冗余的 3 个跨页快捷按钮；仅在存在非零资产配置或「资产优先」模式时按需渲染「资产配置」与「查看完整指标」。
- **手机端「收支」页（流水、预算、账单与还款）重构**：[`DateRangeBar.tsx`](../apps/web/src/ui/DateRangeBar.tsx) 将时间视图切换（列表/年度/月历/单日）改为低噪声分段器；[`CalendarDatePicker.tsx`](../apps/web/src/ui/CalendarDatePicker.tsx) 扩展支持 `month`/`year` 粒度，全站替换 [`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 预算页、[`EntityFormFields.tsx`](../apps/web/src/ui/EntityFormFields.tsx) 表单与 [`TimelineExplorer.tsx`](../apps/web/src/ui/TimelineExplorer.tsx) 月历中所有原生 `<input type="month">`；[`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 在手机端「流水」页顶部保留紧凑「今日支出 / 本周支出」双列快捷条（点按筛选、再点恢复本月）并移除与总览重复的大块本月摘要卡，将带范围名与笔数的轻量小计条移至筛选区下方紧贴流水列表、隐藏标题行重复的实心 `[+ 记账]`、默认隐藏每行左侧 44px 批量复选框列（改由「更多操作 → 批量选择」按需开启）、并在每日小计行隐藏零值收入及 1–2 天时的冗余展开栏；「预算」页新增本月总预算进度条、将年度/月份切换改为分段器（保留唯一朱色 `[+ 预算]` 主钮）、精简单条卡片结转文案并将年度 12 月改为 2 列网格；「账单与还款」页将常用账单快捷芯片改为单行横滑、隐藏 0 期次待补齐横幅并将「执行历史」改为默认折叠（含失败时自动展开）。
- **首屏减负与触控微交互**：[`Dashboard.tsx`](../apps/web/src/screens/Dashboard.tsx) 与 [`HomeCalendar.tsx`](../apps/web/src/ui/HomeCalendar.tsx) 在手机端将最近流水与账单提醒提至首屏，日历默认折叠为紧凑「今日日签条」并收敛视图切换按钮的实心朱色；[`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 手机页签统一为底线墨签、手势说明支持永久关闭、空数据时折叠零值图表、修复模板标签折行及执行历史表卡片化；[`Game.tsx`](../apps/web/src/screens/Game.tsx) 禁止手机空状态自动聚焦弹键盘；全站补齐 `:active` 纸墨微压反馈，[`useRecordGestures.ts`](../apps/web/src/ui/useRecordGestures.ts) 新增跟手阻尼位移与轻震反馈。
- **手机端记账弹窗与关闭确认优化**：[`styles.css`](../apps/web/src/styles.css) 消除手机端全屏弹窗 `.zc-entity-modal` / `.zc-conversion-modal` 与 `.zc-dialog-head` 的双重安全区与双重左右内边距；[`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx) 将手机端交易类型改为顶部单行分段器（`支出 | 收入 | 转账`），账户独立占整行，草稿折叠区收紧为无框单行触发与紧凑列表，底栏去重「取消」并开放「再记一笔」+ 主宽「保存」；未保存关闭确认弹窗按钮文案精简为 `保留草稿 / 放弃修改 / 继续编辑`，并在手机端对三按钮确认弹窗改为全宽纵向堆叠避免文字换行；[`draft-preferences.ts`](../apps/web/src/draft-preferences.ts) 与 [`DraftSettings.tsx`](../apps/web/src/ui/DraftSettings.tsx) 新增「关闭未保存的记账弹窗」本机偏好（每次弹窗询问 / 直接关闭不保存草稿 / 自动保留草稿并直接关闭）并接入 `EntityFormModal`；[`CategoryPicker.tsx`](../apps/web/src/ui/CategoryPicker.tsx) 移除小屏横向一级分类胶囊条，恢复清爽纵向选择。
- **手机端「资产」页（账户、持仓、物品）重构**：[`AccountDefaultSettings.tsx`](../apps/web/src/ui/AccountDefaultSettings.tsx)、[`AccountsWorkspace.tsx`](../apps/web/src/ui/AccountsWorkspace.tsx) 与 [`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 在手机端将「默认收支账户」退居资金账户下方并默认折叠为单行摘要、默认不自动选中首个账户（点按账户后才展开账户详情与流水并支持收起），使账户清单与余额直接占首屏；精简主按钮为 `+ 添加账户`、账户数 ≤ 5 且无筛选时隐藏搜索栏；[`Assets.tsx`](../apps/web/src/screens/Assets.tsx) 手机端「持仓」页新增顶部估值汇总条与快捷「买卖 / 换汇」入口；[`FixedInventory.tsx`](../apps/web/src/ui/FixedInventory.tsx) 手机端隐藏与 4 格统计重复的独立状态按钮行，并将视图切换、查看已归档与全选收入「视图、排序与批量」折叠区，同时修复 [`styles.css`](../apps/web/src/styles.css) `.zc-fixed-query input` 误拉宽复选框导致「管理位置」按钮覆盖「只看待处理」文字的问题。
- **Android 原生指纹 / 人脸免密解锁账本**：[`AccountProtectionGate.tsx`](../apps/web/src/ui/AccountProtectionGate.tsx) 与 [`DeviceSecurityPanel.tsx`](../apps/web/src/ui/DeviceSecurityPanel.tsx) 为原生端持久化 7 天可信设备密钥缓存（`rememberDevice()`，Web 端隐藏无效的生物识别开关保持简洁），[`NativeAccountGate.tsx`](../apps/web/src/ui/NativeAccountGate.tsx) 在冷启动且已开启「指纹 / 人脸解锁」时自动唤起系统生物识别验证并通过 [`unlockRememberedDevice`](../apps/web/src/offline-access.ts) 直接解锁账本，无需每次启动输入账号密码（同时保留「改用账号密码登录」一键回退）。
- **手机端时间范围与日期快捷控件升级**：[`dates.ts`](../packages/core/src/dates.ts) 与 [`DateRangeBar.tsx`](../apps/web/src/ui/DateRangeBar.tsx) 新增 `yesterday`（昨天）、`day_before_yesterday`（前天）、`last_week`（上一周）预设；[`TimeRangeSelect.tsx`](../apps/web/src/ui/TimeRangeSelect.tsx) 在手机端改为底部 3 列纸面宫格选择面板（告别原生 `<select>` 滚轮），一键选中即关；[`DateTimeInput.tsx`](../apps/web/src/ui/DateTimeInput.tsx) 日期选择弹窗补齐「前天」「上一周」快捷按钮，[`calendar-date-picker.css`](../apps/web/src/ui/calendar-date-picker.css) 同步收敛年/月/日页签为低噪声分段器。
- **验证**：全仓 `npm run typecheck` 通过，`npm test -w @zichan/web` 共 135 个测试文件 1014 项全部通过（含 `design-scale.test.ts` 设计尺度契约与新增 `mobile-viewport.test.ts` 软键盘视口同步），`npm run build -w @zichan/web` 生产构建通过且已移除 11.34 MB 冗余 `worker-entry-*.js`；`npm run lint` 通过。

## 2026-11-29 — 0.7.8 发布回归修复

- 修正连续记账复选框的标签与辅助说明，避免分类、描述字段被误匹配；主题选项分离无障碍名称与说明。后台外观控件恢复 44px 触控高度，手机概览将待处理事项提前，保持视觉与阅读顺序一致。
- 根据新版日历设置、主题、资产选择与附件处理流程更新浏览器回归，保留离线识别、草稿和刷新后的记录检查；记账回归等待保存弹窗关闭后立即刷新。
- 验证：完整普通浏览器回归 145 项、账号浏览器回归 108 项通过；Windows 构建、Lint、类型检查和发布检查通过。Windows 覆盖率因端口绑定被拒绝中断；Linux 上所有者恢复专项、发布门禁及先构建后的全量覆盖率均通过。

## 2026-11-28 — 准备 0.7.8 发布

- 将工作区、桌面安装配置与锁文件统一升级到 0.7.8，整理自 0.7.7 起的用户可见变化。正式发布由版本标签触发跨平台构建、签名与产物验证。
- 本机运行 `npm run ci`；Windows 不支持的 Linux 专项由发布流水线执行。

## 2026-11-28 — 附件 OCR 交互减负与单据字段防撑胖优化

- **桌面端独立双栏提取弹窗与信息精简**：[`AttachmentProcessing.tsx`](../apps/web/src/ui/AttachmentProcessing.tsx)、[`AttachmentReviewField.tsx`](../apps/web/src/ui/AttachmentReviewField.tsx)、[`OrderPrivacyEditor.tsx`](../apps/web/src/ui/OrderPrivacyEditor.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 将电脑端「提取信息」从主表单内联展开改为独立双栏弹窗（左栏图片与脱敏预览，右栏识别结果核对），消除主表单被撑爆及双底栏套娃；新增 [`partitionCaptureFields`](../apps/web/src/order-capture/attachment-review.ts) 默认只列出实际识别出值的字段，未识别或与当前币种一致的字段统一收入「手动补填其他字段」折叠区；打码预览画布上方保留紧凑工具条（框选补充、撤销、对比原图、缩放），将逐条自动区域列表与像素坐标微调收进「遮盖区域明细与微调」折叠区，放弃确认统一复用 `ConfirmDialog`。
- **一键「仅填入信息（不留图）」与单步确认打码应用**：底栏新增旁路按钮「仅填入信息（不留图）」（桌面端与手机端首屏页签均可一键回填勾选字段并移除临时截图，免去打码核对步骤）；保留脱敏图时由 `OrderPrivacyEditor` 暴露 `prepareRedactedRef`，看完预览直接点击「已核对打码并应用」一步编码无 EXIF 脱敏 PNG 并通过 `assertReviewedRedactedImage` 校验，省去先勾复选框解锁按钮再点应用的两步关卡。
- **单据/发票字段默认不撑开常用表单**：[`forms.tsx`](../apps/web/src/forms.tsx) 为 `orderNumber`、`trackingNumber`、`invoiceNumber`、`invoiceCode`、`invoiceDate` 启用 `keepInMore: true`（未在「记账字段」设为常用时，OCR 回填、草稿恢复与编辑均留在折叠区），并在 [`form-validation.ts`](../apps/web/src/form-validation.ts) 新增 `moreFieldsSummaryLabel` 接入 [`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx)，折叠标题实时显示 `更多字段（N · 已填：订单号、物流单号）` 摘要。
- **OCR 日期/时间控件统一、描述自动增高与中文输入法防打断**：[`AttachmentReviewField.tsx`](../apps/web/src/ui/AttachmentReviewField.tsx) 的日期与时间字段接入全站统一的 [`DateTimeInput.tsx`](../apps/web/src/ui/DateTimeInput.tsx)；[`EntityFormFields.tsx`](../apps/web/src/ui/EntityFormFields.tsx) 新增 `AutoGrowTextarea` 与 `ImeTextInput`，在 `compositionstart`–`compositionend` 拼音组词期间缓冲本地草稿、不触发外层表单重渲染与草稿自动保存写回，并在 [`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx) 防止异步草稿就绪后抢占已聚焦输入框焦点，解决备注等字段偶发吞拼音/无法上屏汉字的问题；[`forms.tsx`](../apps/web/src/forms.tsx) 将日常记账「描述」改为单行起跳、通栏自动增高文本框（`singleLine: true`），长商品标题与多行备注均可随内容自动增高。
- **预算支持直接选择一级支出分类并汇总子分类支出**：[`domain-validation.ts`](../packages/db/src/domain-validation.ts) 新增 `budgetCategory` 校验，允许分类预算选择一级或二级支出分类（仍拒绝收入分类与无效节点）；[`EntityFormFields.tsx`](../apps/web/src/ui/EntityFormFields.tsx)、[`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx) 与 [`forms.tsx`](../apps/web/src/forms.tsx) 为 `budgetCategoryForm` 的分类选择器启用 `allowParentSelection: true` 并在 `normalizeValues` 保留已选一级分类 ID；[`transactions.ts`](../apps/web/src/selectors/transactions.ts) 的 `buildBudgetRows` 通过 `categoryLevelIndex` 将所有子分类实际支出汇总计入对应一级分类预算（与 `@zichan/core` 的 `evaluateBudgetAlerts` 口径一致）。
- **补齐定投计划表单选币预设与定投工作区页面**：[`forms.tsx`](../apps/web/src/forms.tsx) 为 `dcaPlanForm` 的 `targetAssetId` 与 `baseCurrencyAssetId` 接入 `assetPresetOptions: true`（一键启用常用法币/稳定币/加密预设并优先排列非本位币标的）、补充目标与投入币种不可相同校验、将月度锚点/提醒天数/时区/默认路径/备注收进「更多信息」；[`DcaPlans.tsx`](../apps/web/src/screens/DcaPlans.tsx) 改用 `convert` 快照接入 `dcaExecutions` 与 `@zichan/core` 的 `nextUnhandledDcaOccurrence`、`buildDcaReport`，修正列表频率中文展示、补齐下期计划与逾期提醒、累计执行期数与累计投入、行内快捷「登记买入」与顶部「新建资产」入口，详情页新增累计获得/平均单价统计、暂停/恢复与未执行计划删除，以及完整历史执行记录表。
- **报表 PDF 300 DPI 无损清晰度升级与导出按钮归位**：[`report-pdf.ts`](../apps/web/src/report-pdf.ts) 将画布提升至 2× 超采样（`2480 × 3508`，约 300 DPI），改用浏览器原生 `CompressionStream('deflate')` 写入 PDF 无损 `/Filter /FlateDecode` RGB 图像流（老环境自动回退 300 DPI 高质 JPEG），并逐页释放画布内存，彻底消除文字、细墨线与朱印边缘的 JPEG 模糊噪点；[`Reports.tsx`](../apps/web/src/screens/Reports.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 将原本夹在汇总条与图表之间独占一行的「导出」按钮移至顶部报表页签栏右侧（`.zc-report-topbar` 独立承载下拉菜单，避免被横向滚动页签裁切），释放首屏纵向空间。
- **验证**：`attachment-review.test.ts` 与 `transaction-presentation.test.ts` 新增识别字段分流及单据字段折叠摘要断言；`impeccable detect` 0 告警，全仓 `npm run typecheck` 通过，`npm test -w @zichan/web` 共 134 个测试文件 1007 项全部通过，`npm run build -w @zichan/web` 生产构建与 `git diff --check` 通过。

## 2026-11-27 — 弹窗表单体验、视觉一致性与控件体系全面优化

- **表单实时反馈与焦点快捷键**：[`DialogShell.tsx`](../apps/web/src/ui/DialogShell.tsx) 与 [`WorkspaceDialog.tsx`](../apps/web/src/ui/WorkspaceDialog.tsx) 新增 `selectDialogInitialFocus`（桌面端优先聚焦表单首项而非右上角关闭钮，触屏避免误弹软键盘）与 `onSaveContinueShortcut`（`Ctrl/Cmd+Enter` 保存、`Ctrl/Cmd+Shift+Enter` 保存并继续）；[`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx) 实现修改字段即时清除对应 `fieldErrors`、将全局错误与错误字段跳转胶囊提升至固定底栏上方，并全量补齐 `aria-invalid` / `aria-describedby` 与 `[aria-invalid="true"]` 红框高亮。
- **跨弹窗头尾、控件与草稿关闭统一**：[`ConfirmDialog.tsx`](../apps/web/src/ui/ConfirmDialog.tsx) 新增可选第三动作（`secondaryLabel` / `onSecondary`）并补齐 `type="button"`；[`EntityFormModal.tsx`](../apps/web/src/ui/EntityFormModal.tsx)、[`QuickExpenseModal.tsx`](../apps/web/src/ui/QuickExpenseModal.tsx) 与 [`AddConversionModal.tsx`](../apps/web/src/screens/AddConversionModal.tsx) 在未保存关闭确认中统一提供「继续编辑 / 放弃修改并关闭 / 保留草稿并关闭」三选一；统一 [`QuickExpenseModal.tsx`](../apps/web/src/ui/QuickExpenseModal.tsx)、[`HoldingPriceModal.tsx`](../apps/web/src/screens/HoldingPriceModal.tsx)、[`CostBasisOpeningModal.tsx`](../apps/web/src/screens/CostBasisOpeningModal.tsx)、[`CalendarEntryEditor.tsx`](../apps/web/src/ui/CalendarEntryEditor.tsx)、[`AddConversionModal.tsx`](../apps/web/src/screens/AddConversionModal.tsx) 与 [`ReconciliationModal.tsx`](../apps/web/src/screens/ReconciliationModal.tsx) 的宋体 `<h2>` 标题、44×44 `×` 关闭钮、底部右对齐主操作与快捷键；`QuickExpenseModal` 移除私有内联输入框样式并复用 `.zc-input`/`.zc-select`，`HoldingPriceModal` 日期改用 `DateTimeInput` 并补充未保存退出确认。
- **字段控件增强、粘贴容错与组件拆分**：新增 [`form-number.ts`](../apps/web/src/form-number.ts)（`sanitizeNumericInput` 自动清洗千分位逗号、货币符号、全角数字/小数点/负号并接入全部财务金额表单）；从 `EntityFormModal.tsx` 拆出 [`CategoryPicker.tsx`](../apps/web/src/ui/CategoryPicker.tsx)、[`EntityFormFields.tsx`](../apps/web/src/ui/EntityFormFields.tsx) 与 [`ColorFieldInput.tsx`](../apps/web/src/ui/ColorFieldInput.tsx)（保持原导出 100% 兼容）；[`forms.tsx`](../apps/web/src/forms.tsx) 将分类/标签颜色升级为预设色板 + 取色器、预算月份升级为 `month` 控件，原生 `<select multiple>` 替换为多选标签芯片；[`PayeePicker.tsx`](../apps/web/src/ui/PayeePicker.tsx) 补齐 `combobox` 语义与上下方向键导航，桌面端建议列表改为浮层避免推挤表单；[`AddConversionModal.tsx`](../apps/web/src/screens/AddConversionModal.tsx) 折叠「常用目标资产」卡片使步骤 1 提至首屏，并支持点击字段标签聚焦控件；[`styles.css`](../apps/web/src/styles.css) 统一触屏 44px 触控目标。
- **日常收支弹窗视觉与首屏打磨**：修复金额大框自动聚焦时出现四周 2px 朱红框（误读为报错）的问题，改为聚焦底线高亮与轻底晕，金额右侧币种基线对齐且支持点击直接展开/聚焦币种选择；[`LedgerAttachmentField.tsx`](../apps/web/src/ui/LedgerAttachmentField.tsx) 与 [`EntityFormFields.tsx`](../apps/web/src/ui/EntityFormFields.tsx) 将裸露的浏览器原生文件输入框升级为纸面虚线投放条并支持拖拽高亮，「拍照」按钮仅在触屏设备显示；桌面端收紧右上角「常用／完整」分段控件至 32px 并改为浅朱选中态，避免与底栏「保存」主按钮抢焦点；桌面端日常收支将金额与分类等高并排、详情字段按双列紧凑排布，把「沿用常用字段」移至底栏左侧填补留白，交易时间默认精确到分钟（`HH:MM`），顶部「类型／账户」恢复一致小标题，「未完成草稿」列表支持单条删除与一键清空。
- **分类选择器面板扩尺、免滚动与筛选支持直选一级分类**：[`CategoryPicker.tsx`](../apps/web/src/ui/CategoryPicker.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 解除原有 `540×420px` 与列表 `max-height: 340px` 硬限，桌面端扩大至 `640px` 宽、`620px` 上限高度并将单行收紧至 `36px`（触屏保留 `46px`），把「显示隐藏」收到搜索栏同行，右侧二级分类与搜索结果在宽面板下升级为双列网格，同时改进视口中段触发器的防截断浮动定位，使支出 10 个一级、收入 3 个一级、收支全部 13~14 行及物品 7~8 行一级分类在桌面端均可一屏完整展示无需下滑；同时新增 `allowParentSelection` 选项（在右侧顶部与搜索结果中提供「{一级分类} · 全部二级分类」直选），并在 [`Transactions.tsx`](../apps/web/src/screens/Transactions.tsx) 流水筛选、[`FixedInventory.tsx`](../apps/web/src/ui/FixedInventory.tsx) / [`fixed-inventory.ts`](../apps/web/src/selectors/fixed-inventory.ts) 物品筛选与 [`AccountHistoryPanel.tsx`](../apps/web/src/ui/AccountHistoryPanel.tsx) 账户历史筛选中全面启用，记账/预算等表单仍保持必选二级分类。
- **记账常用字段补齐、分组展示与弹窗默认排序修正**：[`transactionFormPrefs.ts`](../apps/web/src/transactionFormPrefs.ts) 补齐 `assetId`（币种）、`orderNumber`（订单号）、`trackingNumber`（物流单号）、`invoiceNumber`（发票号码）、`invoiceCode`（发票代码）、`invoiceDate`（开票日期）6 个可选字段（默认常用仍为商家、地点、标签、备注），新增 `transactionFormFieldGroups` 划分为「日常补充」「币种与记账状态」「单据与发票」三组；[`form-validation.ts`](../apps/web/src/form-validation.ts) 的 `progressiveFieldGroups` 在用户勾选 `assetId` 时允许其升入常用区（未勾选时维持原行为收在更多字段）；[`TransactionFieldSettings.tsx`](../apps/web/src/ui/TransactionFieldSettings.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 升级为三组对齐网格呈现；[`forms.tsx`](../apps/web/src/forms.tsx) 修正 `transactionForm` 字段顺序，将转账/退款条件字段提至日期时间之后，并将附加字段统一按高频到低频排布（币种 → 商家/平台 → 标签 → 地点 → 待核实 → 交易时区 → 订单/物流 → 发票 → 成本核算 → 备注通栏置底），同时为单据与发票等短控件补齐 `half: true` 以便「更多字段」双列紧凑呈现。
- **验证**：新增 `form-number.test.ts`（4 项）并在 `transaction-presentation.test.ts` 补充常用字段分组与排序断言（+2 项）；全仓 `npm run typecheck` 通过，`npm test -w @zichan/web` 共 134 个测试文件 1005 项全部通过，`impeccable detect` 弹窗/表单文件 0 告警，`npm run build -w @zichan/web` 生产构建通过。

## 2026-11-27 — 「大福帳」主题装帧与账册风格深化

- **书衣 + 纸色 + 墨温装帧体系**：[`theme.ts`](../apps/web/src/theme.ts) 与 [`appearance.ts`](../apps/web/src/appearance.ts) 在保留 `terracotta`、`sage`、`plum` 兼容 ID 的基础上，新增 `indigo`（靛蓝衣 · 楮纸）、`ochre`（黄麻纸 · 栗壳）与 `ivory`（素宣纸 · 纯墨），共六套装帧；每套装帧同步联动侧栏书衣色（`--sidebar-*`）、账页纸色（`--bg`/`--surface`/`--border`）与墨温（`--fg`/`--fg-muted`/`--fg-subtle`），同时保持朱色主操作、收入藍、支出赤与矿物图表色槽一致，浅深两套均通过 ≥4.5:1 对比度检查（含侧栏文字对比度）。
- **书衣折口、朱签导航、页首题记格与开卷题签**：[`App.tsx`](../apps/web/src/App.tsx) 与 [`styles.css`](../apps/web/src/styles.css) 为侧栏右缘增加书衣包背折口压线，当前导航项升级为 `3×18px` 竖向方角朱签条；桌面页首底边升级为子母双墨线，并将右上角「报表币种｜账本日」收进双栏立账题记格（`.zc-header-colophon`）；登录与首次引导页顶部的 `.zc-auth-brand` 升级为双线内框「题签（題箋）」样式。
- **子母墨线、总账首叶、朱圈账历与账表数字**：[`styles.css`](../apps/web/src/styles.css) 为汇总信息带（`.zc-summary-bar`、`.zc-transaction-summary-grid`、`.zc-card-band`）、工作台总览首叶（`.zc-dashboard-overview` `2px` 浓墨天头 + 子母内线）与每日账页卡（`.zc-transaction-day`）增加账册栏线层级；[`home-calendar.css`](../apps/web/src/ui/home-calendar.css) 与 [`calendar-date-picker.css`](../apps/web/src/ui/calendar-date-picker.css) 将今日日期升级为「朱圈批日」圆印、选中日升级为四边朱砂内框；`--font-numeric` 优先采用 `DIN Alternate` / `Bahnschrift` 等宽账表数字并收紧大号金额字距；统一文本选中高亮与朱色输入光标。
- **朱印分量与对账落印反馈**：[`styles.css`](../apps/web/src/styles.css) 与 [`ReconciliationModal.tsx`](../apps/web/src/screens/ReconciliationModal.tsx) 强化 `.zc-ledger-stamp` 篆刻边框与印泥底晕，区分单笔方印与整期双边长方印（`.zc-ledger-stamp--session`），对账详情页头显示「已核对入册」，完成对账瞬间触发 `160ms` 短促落印反馈（遵循 `prefers-reduced-motion`）。
- **样张选择器与图表纸面刀口**：[`Settings.tsx`](../apps/web/src/screens/Settings.tsx) 将「视觉方案」升级为 6 张微缩账册样张卡（`.zc-theme-specimen`），直观呈现每套装帧的书衣、纸面、收支色与朱印；[`charts.tsx`](../apps/web/src/ui/charts.tsx) 在 `CompositionDonut` 多分类切片间留出纸色刀口间隙并为内环增加细墨边线；趋势柱与排行条改用 2px 微方角配浓墨标尺基座线。
- **PDF 纸本清册、移动朱签与后台同源装帧**：[`report-pdf.ts`](../apps/web/src/report-pdf.ts) 去除硬编码蓝灰表格与荧光绿正值，改用文献纸底、子母双墨线、右上角「有本清册」朱砂方印、开放式横纹账表及收入藍／支出赤配色；[`styles.css`](../apps/web/src/styles.css) 为手机底栏增加子母顶线与水平朱签标、为弹窗／操作面板增加 2px 浓墨浮笺天头；[`FixedInventoryCard.tsx`](../apps/web/src/ui/FixedInventoryCard.tsx) 与 [`History.tsx`](../apps/web/src/screens/History.tsx) 分别补充方寸器物状态签与操作历史四色批注签；[`AdminApp.tsx`](../apps/web/src/admin/AdminApp.tsx) 与 [`admin.css`](../apps/web/src/admin/admin.css) 同步书衣折口、竖向朱签选中条、子母顶栏并在后台顶栏提供六套装帧与明暗快捷切换；同步更新 [`apps/web/DESIGN.md`](../apps/web/DESIGN.md)。
- **邮件模板全链路统一为「大福帳」**：新增 [`email-theme.ts`](../apps/sync-server/src/email-theme.ts) 共用文献纸底、焦墨书衣页眉、朱砂方印、子母双墨线与账表数字样式；升级 [`user-reports.ts`](../apps/sync-server/src/user-reports.ts) 定时报表与待办提醒邮件（方角木刻进度尺 + 「有本清册／有本提醒」朱印），并为 [`server.ts`](../apps/sync-server/src/server.ts) 邮箱验证码、密码重置码、容量预警及 [`smtp-client.ts`](../apps/sync-server/src/smtp-client.ts) 管理员运维告警统一补齐同源 HTML 邮件（同时完整保留纯文本正文）。
- **报告与提醒开关修复及分项渠道路由**：[`styles.css`](../apps/web/src/styles.css) 修复 `.zc-notif-switch` 被全局 `button { min-height: 38px }` 撑成变形圆球的问题（固定 `46×26px` 轨道并保留触屏隐形热区，徽章改为方寸 `--r-seal` 样式）；[`user-reports.ts`](../apps/sync-server/src/user-reports.ts) 与 [`AccountNotificationsPanel.tsx`](../apps/web/src/ui/AccountNotificationsPanel.tsx) 为全部 9 类报告与提醒新增可选 `channels` 路由字段与行内「投递渠道」选择器，支持默认跟随全部已启用渠道，或为单条提醒单独指定仅推送 Bark／某 Webhook／仅 HTML 邮件。
- **验证**：`theme-contrast.test.ts` 新增侧栏对比度断言、`appearance.test.ts` 覆盖 `indigo` / `ochre` / `ivory` 持久化、`email-theme.test.ts` 覆盖大福帳邮件壳、转义及分项渠道解析；全仓 `npm run typecheck` 通过，`@zichan/web` 与 `@zichan/sync-server` 相关测试全部通过。

## 2026-11-27 — 全站图表失真与后台布局对齐修复

- **图表失真**：修复后台 [`TrendChart`](../apps/web/src/admin/chart.tsx)（仅用于「注册与邀请」）在稀疏日期分桶下均分占满画布导致柱子拉成巨大纯红方块的问题——在 [`trendGeometry`](../apps/web/src/admin/trend.ts) 增加可选 `maxBarWidth`，在 `TrendChart` 限制柱宽上限 `34`、补充 Y 轴参考线/刻度、X 轴日期标注与数值标签，并修正 `YYYY-MM-DD` / `YYYY-MM` 日期键被 `new Date()` 按 UTC 零点转本地时间产生 `08:00:00` 的偏差；同步放宽 [`MetricLineChart`](../apps/web/src/admin/chart.tsx) 左侧刻度边距至 `68` 并为折线图/柱状图设置 `max-height` 约束超宽屏拉伸；修复前台报表页 [`RankBars`](../apps/web/src/styles.css) 与 [`TimeTrendChart`](../apps/web/src/screens/Reports.tsx) 在少分类/少周期时柱宽铺满整列的问题（限制柱轨 `max-width: 56px` 居中）。
- **统计卡片与数据同步**：[`admin.css`](../apps/web/src/admin/admin.css) 将 `.zc-admin-stat` 改为纵向 flex 布局并使 `hint` 贴底对齐，压缩嵌入在统计值里的 `.zc-admin-button` 尺寸；[`InvitesPage.tsx`](../apps/web/src/admin/InvitesPage.tsx) 为「其中来自邀请」补充说明文案，并在生成、撤销/启用邀请码及顶部刷新时联动刷新 `growth.reload()`。
- **控件与双栏高度一致**：[`admin.css`](../apps/web/src/admin/admin.css) 将 `.zc-admin-button` 统一为 `min-height: 40px` 与输入框/下拉框/列选择器对齐（表格与账号 ID 紧凑按钮保留 `34px`），移除 `input[type="number"]` 多余外边距并启用等宽数字字体；将 `.zc-admin-two-column`、`.zc-admin-security-workspace`、`.zc-admin-resource-workspace`、`.zc-admin-monitor-grid` 改为 `align-items: stretch` 且统一面板外边距；替换 [`TrafficPanel.tsx`](../apps/web/src/admin/TrafficPanel.tsx) 与 [`PasswordResetIssuer.tsx`](../apps/web/src/admin/PasswordResetIssuer.tsx) 的原生 `<button>` 为 `<Button>`，为 [`MonitorPage.tsx`](../apps/web/src/admin/MonitorPage.tsx) 与 [`OperationsPage.tsx`](../apps/web/src/admin/OperationsPage.tsx) 独立跳转按钮补充顶部间距。
- **不对称并列卡片重构**：[`OverviewPage.tsx`](../apps/web/src/admin/OverviewPage.tsx) 与 [`admin.css`](../apps/web/src/admin/admin.css) 移除 `2fr / 1fr` 错位双栏，改为全宽分层布局——「常用操作」提至「服务状态」下方作为横向快捷操作条，避免「核心指标」（3 项）与「资源摘要」（5 项被挤成 `2+2+1`）并排形成半屏空白，并调整 5 项网格最小列宽（`150px`）使标准桌面端单行齐平；[`StoragePage.tsx`](../apps/web/src/admin/StoragePage.tsx)（`zc-admin-storage-workspace`）与 [`UserDetailPage.tsx`](../apps/web/src/admin/UserDetailPage.tsx)（`zc-admin-user-workspace`）改为全宽流式排列，消除「清理状态」单占半行、「容量与配额」半卡留白及窄列内表格横向溢出，并将 8 项网格（[`DatabaseDiagnostics.tsx`](../apps/web/src/admin/DatabaseDiagnostics.tsx)、用户「同步情况」）调整为 `minmax(200px, 1fr)` 以 `4+4` 对齐；[`TrafficPanel.tsx`](../apps/web/src/admin/TrafficPanel.tsx) 拆分「访问趋势」与「地区分布」全宽堆叠；[`SecurityPage.tsx`](../apps/web/src/admin/SecurityPage.tsx)「我的两步验证」4 项统计固定为 `2×2` 网格（`.zc-admin-security-stats`）与左侧密码表单视觉匹配；[`SettingsPage.tsx`](../apps/web/src/admin/SettingsPage.tsx)「版本与安全设置」6 项最小列宽收紧至 `155px`。
- **验证**：新增 `admin-trend.test.ts` 柱宽上限与纯日期坐标轴测试；全仓 `npm run typecheck` 通过，`npm test -w @zichan/web` 共 133 个测试文件 999 项全部通过。

## 2026-11-27 — 0.7.7 工作区提交与正式发布

- 按用户要求汇总当前工作区的报表通知、邮件 HTML 及前后台体验改动，版本统一为 0.7.7；发布说明补充用户可见变化与 0.7.6 过渡升级说明。0.7.6 已经通过既有发布工作流并正式发布，没有取消或改写其标签与产物。
- 简短本地检查：核心 202 项、Web 997 项、报表通知及更新相关服务端 19 项通过；服务端与 Web 构建、全仓类型检查、Lint 和发布一致性通过。清理界面迁移遗留的 3 个未使用导入。
- 后台浏览器 4 项回归全部通过，覆盖电脑、手机、深色与读取异常。用例适配新“未保存改动”提示及独立“运行与环境”分组，同时明确断言提示可见，保留设置保存与草稿保护断言；为操作增加 15 秒超时，避免定位失败时长时间等待。实际候选更新包 65830931 字节，仍低于旧版 64 MiB。
- 工作区功能提交 `3b5294e`，回归修复提交 `885a1ae`、`ccf6feb`；正式标签 `v0.7.7` 最终指向 `ccf6feb3b8a72e14e4312ee86d28c558c3a17609`。2026-11-27 16:02（北京时间）[0.7.7 正式发布](https://github.com/602star/zichan/releases/tag/v0.7.7)，[最终 Release 工作流](https://github.com/602star/zichan/actions/runs/45958057482)全部通过，包含两套浏览器、质量门禁、Rust、容器、各平台构件及安装验收。
- 首次 CI 质量、Rust 和容器通过，浏览器门禁发现表格行误设按钮角色导致行语义及手机长按回归、后台用户勾选区不足 44px、320px 首次引导标题折行，以及旧用例未适配新文案和注册策略确认。恢复表格行语义并保留键盘交互，修正触控尺寸和手机标题字号；用例保留原业务断言，并覆盖显式确认及两处邀请码复制入口。修复后普通浏览器相关 10 项、账号相关 7 项及 Web 997 项通过；已查看手机操作页与电脑账户流水截图。首次失败流程已停止，正式 Release 尚未创建，重新提交修复后触发同版发布，不改动已发布的 0.7.5／0.7.6。
- 第二轮 CI 的普通浏览器全套、质量、Rust 和容器通过；账号套件补查出同步列表的同类行角色遗漏及 HTTPS 测试代理退出时未清理上游连接。同步列表保留原生行语义，HTTPS 夹具主动清理已断开浏览器的上游请求，仍要求服务进程正常退出，不放宽退出码断言。同步跨服务器流程复验通过，HTTPS 异目录恢复连续三轮本地复验通过；提交后重新触发尚未公开的同版发布。
- 发布后核对 17 个资源齐全、非草稿且非预发布，校验和旁车与资源摘要一致，Android 与同步更新索引使用客户端固定公钥验签通过。正式更新包为 65830899 字节，SHA-256 `d03bc063fd965e784a4e2d00f5c45253531e0172c5223bf92d86a89242cb2617`；已下载该正式签名产物并实测在线／断网 OCR，通过且与公开下载资源相同。正式容器摘要为 `sha256:b785ce8fb01d257924fc9254bafc63ce00a22cecd705cf4aa0cbcb40d671b82c`。本轮未部署或升级生产实例。

## 2026-11-27 — 前后台用户视角 UX/UI 专项优化

- 前台用户路径：登录页移除硬编码 `system-ui` 字体、补充 `<BrandMark />` 品牌抬头、密码显隐切换与折叠式离线说明，并在无异常时隐藏冗余的「重试连接」；`store.tsx`、`FirstUseModeGate.tsx`、`FirstRunWizard.tsx`、`FirstRemoteLedgerRestoreGate.tsx` 与 `PreviewStoreProvider.tsx` 全面移除残留硬编码 `system-ui` 字体，首次模式选择页改用 `<BrandMark />` 与 `.zc-btn`，解锁/异常重置全部改用 `ConfirmDialog`；流水页保留长分类列宽同时拉大右对齐「金额」与左对齐「摘要」列间距，全折叠时隐藏空悬表头、≤2 天且 ≤10 笔默认展开，将快捷记账模板栏移至加载状态下方并加「快速记一笔：」前缀，筛选按钮文案改为「筛选（N）▾ / 收起筛选 ▴」消除歧义；流水页与报表页双环支出构成在未下钻时右侧显示二级细分引导占位，并为净额 0 元的退款抵消项补齐标注；物品清单顶部统计条补齐 `aria-pressed` 选中高亮，表格勾选框接入 `.zc-check-target`；资金账户页将重名按钮改为「在流水页筛选查看」并支持点击/键盘打开流水行；我的账号与同步页进度条改用主题语义条 `.zc-quota-meter`，报错改用 `CardAlert`，退出按钮加危险态，账号安全设备列表补齐 `.zc-btn` 并在展开时自动加载；日历编辑弹窗放弃确认改为 `ConfirmDialog`；`TimelineExplorer` 按日视图改用 `CalendarDatePicker`；快捷分类收支切换改用标准 `.zc-btn`。
- 管理后台运维路径：告警中心将筛选栏与「告警记录」置顶于「通知投递」之前、合并冗余空态并将 11 列精简为 7 列；用户详情页修复 `<PanelIndex>` 错放于加载失败分支的缺陷、将「用户支持摘要」前置到「处理该用户」之前并本地化全后台残留 `accountId` / `Request ID` 为「账号 ID」/「请求 ID」；后台 `Button` 新增 `primary`/`danger` 变体用于设置保存、邀请生成、任务创建、筛选主查询（日志/用户/会话）、2FA/改密与危险确认；系统设置将原先在每个分组下方重复渲染的「版本与安全设置 / 密钥状态 / 运行环境」收敛为独立「运行与环境」Tab 并本地化 `true`/`open`/`managed` 原始值，同时为分组 Tab 标记跨组未保存草稿提示；桌面端后台顶栏与左侧导航栏固定定位（`sticky` + 独立滚动）、移除侧边栏顶部重复的「工作台 + IP」区并收紧间距与细滚动条，常规桌面屏不再溢出滚动；全后台 6 个列表页的 `ColumnPicker`（「列显示 / 卡片信息」）统一为 40px 按钮样式、底部对齐并改为点击外部/Esc 关闭的浮层面板；日志管理页底部操作行改为 `align-items: flex-end` 对齐每页条数、字段网格放宽至 `260px` 消除 6+1 孤行；用户管理页新增「卡片 / 列表」视图切换与「邀请新用户」快捷入口，修复卡片「更多操作」贴底溢出、无限额卡片进度条基线错位与复选框垂直偏移；设备与会话页批量撤销补齐内联二次确认；账号安全页为绑定密钥、`otpauth` 链接和一次性恢复码补齐 `<CopyValue>`；注册与邀请页切换注册策略改为显式确认、邀请列表补齐一键复制；同步诊断页传输字节改用 `bytes()` 格式化；存储与备份页去除重复的读取时间提示；运行概览副标题并入 `PageHeader` 并规范化告警操作行；用户列表「更多操作」支持点击外部与 `Esc` 关闭、取消展开编辑时的整页单列跳动，并合并 `admin.css` 重复移动端抽屉样式。
- 验证：全仓 `npm run typecheck` 通过，`npm run build -w @zichan/web` 构建通过，`@zichan/web` Vitest 133 个测试文件 997 项及定向后台/设计契约测试全部通过。

## 2026-11-27 — 前端 UI 审计与一致性修复

- 修复十余处因样式迁移遗漏的基础 `display: grid` 与桌面列定义（预算网格、游戏概览／拆分、设置字段／分类／健康网格、资产转换头部／二级／卖出／步骤网格及同步向导网格）；补齐 `.zc-btn--icon` 与 `.zc-btn--outline` 修饰类，解决移动端日历翻页按钮横向溢出。
- 补齐 `--shadow-sm` 与 `--warning` 语义引用，清除 `Manage.tsx` 残留的旧版绿色硬编码背景；修正 `admin.css`、日历及选择器中的越阶字号、圆角和暗色失效阴影，合并重复的平板侧栏媒体查询并移除移动底栏 `backdrop-filter` 与过度 `prefers-reduced-motion` 全局过渡屏蔽。
- 修复触控热区退化（分类排序按钮 `44×44px` 与窄屏换行、附件表单与隐私选项、管理页页签及后台 `DataTable` 复选框）与无障碍缺口（恢复输入框 `:focus-visible` 外框、`AppSecurityGate` 接入 `DialogShell` 焦点锁定、可点击表格行键盘支持、补齐 `aria-expanded`/`aria-pressed` 与 `htmlFor`、`HomeCalendar` 删除改为 `ConfirmDialog`、统一加载占位样式）。
- 验证：`@zichan/web` Vitest 133 个测试文件 997 项全部通过，全仓 `npm run typecheck` 通过，`impeccable detect` 静态扫描从 14 项降至 1 项（`Sync.tsx` 二维码深色值）。未启动实时浏览器做像素截图对比。

## 2026-11-27 — 0.7.6 发布准备

- 按用户要求仅做简短本地验证：更新器／更新源 16 项通过；发布脚本 37 项通过、8 项平台或条件用例跳过；服务端及 Web 构建通过，实际签名更新包资源加载、在线及断网 OCR 回归通过。沿用本轮修改已通过的类型检查与 Lint，不重复运行整套本地账本／测试机流程。
- 所有工作区、npm／Cargo 锁文件、Tauri 与安装模式版本统一为 0.7.6。该版作为旧更新器到 512 MiB 的过渡包，打包时强制不超过旧版 64 MiB；实际本地候选为 65673939 字节。发布说明聚焦大小上限与连续 10 分钟无数据超时，不改写 0.7.5 产物。
- 本地发布一致性及差异检查通过，提交并推送正式标签后，由现有 Release 工作流执行构建及门禁。正式发布结果完成后补记。

## 2026-11-27 — 自更新包上限调整为 512 MiB

- 按用户要求，将服务端更新下载、包解析、发布打包、签名、独立验包及解码文件合计上限统一为 512 MiB；签名／验包先检查文件大小，拒绝超大候选后再读入内存。大包下载按连续 10 分钟无数据超时，每个非空数据块重置计时，不限制持续下载的总时长；首个数据块也受此等待限制，清单仍为 30 秒总超时，签名、路径和 500 文件限制保持原规则。
- 保留公共资源 gzip，避免实际传输和 JSON／Base64 内存开销无谓增大。文档明确旧 0.7.5 更新器仍限制 64 MiB，需要先通过符合旧限制的过渡包或部署方式升级程序；本轮不替换已发布产物。
- 定向验证：服务端更新器／更新源 16 项通过（含虚拟时钟模拟持续 27 分钟下载、最后数据后精确 10 分钟超时、空数据不续期、未收到响应头超时和清单总超时），发布打包／签名／备份 4 项通过。实测超过旧上限的包可打包、签名、验签和解析；超过 512 MiB 的包在读取／哈希前拒绝。服务端构建、全仓类型检查、Lint 及发布一致性通过；实际签名包在线／断网 OCR 回归通过。完整发布脚本 Windows 37 项通过、8 项跳过；按约定转 Linux 测试机重建服务端，更新器／更新源 13 项及发布脚本 41 项通过、4 项条件用例跳过，包含 Linux 更新启动与回滚集成验证。

## 2026-11-27 — 0.7.5 发布前完整验收与兼容修复

- 所有工作区、便携版、安装器与锁文件统一为 0.7.5。补充[发布验收](acceptance/release-0.7.5.md)及 schema 132 的便携迁移说明，保留旧数据和独立备份。
- 实际打包发现 OCR 资源使 Web 目录超过旧自更新包限制：公共资源采用 gzip 旁车，服务端保持原 URL、MIME 与缓存校验，支持 gzip 与解压回退，保持 v1 签名及 64 MiB 限制。实际候选包 65672899 字节，独立测试密钥验签、解包和在线／断网 OCR 通过。
- 实际便携 EXE 验收修复原生页面切换前离线授权未落盘；测试账号停服冷启动、密码解锁、离线写入、强退恢复及本机 OCR 脱敏附件通过。兼容 Linux OCR 的币种后缀及日期时间粘连，排除把年份当金额；修复 320px 附件网格及 Linux 窄屏后台表单溢出。
- 本地全仓 CI 1872 项通过、1 项 Linux 专用测试跳过；普通浏览器 145、账号 108 项通过。最终界面 Web 997 项与响应式回归通过；Rust、SQLCipher、release EXE 与最终便携 ZIP 清单及离线迁移验证通过。
- Linux 测试机 192.168.2.167 在独立目录完成质量门禁 1873 项全部通过；普通浏览器及账号全流程覆盖完毕，首次失败与最终构建复验结果见验收记录。最终后台 7 项、实际 OCR 及签名包 3 项全部通过。Docker 非 root 启动、停服备份、校验、异目录恢复、新浏览器读取流水／发票／附件和最终镜像加载恢复副本均通过，没有操作生产账本。
- GitHub 手动 CI 五项全部通过；本地与测试机关口完成后，正式标签 `v0.7.5` 指向 `cfedc27`。[Release 工作流](https://github.com/602star/zichan/actions/runs/45918980791)全部通过，Windows 两种安装器实装卸载、Linux 包生命周期与各平台构件通过；2026-11-27 09:33（北京时间）[正式发布 0.7.5](https://github.com/602star/zichan/releases/tag/v0.7.5)。发布后核对 17 个资源、摘要及签名索引；正式签名更新包下载后，实际在线／断网 OCR 再次通过。没有部署或升级生产实例。

## 2026-11-26 — 平台特化规则、发票字段与 PDF 本机提取

- 上一阶段附件与草稿交互以 `8f9574b` 提交。继续保留通用解析器，将平台别名与识别条件拆至规则注册表，覆盖淘宝／天猫、京东、拼多多、抖音、快手、闲鱼、美团、饿了么、唯品会、苏宁、1688、小红书及微信／支付宝账单。补充无品牌文字的账单结构、独立负号支出、含运费注释、OCR 日期时间空格与合并优惠行；不同金额不按最大值选取，收入／转账／充值／提现不凭负号判断购物。38 个新增规则样例与反例为合成 OCR 数据，不将其描述成各平台全部真实版本的截图验收。
- 发票以明确票头及字段触发，提取价税合计、销售方、号码、代码和开票日期；号码与日期是独立流水字段，开票日期不替代交易日期，发票不推断已付款。多个票号／金额保持歧义，红字、作废及红冲保留状态保护。税号、购买方、银行、校验码等新增遮盖建议，完整 OCR 不进入备注。独立字段参与表单、详情、同步、审计与备份恢复；schema 132 在已知 127～131 上事务增量升级，保留原记录及订单字段。
- 附件 PDF 从原入口直接提取，使用本机 PDF.js 全页栅格化，再走同一 OCR、核对和真实遮盖流程；默认不只截第一页。最多 6 页、20 MiB、2400 万像素与 16000 像素高度，损坏、密码、超限、取消保持原附件。脱敏输出包含全部页的 PNG，原始 PDF 选项保留原字节；规则升级后兼容此前已核对 PNG 草稿，同时继续校验哈希、尺寸及隐藏元数据。
- 验证：全仓测试通过（core 190、db 233、logger 7、server 444、Web 994），最终追加规则后 Web 995 通过；14 个不同浏览器场景通过，覆盖真实中文 OCR、两页 PDF 全页电话遮盖及 PNG 元数据、原 PDF 字节保留、旧 v1 隐私草稿恢复保存、开票日期隔离、异常 PDF、桌面／手机预览、离线识别、真实 LAN HTTP 与同步隐私。构建、全仓类型检查、Lint 和差异检查通过。Windows 跳过一项 Linux 专用 PID 锁测试，按仓库要求连接两台指定测试机均 SSH 超时，未声称完成 Linux 测试。真机性能、所有平台版本与 OFD／XML 不在本轮验收范围；未推送、未部署，客户端与服务端需一并更新。

## 2026-11-26 — 手机附件核对、可编辑结果与独立草稿

- 按用户修正，新建日常记账默认不自动恢复，设置／记账增加本机账号偏好开关。旧草稿放入可折叠列表，不再要求先恢复或重新开始才能选附件；新记录使用独立会话键，切换草稿前先保存当前修改，提交只删除对应草稿。兼容原有草稿键与附件，其他业务恢复方式不变。
- 核对字段改为可编辑输入，勾选与编辑分开；缺失字段可补填，金额、日期、时间、号码应用前校验。手改结果和勾选状态在重新提取后保留，原表单的手填与版本冲突保护继续生效。未识别字段、完整 OCR 和敏感文字不会自动进入备注。
- 手机分为信息核对／图片隐私两页：金额优先，日期时间并排，订单号码、补充字段、相同币种、详细提示折叠；文件名与重新提取移至折叠工具区。号码可复制，按需查看原图局部及提取理由，不影响输出遮盖。编辑缺失字段保持焦点，切页保留遮盖确认和输入；320px 与 390px 查看渲染后调整标签及布局。
- 验证：Web 957 项测试通过，构建（含类型检查）、Lint、差异检查通过；17 项不同浏览器场景覆盖默认新建／旧附件保存／设置恢复、手改与重新提取、非法金额、号码复制与局部依据、真实 LAN HTTP、离线 OCR、桌面与手机字段、分类草稿，以及实际脱敏图片／缩略图与服务器同步检查。浏览器手机模拟不能代替 Edge 真机键盘与性能验收。本轮未提交或部署。

## 2026-11-26 — 手机识别资源下载失败与过期清单

- 根据手机 Edge／局域网 HTTP 截图排查实际访问地址：当前清单的 6 个资源均返回 200，长度及 SHA-256 一致。但服务器将未版本化 `ocr/manifest.json`、`resources.json` 作为 immutable 缓存一年；重建删除旧 Worker 文件后，浏览器仍可能使用旧清单，导致资源请求 404，被旧文案错误归为“请联网后重试”。本轮未获取该手机的网络日志，不把已发现的缓存缺陷宣称为手机请求的唯一原因。
- 客户端每次准备采用 `cache: no-cache` 重新校验清单，兼容已有服务器曾发出的旧 immutable 缓存；服务端两份公开清单改为 no-cache，模型大文件缓存保持原策略。404／410 明确列出公共资源名并提示刷新／检查部署，其他 HTTP 失败显示状态码，不包含图片或 OCR 内容。前端与服务端重新构建，没有重启正在使用的服务或清理网站数据。
- 验证：资源及离线缓存定向 14 项通过，服务器静态资源契约 1 项通过；浏览器实际复现默认 fetch 继续读取旧清单，而 no-cache 可取到新清单，并回归真实 LAN HTTP、离线中文 OCR 与手机处理流程。构建、Lint 和差异检查通过。实际手机刷新后的结果仍需用户确认，不能用桌面手机视口代替实机结论。

## 2026-11-26 — 附件统一入口、保留方式与流水订单字段

- 按用户提供的[附件交互设计](planning/attachment-interaction-design.md)实施，移除描述下独立截图入口。图片通过既有附件／拍照入口添加，支持区域拖入和粘贴；每张图片旁直接提取当前正文，不重复选图。电脑在原附件下展开单个处理面板，手机全屏子页保留表单和滚动位置，预览在字段之前，底部固定应用；手机框选进入全屏编辑。
- 保留方式统一为脱敏、原图、不保留三项下拉选择，切换只改变待应用方案。默认全选已检测隐私，支持取消、恢复、原图／输出预览、手工框选、坐标移动和尺寸调整及删除；调整自动区域时转为手工区域。区域变更使整图确认失效；零遮盖明确提示未打码。保留脱敏图真实重编码像素并清除源元数据，缩略图／下载／同步使用同一输出，原位替换而非追加；生成失败不回退原图。未主动提取的普通附件按原规则保存，包括非图片文件。
- 核对金额、日期／时间、商家、商品描述、可匹配币种及业务号码；缺失和歧义不自动填入。保护手填、主动清空、其他图片已回填和识别期间的新修改，应用前同时检查值与字段修改版本；冲突取消对应回填并重新核对。验证与规范化全部成功后，表单与附件草稿一起更新；附件移除不撤销业务字段，主表单保存前阻止遗漏未提交的处理。
- 用户明确确认新增普通流水订单号和物流单号，使用文本保留前导零，参与既有同步、审计、备份及导出恢复；不拼入备注或描述。schema 131 事务式增加两列，兼容 127—130 的已知升级路径；Node SQLite、sql.js 旧快照验证未重置原记录。取消独立本机号码 UI，不自动迁出或删除旧私密库数据。原图保留提示其正常同步／备份行为，本机 OCR 本身仍不上传图片。
- 验证：核心 190、数据库 232、日志 7、同步服务 444 项通过（Windows 跳过 1 项 Linux 专用进程锁测试）；Web 最终全套 131 文件／953 项通过。全工作区类型检查、Lint、Web 构建、发布一致性和差异空白检查通过。全套运行曾发现一个坐标编辑区缺少响应式样式钩子，已修正并重跑 Web；不重复运行未受影响且已通过的服务端长测。
- 浏览器 13 项相关回归通过，覆盖电脑浅／深色、手机与 320px、普通图片／PDF 预览、HTTP 无缓存识别、长图离线提取、取消、三种保留方式及实际原图下载字节；另补并发编辑冲突／保存并继续 1 项，以及独立服务器大附件续传 1 项通过。实际服务端解密验证：业务号码存在普通流水中，电话号码／姓名不出现在导出字段，正文和缩略图遮盖采样均为不透明黑色，PNG 隐藏文本哨兵已去除。最终规范化原子更新调整后，再跑相关提取／保留／服务端解密回归。
- 已查看电脑内联与手机深色截图，验收日志和截图在忽略目录。按本机测试约定尝试两台 Linux 测试机，192.168.2.167 与 192.168.2.117 均连接超时，本轮未取得新的 Linux 验证结果。更新[现行指南](guides/attachment-capture.md)、数据库说明、各端入口说明及开发中发布条目；未提交、发布或部署。手机 Edge 实机及原生壳性能不在本轮浏览器验收中。

## 2026-11-24 — 取消 OCR 对 HTTPS 与持久缓存的前置限制

- 按用户要求取消上一条诊断方案中的强制拦截。缺少 CacheStorage、缓存访问被拒或缓存容量不足时，公开模型和运行资源改用本页临时内存，识别继续运行；每个文件仍检查大小及 SHA-256，HTTP 使用项目已有的本地摘要实现。界面说明刷新／关闭后可能重新准备、不保证离线重开；清理识别缓存同时清理本页公开资源，不改动账本或本机号码。
- 已校验的模型／码图二进制交给 Worker，ORT 直接使用校验后的 WASM，避免无持久缓存时重复下载。保留同源公开路径 GET 限制、取消和闲置释放。普通附件核对队列改用核心随机 ID，兼容 HTTP 下缺少 `crypto.randomUUID` 的浏览器；原图／完整文字不持久保存，订单／物流私密记录仍仅在独立本机加密库中。
- 真实 HTTP 验证发现 OpenCV 4.10 的 Emscripten 绑定依赖字符串生成函数，严格 CSP 下会中断类型注册。新增锁定源文件 SHA-256 的构建适配，将四处绑定包装改成普通闭包，开发和生产统一使用忽略目录中的生成模块，未放宽 `unsafe-eval`。显式等待 OpenCV thenable 初始化，保留 WASM 原样及修改许可说明。升级出现不匹配包装或额外动态执行会中止准备，要求重新审查。
- 验证：Web 130 个文件／949 项全部通过；新增脚本 3 项在禁止字符串代码生成的 VM 中检查包装语义及真实 WASM 矩阵构造、颜色转换、缩放和释放。Web 类型检查、生产构建、源码 Lint 和发布一致性通过。5 项真实浏览器回归全部通过，覆盖局域网 HTTP、中文／长图／断网识别、取消、脱敏附件、私密号码与服务端解密检查；画布像素断言等待异步绘制后再判断。最终构建再验 HTTP 用例通过，强制重建 Vite 依赖优化缓存后的局域网 HTTP 开发识别亦通过。
- HTTP 用例实际从本机非回环局域网地址访问，确认非安全上下文且 CacheStorage／SubtleCrypto／randomUUID 均不存在；手机尺寸浏览器验证金额／日期识别、文字及二维码不透明黑色遮盖、普通附件入口、选定订单号本机保存，无识别外站请求或原图上传，模型二进制未重复下载。属于桌面 Chromium 的手机视口验收，未声称完成手机 Edge 实机性能验证。本轮未提交、发布或部署，日志与截图留在忽略目录；使用说明与开发中发布条目已更新。

## 2026-11-24 — 手机 HTTP 识别资源提示细分

- 根据手机 Edge／HTTP 的实际反馈定位到安全上下文限制：旧文案在缺少 CacheStorage 时只提示“无法保存离线识别资源”，容易被误解为容量不足；当前实现将缓存设为 OCR 前置条件，并且资源摘要使用 Web Crypto，因此局域网 HTTP 不具备所需接口时会被阻断。
- 在资源请求前检查安全上下文、缓存接口和摘要校验能力；缓存访问拒绝显示权限／隐私模式检查方式，容量不足继续保留 QuotaExceededError 的恢复提示。不绕过资源校验，不引入云端 OCR，也不擅自更改部署配置。更新[使用说明](guides/local-order-ocr.md)，解释受信任 HTTPS 和 localhost 的差异。
- 验证：资源及识别会话相关 3 个测试文件／16 项通过，新增 5 项覆盖 HTTP、缺少接口、权限拒绝和真实容量不足。代码提示仅在重新构建后生效，本轮未发布部署。

## 2026-11-24 — 截图脱敏附件与可选本机号码保留

- 日常收支的新增／替换图片、拍照与截图识别共用隐私核对通道，原图不直接进入普通附件、草稿或暂存。通用隐私规则定位电话、收件块与跨行地址、订单／物流／交易／账号信息；增加锁定版本的 zxing-wasm 3.1.7 reader，WASM 946,598 字节，随应用同源分发并校验 SHA-256，检测码图后仅传回坐标，不传回扫码载荷。支持缩放、触控框选、坐标补框、撤销手工区域和整图遮盖；修改图片或遮盖后核对失效。输出重新编码的不透明实色遮盖 PNG，统一文件名，正文与缩略图均来自脱敏像素，保存门禁检查摘要、版本及不允许的元数据。
- 订单号／物流号默认不保留，可分别选择并核对，仅写入独立 IndexedDB 的设备加密记录；普通账本、审计、同步、备份及设备恢复不注册或导出这些记录。私密草稿采用固定交易 ID、pending／linked 意图与版本比较，失败不改写备注，提交后异常只重试关联及附件整理，避免重复流水；解锁恢复、作废隐藏及硬清理、锁定界面清空、账号隔离均已接入。数据库存储代次阻止清理后的旧连接重新写回，设置可单独确认清理号码和草稿，电脑及手机详情均能查看和单条清理。
- 旧未核对图片从恢复的普通草稿移除并提示重新选择；日常收支入口不接受 PDF／SVG 原件。历史附件、物品资产等其他业务原有文件与普通订单字段不追溯改动，仍遵循既有同步行为。保留物品附件的图片、双页 PDF、损坏 PDF 和离线预览回归；原浏览器副本续传测试改用经过真实隐私核对的大 PNG，区分正文与缩略图的分块请求。更新[操作指南](guides/local-order-ocr.md)、保护边界、各端手册、开发资源说明、规划状态及开发中发布条目，不更改版本或 schema。
- 验证：本机全工作区 274 个文件，1,812 项通过、1 项仅限 Linux 的测试跳过；Web 130 个文件／941 项通过，其中新增 21 项隐私区域、私密库、意图保存、失败恢复及旧草稿测试。Linux 测试机复验 Web 941 项与进程锁 2 项，退出码 0。全工作区类型检查、Lint、生产构建及发布一致性通过。14 项相关浏览器回归及双服务器大附件断点续传通过；真实 OCR／码图检测在断网后仍能自动遮盖，未准备模型的新浏览器也能离线手工脱敏并保存。
- 隐私验收使用虚构姓名、电话、订单／物流号及 PNG 隐藏文本哨兵：普通自动草稿无源文件名和号码；本机刷新后可读取已选择号码；服务端从实际持有材料解密出的备份中无私密哨兵，下载并解密的正文／缩略图采样区域均为不透明黑色，原 PNG 的 `tEXt` 哨兵未保留。已检查桌面浅色及手机深色截图；133 个本地文档链接无缺失。真实平台冻结样本集、原生壳／手机内存和性能仍待后续验收，不宣称自动识别零漏检。本轮未提交、发布或部署，日志与截图留在忽略目录。

## 2026-11-24 — 本机 OCR 与通用解析基础

- 新建普通支出接入独立截图识别弹窗，支持 PNG／JPEG／WebP 头部与像素限制检查、粘贴／拖入、中文文字、长图重叠切块及去重。采用 PaddleOCR.js 0.4.2、PP-OCRv5 mobile、OpenCV.js 与 ONNX Runtime Web 1.31.1 CPU WASM，推理在 Worker 中运行，取消／关闭／锁定时终止，闲置 30 秒释放引擎。
- 解析按通用字段标签和几何关联运行，平台规则仅补充证据，统一处理金额／时间／订单及物流字段歧义、付款状态和币种提示。不以总价、最大数字或创建时间猜付款。当前仅允许人工核对后将金额、日期与时间应用到表单，保护已有手填字段，日期无时间时清空旧时间；原图、原始文字及私密字段不进入普通草稿、备注、附件、日志或同步。
- 新增模型来源／大小／SHA-256 锁、构建前准备脚本、独立按需资源清单与缓存。当前生产资源约 45 MiB，首页不预下载；逐文件校验、跨版本已验证文件复用、运行版本隔离与专用缓存清理均有测试。同步服务器补齐 `.mjs` MIME，随 Web 分发开源许可。更新[操作指南](guides/local-order-ocr.md)、离线／电脑／手机／Web 手册与规划状态；自动打码、脱敏附件、订单私密字段保存和 Android／原生壳内存验收仍待后续阶段。
- 验证：新增 124 项解析、复核白名单、图片限制、Worker 生命周期及缓存完整性／版本隔离测试；其中 100 组为合成 OCR 行数据，不等同真实订单截图准确率验收。本机全工作区 1,791 项通过、1 项仅限 Linux 的测试跳过，Web 为 128 个文件／920 项全部通过；全工作区类型检查、Lint、生产构建、发布一致性及 10 项普通浏览器回归通过。真实引擎用中文合成截图验证首次按需、离线重识别、3 块长图、手机结果布局、手填保护、关闭清理、无外站识别请求及无图片附件上传，并检查浅色／深色截图。
- 桌面浏览器一次合成样例实测：1080×900 首次整段约 2.88 秒（含本机测试服务器资源准备），其中初始化 0.59 秒、纯识别 1.05 秒；1080×3200 复用引擎的长图约 1.76 秒、纯识别 1.66 秒。仅为该机器／样例观察，未测运行内存峰值，不能作为手机性能或真实订单识别率承诺。本轮未提交、发布或部署。
- 追加验证普通离线冷启动、停服后记账、部署前缀与多页面更新 11 项浏览器回归全部通过；开发模式实际识别检查发现首次 Worker 依赖优化会刷新页面，已显式预构建 PaddleOCR／OpenCV／ORT，强制清空依赖优化缓存后复测 Vite 中文识别成功。130 个本地文档链接检查无缺失。
- Linux 测试机全工作区复验：272 个文件／1,792 项全部通过，包含 Windows 跳过的进程锁行为；Web 128 个文件／920 项通过。最后追加真实 OCR 回归确认手填时间不会被自动日期建议间接清空，最终生产构建与相关源码 Lint 通过。SSH 日志等待曾超时，重新连接核对完整测试日志确认所有工作区完成，无测试失败；验证日志保留在忽略目录。

## 2026-11-24 — 智能预选分类第一阶段

- 按确认的分阶段设计完成情境默认分类：午间 11:00–14:00 新建支出直接预选外卖；个人时段规则、近 60 天同类日同时段习惯优先，保留手选、模板、草稿与连续记账主动保留字段。补录按交易日期／时间判断，收入不套用支出默认，从支出切换退款时采用原支出分类。
- 提取共享策略供完整表单与兼容快速支出组件使用；新增数据库日期范围聚合，不依赖列表分页或 1000 条上限。习惯要求至少 5 笔、首位占比 60% 且领先至少 2 笔，正常保存自动参与统计。
- “设置 → 记账 → 智能预选分类”支持本机开关、固定默认及跨午夜时段规则，偏好不写入同步账本；补充[操作指南](guides/smart-category-defaults.md)、电脑／手机／Web 说明和开发中发布条目。原设计明确标记第一阶段已实施，OCR、通用解析、内容语义判断、打码及私密存储仍待实施；当前附件行为未更改。
- 验证：本机 Web 全套 796 项、退款等相关定向 58 项及超过 1000 条记录的数据库聚合测试通过。全工作区类型检查、Lint、生产构建、发布一致性和 8 项真实浏览器用例通过，包含午间默认、自动习惯、显式规则、手选／草稿保护、本机偏好持久化与原有电脑／手机附件布局；追加 320px 时段规则及收入／退款切换检查通过，并核对实际截图。按本机测试约定在 Linux 测试机复验，全工作区 267 个文件、1,668 项测试全部通过，退出码 0。本轮未提交、发布或部署。

## 2026-11-24 — 全本地订单识别与智能分类设计

- 根据用户确认收敛为全本地 OCR、通用字段解析与特化规则、情境默认分类及脱敏附件，不接云端 AI。新增[详细方案](planning/local-order-capture.md)及文档索引，明确页面流程、字段歧义、手选保护、私密保留、离线模型和分阶段验收。
- 按用户修正，将“中午打开记账直接默认外卖”作为首要分类体验，输入后判断作为补充；解析改为通用内核先运行、平台规则补充证据，淘宝／京东仅为优先验收样本。核对现有快速支出已有近 60 天时段预选、完整表单优先其他支出的实现差异，计划提取共享策略。
- 核对现有收支表单、快速支出推荐、附件存储、普通草稿、账号分区和备份实现；设计独立本机加密私密库，订单／物流／收件信息不进入普通账本、审计或备份。说明账本与私密库的跨存储失败恢复，以及自动脱敏需人工核对的边界。
- 验证：文档差异与空白检查通过，方案、目录、工作日志三个文件的本地链接检查无缺失。本轮仅更新设计文档，未实施功能或运行功能测试；模型体积引用 2026-11-24 官方文件长度核验，性能数值为原型目标，尚无本机／手机实测结论。

## 2026-11-24 — 正式发布 0.7.4

- [v0.7.4 Release](https://github.com/602star/zichan/releases/tag/v0.7.4) 已于北京时间 2026-11-24 09:20 正式发布，已核对为最新稳定版。17 项资产齐全且非空，包含 Windows 便携 ZIP／MSI／NSIS、Linux DEB／AppImage、Android ARM64 APK、服务器签名更新包、更新清单、校验文件和镜像摘要；发布内容聚焦电脑端记账弹窗优化。
- 标签固定为 `f89689a4a601f4517b5c3571494f5938b67eb133`，本机与远端标签剥离后的提交一致；[统一发布运行 45298604040](https://github.com/602star/zichan/actions/runs/45298604040) 的 15 项任务全部成功。根目录与六个 npm workspace、锁文件、Tauri／Cargo 及安装标记版本一致，schema 继续为 130。
- 完整质量检查 265 个文件、1,658 项测试通过，1 项既有跳过；账号浏览器 108 项、普通浏览器 128 项全部通过。Rust／SQLCipher 契约、容器与反代检查、Windows MSI／NSIS 安装卸载、Linux 安装升级卸载和启动、Android 与服务器签名及全套构件校验均通过。本地 Lint、类型检查、发布一致性及 36 项可运行发布测试通过。
- 已下载正式服务器更新包、APK、更新清单和镜像摘要，逐一核对 GitHub 资产摘要；使用仓库固定公钥验证服务器与 Android 更新清单签名、包摘要和 0.7.4 版本。镜像为 `ghcr.io/602star/zichan-sync@sha256:1616c78e47a123c0a00d888398d3dc6222a5c05f1208d636a9bb43b4c863f0c8`。发布完成，没有部署或重启用户的公网实例。

## 2026-11-24 — 电脑端记账字段模式与描述附件布局

- 核对电脑端实际界面：常用／完整、更多字段与管理页偏好已经共用，当前问题是描述仍占半行，右侧留空。将电脑端描述改为通栏，附件紧接其下且同为通栏；手机布局保持一致。
- 电脑标题右侧增加“字段显示”标签，保留“常用｜完整”并排选项，朱色实底表示当前模式。标题、模式与关闭按钮垂直居中，内部保持 44px；每次打开默认常用，完整显示全部适用字段，常用可展开／收起更多字段，切档不修改偏好且保留输入和附件。
- 电脑端正常自动保存状态与手机统一移至表单末尾，避免输入时推动类型、账户和金额；失败提示仍在顶部完整显示。补充电脑端指南与设计约定。
- 验证：Web 788 项单测、14 项浏览器用例、生产构建、受影响组件 ESLint 和 `git diff --check` 通过。新增 1280px 浅色与 1440px 深色电脑浏览器用例，核对模式互斥高亮、常用更多字段、管理偏好刷新持久化、标题居中与高度、描述附件通栏相邻、切档／草稿附件保留、日期时间原生键盘输入及保存；同时回归手机与草稿失败提示。

## 2026-11-24 — 正式发布 0.7.3

- [v0.7.3 Release](https://github.com/602star/zichan/releases/tag/v0.7.3) 已于北京时间 2026-11-24 00:52 正式发布，非草稿、非预发布，并已核对为最新正式版。17 项资产齐全且非空，包含 Windows 便携 ZIP／MSI／NSIS、Linux DEB／AppImage、Android ARM64 APK、服务器签名更新包及更新清单、校验文件和镜像 digest。
- 标签固定为 `fa4d3c35bdea5b73aa9856f3ddc31fa2cfd4f784`，本机与远端标签剥离后的提交一致；[最终统一发布运行 45213942661](https://github.com/602star/zichan/actions/runs/45213942661) 的 15 项任务全部成功。此前三个未公开候选及失败／取消运行保留记录，不作为本次正式发行结果，不再移动已公开的版本标签。
- 最终质量检查 265 个文件、1,658 项测试通过，1 项既有跳过；账号浏览器 108 项、普通浏览器 126 项全部通过。Rust／SQLCipher 契约、Linux 容器与反代配置、Windows MSI／NSIS 安装卸载、Linux 安装升级卸载和窗口启动、Android 与服务器签名、构件校验均通过。
- 已下载公开服务器更新包、APK、两份更新清单及镜像摘要，核对 GitHub 资产摘要、固定公钥签名、包／APK SHA-256 和 0.7.3 版本一致；服务器更新包中的 Worker 已包含仅根入口导航逻辑，不含旧 `/app/` 特殊处理。镜像为 `ghcr.io/602star/zichan-sync@sha256:0ceaa10521669a37dc9c1746668a3a5331a9a453c9bc970974871a01ac5d71f9`。
- 本次完成代码提交、推送和正式发行，没有部署或重启用户的公网实例。旧入口关闭、手机表单／菜单及指南入口修复随 0.7.3 提供；生产实例需安装新版后生效。

## 2026-11-24 — 完成 0.7.3 候选回归修正

- 候选 `bce7fda` 的运行 `45210578960` 质量检查通过 265 个文件、1,658 项测试（1 项既有跳过），普通浏览器 126 项全部通过，Rust 和容器检查通过。账号浏览器 107 项通过，仅后台时间范围用例失败：选择“全部”后，立即读取地址栏时仍处于异步路由更新前；本机连续三次复验中两次复现相同断言，确认原用例没有等待 URL 更新完成。
- 将该 URL 断言改为等待 `from`、`until` 均被清除，保留原行为要求；修正后同一用例连续五次通过，ESLint 通过。该候选未公开发行，保留归档后把测试修正纳入正式候选，再执行完整发布门禁。

## 2026-11-23 — 准备发布 0.7.3

- 用户授权先提交再发布 0.7.3。旧入口关闭、离线实测及文档已提交为 `55c7f64`；本版同时包含已提交的手机表单、字段显示和菜单图标调整。
- 同步根目录、六个 npm 工作区、npm 锁文件、Cargo／Tauri 及 Windows 安装模式到 0.7.3，整理本版发布说明；沿用现有数据库 schema，不改动既有正式版本标签。
- 本机版本／标签一致性检查及发布说明提取通过；发布门禁 36 项通过、8 项按平台跳过，Linux 路径继续验收。旧入口与离线功能的构建、单测及浏览器结果见下方条目。
- 发布由 `v0.7.3` 标签触发统一 Release 工作流，完整检查及各平台构建、签名、安装验收、产物校验通过后再公开发行。发布结果待流水线实际完成后另记。
- 首轮候选 `9030c91` 的发布运行 `45205182527` 普通浏览器回归发现“设置 → 记账”的新手指南入口在此前手机表单修改中被误删；本机复现后恢复原有入口、忙碌／错误反馈与进度重开逻辑，增加四种宽度的入口截图。该候选未公开发行，保留归档引用后再以补充提交更新尚未发布的 0.7.3 候选，既有正式版本标签不变。
- 首轮质量任务通过 265 个文件、1,658 项测试（1 项既有跳过），Rust 和 Linux 容器检查通过；普通浏览器为 118 项通过、7 项指南入口失败、1 项日历启动钩子超时后重试通过。停止该旧候选后，本机修复后的指南／日历共 12 项浏览器回归连续两轮通过，引导单测 4 项、生产构建及 ESLint 通过；目视核对 1280px／320px 恢复入口截图。按设计钩子刷新既有设计侧车中的字体预览与手机导航说明，保留 DESIGN.md。
- Windows 跳过的 8 项发布门禁已在 `192.168.2.167` 的隔离无网络容器中全部通过，包括 Compose 原样脚本、升级、备份、启动失败回退和防降级；源码归档禁用 Windows 自动换行后按 Linux 文本格式验证，不改动部署实例。
- 继续核对首轮取消后的账号日志，发现 105 项通过、2 项失败、1 项被中断：手机卡片仍点击已移除的旧字段／模块控件，双标签页在启动追平前开始统计空闲请求；跨尺寸巡检在手机启用模块后切到电脑，却没有准备电脑独立侧栏偏好。暂停补充候选 `e2cc7b8` 的运行 `45209487024`，将卡片回归改为检查当前字段管理入口和手机无侧栏配置；巡检先通过电脑设置启用模块；双标签页等待本轮后台追平后仍沿用原请求数断言。相关四项本机回归通过，双标签页再连续三次通过；修改范围 ESLint 和差异空白检查通过。两个未发布候选均保留归档，不改变已有正式发行。

## 2026-11-23 — 检查真实停服后的网页离线使用

- 用户反馈网页白屏／提示连不上，要求直接在本机打开应用后关闭服务验证。生产构建下，根目录与 `/ledger/`、快速授权与密码解锁四种组合均能在测试 HTTP／同步服务器实际关闭后继续保存、切换尚未打开的页面、关闭页面后重开，并在刷新后读回未同步记录；浏览器保持在线，没有仅用 API 拦截代替停服。
- 另行复现旧 `/app/` 入口依赖服务器 302、停服时无法打开的问题。用户随后明确要求关闭旧入口并删除相关代码：移除服务器跳转、Worker 特殊处理、旧 Worker 注销、地址还原及页面统计中的旧入口解析，统一使用根路径；应用壳仅为根入口和 `index.html` 提供离线导航，服务器仅为根入口及管理页面提供 HTML 回退。旧入口及子路径返回 404，已安装缓存也不会继续提供旧页面。访问统计中的 `/app` 保留为逻辑页面标识，不是可访问路由。
- 新增 `offline-server-stop.spec.mjs`，删除旧入口跳转／迁移回归，改为验证根目录与部署前缀下旧入口返回 404，并补充 HTTPS、相同浏览器／网站地址与离线功能范围说明。没有取得用户实际浏览器的地址及缓存状态，因此不能把旧入口问题认定为其白屏的唯一原因；本次修改在工作区，未发布或部署生产环境。
- 验证：生产构建（含 Web 类型检查）、修改范围 ESLint 和差异空白检查通过；服务端定向 29 项、Web 定向 28 项，以及离线缓存、真实停服、更新和旧入口关闭共 11 项浏览器回归通过。根目录与 `/ledger/` 下 `/app`、`/app/`、`/app/index.html` 和旧资源地址均返回 404；根入口仍可在停服后记账、重开和读回记录。截图保存在忽略目录 `tools/e2e/test-results/accounts/`。未做手机真机验证。

## 2026-11-23 — 手机更多菜单图标与侧栏入口

- 手机“更多”中的预算、账单与还款分别补齐 `ChartPie`、`ReceiptText`，沿用相邻任务入口的图标样式和对齐。缺失原因是这两项没有传入 `TaskList` 的图标参数。
- 移除手机抽屉的“添加到桌面侧栏”和对应写入回调、进度状态与失效样式；设置页侧栏显隐／排序面板仅在电脑布局呈现。手机预算、账单、报表、资料管理等入口继续独立可用，电脑已保存的模块显隐与顺序不变。
- 更新手机导航检查与账号套件辅助函数：手机验证直接入口，不再尝试启用电脑模块；电脑继续经设置调整侧栏。同步修正 Web 指南与设计约定中的旧手机侧栏说明。
- 验证：Web 788 项单测、生产构建通过；定向浏览器 4 项通过，覆盖 320px 深色、390px 浅色菜单图标／无侧栏控件、预算和账单跳转、电脑侧栏顺序保存与刷新、电脑隐藏模块在手机仍可访问。菜单与设置截图已目视检查。受影响代码 ESLint 无错误，Settings 既有 7 项未使用变量警告保留；两项账号套件脚本通过语法检查，未重跑整套账号表单巡检。

## 2026-11-23 — 手机日常记账表单优化

- 参考[钱迹记账界面](https://docs.qianjiapp.com/ji-zhang-jie-mian/tian-jia-shou-zhi.html)与 [Money Manager 官方录入指南](https://help.realbyteapps.com/hc/en-us/articles/360042701994-How-to-add-an-income-expense)，结合用户明确要求，将类型与收付款账户紧凑并排放在手机表单顶部，主体依次为突出金额、通栏分类、常显日期／时间和描述。窄屏只显示时分，未编辑时保留原始秒数；电脑与手机共用稳定的字段分组，切换屏幕宽度时保留分类面板。DOM 顺序与视觉顺序一致，新增回归断言保证类型和账户位于金额前，切换收支时默认账户正确跟随。
- 草稿恢复提示压缩为一行，恢复后可关闭提示；手机自动保存状态放在表单末尾以紧凑文字呈现，避免输入时推动顶部控件，保存失败仍在顶部完整显示。保留草稿关闭保护保持有效。字段显示采用“常用｜完整”并排选择：朱色实底与按下状态表示当前模式，点击哪个就进入哪个，每次打开默认常用。常用模式恢复“更多字段”折叠区，临时展开／收起不改变模式或偏好，也保留文字与附件；完整模式直接显示所有适用字段，不重复折叠区。已有数据继续自动显示。常用偏好迁到“资料管理 → 记账字段”，按账本审计保存，设置页保留跳转入口。移除弹窗内常用字段配置面板，将非默认显示字段收进常用模式的“更多字段”；附件固定紧接描述。标题两侧控件垂直居中、内部 44px；修正共用弹窗强制顶对齐规则，避免仅改变按钮高度而标题仍然偏上的问题。
- 合并地点选择和手填地点，支持搜索、直接输入新名称、清除、键盘选择及定位，保存后沿用已有地点记忆逻辑。旧 `locationName` 常用偏好迁移到 `locationId`，历史文本自动展开统一地点控件，已有地点优先显示规范名称，切换／清除地点时移除旧坐标。
- 扩充 Lucide 图标目录，为餐饮、交通、购物、居家、健康、学习、娱乐、家庭和收入等子分类提供具体默认图标；用户已设置的图片和图标继续优先。内置图标选择增加搜索。更新 Web 指南与设计约定，发行说明标为未发布。
- 验证：本机 `npm test` 中 core 190、db 229、logger 7、sync-server 444 项通过，另有 1 项既有跳过；Web 最终 122 个文件、788 项通过。Web 生产构建、受影响文件 ESLint、`git diff --check` 通过。本次分组运行累计 39 项定向浏览器用例通过，覆盖日期／时分触控、补记与草稿恢复、地点新建复用及键盘选择、定位成功／拒绝、两档往返与输入保留、附件始终显示、管理页常用偏好持久化、标题居中与高度、跨屏分类面板、自定义图标与图片、桌面回归。本轮模式辨识与“更多字段”恢复分两组通过 39 项浏览器用例，验证模式互斥高亮、常用展开／键盘收起、临时输入保留、附件、管理偏好和标题高度。首次附件图片缩放断言读到适应窗口前的自然宽度，补充等待适应窗口后再验证放大，电脑与手机两项复验通过；跨屏分类面板被重建的问题通过两端复用字段分组修复。Windows Chrome 的 390px 浅色及 320px 深色截图已核对；滚动手势沿用 CDP 合成触控验证，未作 iPhone／Android 真机键盘与安全区验收。

## 2026-11-23 — 正式发布 0.7.2

- [v0.7.2 Release](https://github.com/602star/zichan/releases/tag/v0.7.2) 已于北京时间 2026-11-23 18:45 正式发布，非草稿、非预发布，并已核对为最新正式版。17 项资产上传齐全且非空，包含 Windows 便携 ZIP／MSI／NSIS、Linux DEB／AppImage、Android ARM64 APK、服务器签名更新包与更新清单、校验文件和镜像 digest。
- 发行标签固定为 `29c4c05706372d649d9df6d6d62afe4752831c30`，包含登录修复、反代文档、0.7.2 元数据及密码证明校验顺序修复；后续发行记录单独提交，不移动已公开的版本标签。[统一发布运行 45151052093](https://github.com/602star/zichan/actions/runs/45151052093) 最终结论为 success。
- 最终质量检查 264 个文件、1,653 项通过、1 项既有跳过；普通浏览器 121 项通过。账号套件首次 103 项通过、双标签页空闲请求计数失败：轨迹中两次请求集中在固定等待结束后约 30 毫秒内，后续未持续循环；同一用例本机连续三次通过，按同一发行提交重跑完整账号套件后 104 项全部通过，保留首次失败记录。Rust／SQLCipher 契约、Linux 容器及文档原样 realip 配置、Windows MSI／NSIS 安装卸载、Linux 安装升级卸载及窗口启动、服务器与 Android 签名、全部产物校验均通过。
- 已下载核对公开服务器与 Android 更新清单，版本均为 0.7.2；公开镜像 digest 与本次最终构建一致：`ghcr.io/602star/zichan-sync@sha256:371c24635b722a88ca04a5eb23c28582db645c58fa185dbfa0eaf42f2dc5eb86`。本次完成代码提交、推送及正式发行，没有修改公网 OpenResty 配置或部署／重启用户的生产实例。
- 用户要求先整理反代文档、提交，再发布 0.7.2。登录修复、独立配置文档及测试已提交为 `f23aeaa`；文档直接保留用户的 `127.0.0.1:34567` 上游，可在 1Panel 反代编辑器中粘贴，并说明检查、两层信任、日志核对及回退。
- 同步根目录、六个 npm 工作区、锁文件、Cargo／Tauri 与 Windows 安装模式到 0.7.2，沿用现有数据库 schema 和 Cookie。整理本版说明并链接到固定版本的反代文档；不移动 0.7.0／0.7.1 标签。
- 发布前通过本机版本一致性及发布说明提取检查；完整功能回归和 Linux 文档原样配置验收见下方修复条目。统一 Release 工作流执行完整门禁、各平台构建、签名、安装验收及产物齐全性核对，全部通过后才公开发行。
- 本次授权为文档、代码提交与版本发行，不包含直接重载或更改用户的公网反向代理。
- 首次候选 `4adf649` 的运行 `45144557189` 已通过完整门禁，发布前复核发现新错误分类会在无有效密码证明时区分未知账号与已存在账号。已在正式 Release 创建前取消该运行；先补充回归复现，再将 OPAQUE 证明校验前置，仅在证明通过后检查凭据版本／邮箱绑定变化。新增已存在账号、未知账号、未知邮箱的公开失败一致性及合法证明后凭据变更回归；旧候选已保留归档记录，不能作为正式 0.7.2 发行依据。
- 补充修复后，登录来源、密码重置、邮箱登录、管理员两步验证与联合副本五个文件 29 项定向回归、服务端构建和 lint 通过。用有效格式但错误的密码证明确认未知账号／邮箱与已存在账号的公开响应完全一致；合法证明后凭据确已变化时仍给出正确分类。正式发布前更新尚未公开的 v0.7.2 候选并重新执行完整门禁，旧候选以 `archive/0.7.2-candidate-4adf649` 归档，既有正式版标签不变。

## 2026-11-23 — 修复代理 IP 切换导致登录失败（随 0.7.2 发布）

- 用户日志明确给出 `login_failed / ip_changed`。在隔离服务器使用正确密码、完全不带 Cookie 复现：OPAQUE `start` 来源为 `104.22.101.160`、`finish` 为 `.161` 时返回 401，同 IP 则成功；失败发生在密码证明校验之前。0.7.1 的 Cookie 分离不能解决这个独立问题。
- 按用户确认方案，取消 OPAQUE 一次性状态对来源 IP 的硬绑定，保留随机状态、60 秒有效期、事务内一次性消费、OPAQUE 密码证明、凭据版本、禁用检查、限流和管理员两步验证。来源变化在密码证明通过后记录为信息事件，不作为错误密码计数；不改变账本、账号或 Cookie 名称，也不迁移数据库。
- 区分错误证明 `401 INVALID_CREDENTIALS`、凭据改变 `401 LOGIN_CREDENTIALS_CHANGED`、状态失效 `409 LOGIN_STATE_INVALID` 和超时 `410 LOGIN_STATE_EXPIRED`。HTTP 错误保留机器可读代码，登录界面显示中文原因；后台同步也按状态和中文报错正确识别鉴权失败。登录日志记录明确原因代码，已持久化的旧事件不批量改写。
- 新增 `peerIp`、`ipSource`、`trustedProxy` 诊断字段，以及登录开始／完成地址，仍按已有可信 XFF 链解析来源，不直接信任任意 `CF-Connecting-IP`。提供只采信官方 Cloudflare IPv4／IPv6 网段的 OpenResty realip 模板及部署步骤；范围按官方清单核对。
- 根据用户实际 `127.0.0.1:34567` 上游整理[独立 1Panel 反代文档](deployment/cloudflare-1panel-proxy.md)，提供可直接粘贴的完整 location、协议与两层代理信任说明、检查、排障和回退。隔离测试改为直接读取文档代码块，核对其网段与模板一致，再验证真实转发行为；在 Linux 测试机复验四种情形及语法检查通过，并接入统一发布 CI 的 Linux 容器任务。
- 本机缺少 Linux Nginx／Docker，按约定在 `192.168.2.167` 的独立 Docker 容器验收：`nginx -t`、可信 IPv4、可信 IPv6、非可信来源伪造头、非法 IP 全部通过。测试使用无网络容器及容器内回环地址，未重载测试机已有站点；临时容器和配置已清理。复验脚本固定所验 Nginx 镜像 digest，保留环境变量覆盖能力。
- 更新密码重置和无法归属账号的失败用例，使其继续验证旧握手被拒绝及账户统计正确，同时匹配新的 409 分类。新增跨 IP 的记账／管理／令牌登录、篡改证明、并发重放、超时、管理员两步验证及其一次性消费、错误分类和 Cookie 续期浏览器回归。
- 最终验证：服务端 92 个文件、442 项通过、1 项既有跳过；Web 783 项和 db 229 项全部通过。浏览器跨 IP／提示／双 Cookie、同源会话、快照／缓存打开三项通过；Linux realip 四种情形与配置语法检查通过。构建、类型检查、lint、发行元数据一致性及差异空白检查通过。首轮全量仅两处旧 401 断言失败，修正为准确的状态失效分类后已完整重跑通过。
- 实现与测试阶段仅修改工作区并测试，没有修改公网反向代理或重启生产程序；后续发行结果见上方 0.7.2 条目。公网真实 IP 配置仍需核对当前站点配置及 `TRUSTED_PROXIES` 后应用。

## 2026-11-23 — 正式发布 0.7.1

- [v0.7.1 Release](https://github.com/602star/zichan/releases/tag/v0.7.1) 已于北京时间 2026-11-23 13:56 正式发布，非草稿、非预发布，并已核对为最新正式版。17 项资产上传齐全，包含 Windows 便携 ZIP／MSI／NSIS、Linux DEB／AppImage、Android ARM64 APK、服务器签名更新包与更新清单、校验文件和镜像 digest。
- 发行标签固定为 `66dca5bdabfedf1bb4337b3c71753793a1795a9a`；功能与版本准备提交为 `73a838e`，发布前补充测试修复为 `291f2ff`、`66dca5b`。不移动 v0.7.0 或 v0.7.1 标签；后续发布记录单独提交。
- [统一发布运行 45115812809](https://github.com/602star/zichan/actions/runs/45115812809) 最终结论为 success。质量检查 263 个文件、1,642 项通过、1 项既有跳过；账号浏览器 103 项全部通过，普通浏览器 120 项直接通过、1 项按既有重试策略通过。Rust／SQLCipher schema 130、容器、Windows 安装／卸载、Linux 安装／升级／卸载及窗口启动、产物校验和签名流程均通过。
- 已下载核对公开服务器与 Android 更新清单，版本均为 0.7.1；公开镜像 digest 与构建产物一致：`ghcr.io/602star/zichan-sync@sha256:c34f784934a5b74f63fac1191aacd27a4274c435da63c903616330e510e0c5b1`。本次完成提交、推送和正式版本发行，没有登录、部署或重启用户的公网实例；公网真实大账本耗时仍需在升级和预热后实测。
- 用户授权提交并发布 0.7.1。同步根目录、六个工作区、npm 锁文件、Cargo／Tauri 与安装模式版本，整理本版发布说明；沿用 schema 130，不改动已发布的 v0.7.0 标签。
- 本机版本一致性检查通过；发布门禁 36 项通过、8 项平台相关跳过，其 Linux 路径由云端门禁继续验收。功能测试及性能样本见下方快速打开条目。
- 首次云端检查 `45113788885` 的质量任务在 Windows 解压测试中失败：测试助手未固定经典 PowerShell 归档模块，解压后为空目录，随后压缩找不到源目录。将助手与正式产物校验器的绝对 PowerShell 路径、显式模块导入和错误中止设置对齐；本机 14 项打包测试通过，继续云端复验。
- 修复后的云端检查 `45114093482` 中，质量任务完整通过：263 个文件、1,642 项测试通过、1 项既有跳过，覆盖率满足门禁。完整浏览器回归发现旧用例仍把清 Cookie 当作必须禁止本机缓存打开，另有物品提醒样例日期已过期。改为验证显式退出后不能自动打开，并用相对日期保持保养／保修提醒数量稳定；密码离线回归显式模拟快速授权到期，保留密码回退及 401／403／身份变化的拒绝验证。本机普通浏览器相关 13 项及账号／离线相关 5 项全部通过。
- 修正测试后，由统一 Release 工作流重新执行全部完整门禁并通过，随后统一公开产物，没有跳过失败检查。两个前置运行用于定位问题，其中较早运行失败，后一个旧候选的重复任务已停止；正式发行结论以上方统一发布运行及公开资产核对为准。

## 2026-11-23 — 实现 Web 账本快速打开与独立性能统计

- 按用户确认的方案，把首次打开时在浏览器回放全部历史、导出／预检／再导入的流程改为安装服务器预先构建的加密 SQLite 快照。服务启动预热、提交后增量更新，构建期间收到新提交会补跑；损坏或未验证缓存先返回准备状态，验证／重建后才提供下载。保留完整同步依赖、冲突和真实游标，不修改原提交流；快照只允许原子安装到空库，不能覆盖已有本机账本和未同步记录。
- 登录／续期合并返回账号和托管保护信息。Web 成功打开后准备按服务器、账号和副本隔离的 7 天本机快速授权，后续优先恢复密钥和打开本机加密缓存；会话续期、同步追平、附件整理、计划交易和备份在界面可用后继续执行。网络或登录失效不阻止授权范围内的本机记账，失效时提供重新登录入口。显式退出清除快速授权；原生端沿用原有离线授权方式。
- 记账 Cookie 更名为 `zichan_session_v2`，避开旧版不同 Path 的同名 Cookie 冲突；升级后需要重新登录一次，保留本机数据。增加续期失败的结构化原因日志；尚未取得公网失败请求和对应日志，不能把生产 `Session refresh failed` 归因于某一项已证实的原因。
- 新增管理后台“运维中心 → 打开性能”和概览入口。总耗时覆盖页面导航到界面可记账，区分首开、本机缓存、失败等待和后台追平，展示样本、平均值及近似 P50／P95。上报检查 HTTP 结果、失败留队重试；匿名样本有界保存，不作为严格访问数或成功率。已检查桌面和 390px 手机页面。
- 并发验收中修复快照任务更新遗漏、同步刷新覆盖刚新增连接、快捷记账标志在刷新后重开表单，以及禁用 Service Worker 时注册结果为空导致的异常。补充真实服务器／原生 SQLite → SQL.js 快照安装、立即写入后与远端增量合并、篡改与作用域校验、损坏重建、部分本机数据拒绝覆盖、本机授权期限／退出、统计上报重试等回归。
- 验证：本轮各工作区测试 core 190、db 228、logger 7、sync-server 434 项通过（1 项既有跳过），Web 完整回归 783 项通过；同步配置相关定向 21 项通过。最后的损坏缓存检查调整后，Web 783 项、服务端定向 15 项再次通过。构建、类型检查、lint、发行配置一致性检查通过。浏览器四项回归通过：HTTPS 恢复、同源会话、首次／缓存打开及离线记账、多服务器配置与恢复。
- 本机约 1.3 MB 小账本的两次浏览器样本，首开约 1.62／2.52 秒、缓存打开约 0.31／0.33 秒；数字包含自动登录过程，后一轮同时运行其他回归，仅作为本机样例，不代表公网和大账本结果。大账本首次升级后的快照预热仍可能耗时，浏览器解压上限为 256 MiB。说明见[账本快速打开与性能统计](guides/ledger-startup.md)。本次仅修改和验证工作区，没有发布、部署或重启公网实例。

## 2026-11-17 — 提供 1Panel 原编排一次性升级配置

- 用户已将原编排镜像改为 0.7.0，但持久化 current 仍运行 0.6.0。基于用户提供的单服务、单 /state 挂载生成可直接粘贴的完整模板，保留端口、环境变量与数据挂载，固定已发布官方镜像 digest，避免 ZICHAN_IMAGE 覆盖仍指向旧镜像。
- 启动钩子验证已有服务器身份、旧版本及镜像版本，只暂存官方镜像内程序，提交不覆盖既有任务的 pending；复用已有启动器进行离线完整备份、校验、启动及失败回退，不手工删除 current 或修改账本。保留旧程序／非活动目标；标记一次尝试避免重启时反复备份，新版重建不降级。较长备份期间保留启动宽限。
- 增加隔离的 Linux 文件／进程测试，覆盖成功、备份校验失败、目标启动失败、身份和数据保留、重复执行、镜像不符、已有任务、非活动版本保留及新版不降级；另用 Docker Compose 实际展开验证内嵌脚本和美元符号转义。Windows 无目录符号链接权限，两台指定 Linux 测试机 SSH 仍不可达，使用单独 Ubuntu 手动工作流验收。首次 Linux 运行中六项流程检查通过，配置展开一致性因 Compose 保留 $$ 形式未通过；去除脚本对美元符号的依赖、用完整匹配结果比较验证版本后，[运行 44098250337](https://github.com/602star/zichan/actions/runs/44098250337) 七项全部通过、无跳过。成功与失败场景均保留旧身份和数据样例；没有操作用户生产实例，也不改动已发布 v0.7.0 标签。

## 2026-11-17 — 正式发布 0.7.0

- [v0.7.0 Release](https://github.com/602star/zichan/releases/tag/v0.7.0) 已于北京时间 2026-11-17 20:06 正式发布，非草稿、非预发布；发行标签固定为 `7a7891fd9352e42c930bb21a9094bf7cf470427a`。公开发行状态已核对，17 个资产均上传完成，包含 Windows 便携 ZIP／MSI／NSIS、Linux DEB／AppImage、Android ARM64 APK、签名服务器更新包／清单、校验文件及镜像 digest。后续仅测试和工作日志提交留在 main，不移动已发布标签。
- [统一发布运行 44073838452](https://github.com/602star/zichan/actions/runs/44073838452) 最终结论为 success。该次恢复执行中的质量覆盖率 260 个文件、1,637 项通过、1 项既有跳过；普通浏览器 121 项、账号浏览器 102 项全部通过。Windows Rust、SQLCipher schema 130 契约、Linux 容器、全部构建与保护环境中的签名／公钥指纹／标签一致性检查均通过。
- Windows MSI 与 NSIS 分别完成安装／卸载验收；Linux 完成 dpkg 安装、低版本夹具升级、卸载与 AppImage 真实窗口启动，用户数据哨兵保留。最终发布作业核对全部产物、SHA-256 和资产名称后才退出草稿状态；此前失败或取消的候选结果不等同于最终成功结果，原因与修复保留在下方条目。
- 本次交付为代码推送与版本发行，没有部署或重启用户的生产节点。旧服务器若因大型资源校验栈溢出而无法后台升级，按[生产更新说明](deployment/production-self-update.md#旧版读取大文件失败时)停服备份后人工切换新版实际运行程序，不能只替换基础镜像并保留旧 current 链接。

## 2026-11-17 — 补充 Base64 填充与换行边界回归

- 更新器增加空文件、零／一／两个填充字符的有效载荷检查；签名与更新器均检查 LF、CR、Unicode 行分隔符和段分隔符末尾的错误载荷。更新器 7 项和签名／备份定向 3 项全部通过。
- 补查时曾误判 JavaScript 非多行正则的 `$` 行为；Node 26.13.0 直接复现和上述边界测试证实已有平坦校验会拒绝这些换行，发行算法不需再改。撤回未提交的实验代码，保留 `7a7891f` 标签代码；已中止的运行 `44073838452` 按同一提交恢复，继续完整门禁。本次仅提交回归测试与日志。

## 2026-11-17 — 同步 Linux 包窗口验收名称

- Linux DEB／AppImage 的编译、资源完整性及校验和均已通过，安装生命周期脚本仍只查找旧的 `Lifecycle Ledger` 窗口，因此没有识别新配置中的“有本 · 收支与资产账本”。更新匹配以同时支持当前标题与历史包；失败时列出可见窗口名，继续保留真实 dpkg 安装／升级／卸载、数据哨兵、AppImage 启动及进程退出检查。Windows 发布配置中遗留的旧窗口标题同步为主配置中的“有本 · 收支与资产账本”。
- 大文件校验修复后的服务器完整测试 433 项通过、1 项既有跳过；其他本机验证见下方。Windows 无法进行真实 Linux GUI 包验收，最终候选由现有 Ubuntu runner 重新执行，不把此前 Linux 构建成功写成安装验收通过。

## 2026-11-17 — 修复大型资源的发布签名与自更新校验

- 候选 `202eecc` 的五组云端门禁全部通过（账号重跑 102 项通过）；Android APK、Windows 便携 ZIP 和服务器镜像已生成。服务器签名作业在检验大型 Base64 文件时出现 V8 正则栈溢出，密钥及公钥配置正常，因此正式 Release 未创建，后续候选不得复用这一失败签名结果。
- 将签名脚本及服务端读取器的重复分组校验改为等价的四字节长度约束与平坦字符／结尾填充校验，保留原先允许的编码、文件路径、重复文件、解码总量、版本、schema、摘要及签名保护。8 MiB 文件复现旧正则 RangeError；两端新回归均能处理大文件，并拒绝末尾非法字符、内嵌填充、错误长度与超量填充。
- 本机更新器 7 项、发布门禁 36 项通过，发布门禁另 1 项 Linux 集成按既有条件跳过；ESLint、服务端／Web 类型构建通过。重新生成真实约 31 MiB 候选（266 个文件，最大文件 10,318,500 字节），使用临时测试密钥完成签名、独立验签与运行时读取，全流程通过；生产私钥未离开保护环境。服务器全量测试继续执行，完整云端门禁随最终候选再次运行。
- 旧版运行中的更新器无法由新包预先修复；在生产自更新说明中补充遇到栈溢出时的人工升级、停服备份、保留身份／数据和 current 链接切换验收。版本和 schema 均保持 0.7.0／27。待本轮平台任务完成后，尚未发布的标签更新到包含该修复及手机测试等待修正的候选，不覆盖正式 Release。

## 2026-11-17 — 云端发布检查与手机刷新夹具

- `202eecc` 作为当次 v0.7.0 候选。云端普通浏览器、全量质量／覆盖率、Linux 容器及 Windows Rust 检查通过；Rust 1.99.1 的 24 项测试及显式 SQLCipher schema 130 契约各自通过，原先单独忽略的 schema 测试已按门禁显式执行。
- 账号云端套件 101 项通过，320px 用例在取消表单后立即刷新时被尚未完成的弹窗 history.back 中止。修正测试夹具为先等待所有弹窗关闭、当前历史记录移除弹窗标记，再以 DOMContentLoaded 刷新；两处刷新共用，不再捕获并忽略 ERR_ABORTED。320／360／390px 各重复三次，共 9 项通过，保留全部刷新后持久化断言。
- 此提交仅更新测试等待与工作日志，发行应用代码没有变化，不移动发行标签；按相同发行提交重跑唯一失败的账号任务，随后由统一流水线继续安装包构建与验收。发布进度见运行 `44065653836`，不将首次账号结果记为一次无失败通过。

## 2026-11-17 — 完成发布浏览器回归并修正日期返回竞争

- 本机完整普通浏览器 121 项中 119 项通过，旧筛选定位及资料切换保留状态的两处断言分别修正并定向通过。完整账号浏览器 102 项中 101 项通过，含邮箱功能、七种尺寸全部表单巡检、九种触屏尺寸和三种宽屏布局；唯一失败为后台关闭日期弹窗后快速切换全部时间，单独重跑通过后继续分析，不记为整轮无失败。
- 确认手机弹窗清理会异步 history.back，期间写入新的后台查询可被后到的返回撤销。后台导航在当前页面已关闭的弹窗仍清理历史时延迟到既有 settled 事件再执行，仅保留最新请求；不阻断新文档中遗留的历史标记。后台日期完整流程连续五次通过，最终后台导航／时间范围组合 11 项、Web 779 项、类型构建及 ESLint 通过。手机保存用例同步为实际 ValuePicker；资产资料切换宽度后继续断言当前页与展开状态，不再等待旧目录。
- 统一发布工作流在包含最终修复的标签上重新执行所有门禁及多平台构建；此前未生成任何正式 0.7.0 Release。所有临时证据继续保留在忽略目录。

## 2026-11-17 — 修复 0.7.0 发布门禁

- 首次标签工作流的质量／覆盖率与 Linux 容器检查通过；Windows Rust 测试进程在自动更新到 1.100.0 的环境中以访问冲突退出，未产生正式发行物。本机 1.99.1 同一代码的原生测试及生成 SQLCipher schema 130 契约通过，将 CI 和四个平台构建统一固定为已验证的 1.99.1，后续升级需重新验收；不把工具链差异记为已证明的唯一崩溃根因。
- 整理此前界面调整后过期的浏览器定位：当前导航名称、手机资料／设置目录、只读详情后的显式编辑、ValuePicker、折叠筛选、账号安全退出及午夜时间精度。保留字段校验、焦点、弹窗范围、同步收敛和真实数据断言；共享导航辅助使用实际可见入口，业务夹具通过既有公开导航事件进入指定页。
- 回归发现资料管理切换到手机布局时直接返回目录并卸载编辑表单，现保留当前分类与未保存内容。补齐触屏小按钮、日期、日切换、目录和后台日志导航的 44px 高度；手机七列月历继续使用原设计，日格按 24px 宽／44px 高检查，普通操作仍按 44×44px。每日卡片折叠改变文本分母后，强调文字使用块数上限检查。
- 本轮 Web 779 项、ESLint、构建及浏览器定向 11 项通过；七列手机／平板布局与宽屏检查通过，半宽分类弹层回归通过。最终完整浏览器和账号流程仍由本机续跑及重新触发的统一 Release 工作流验证，只有全部门禁成功后自动发布 0.7.0。首个失败运行已取消，仅更新尚未发布的标签，不覆盖已发布资产。临时日志、截图与追踪文件留在忽略目录 `.runtime/release-0.7.0/`。

## 2026-11-17 — 准备发布 0.7.0

- 按用户授权提交邮箱功能，并准备将 main 上既有的 20 项未推送提交一并推送。将根目录、全部六个 npm workspace、npm 锁文件、Tauri、Cargo 及安装模式 marker 统一为 0.7.0；未发布说明归入 0.7.0，覆盖此前界面、物品、账户、日历、后台及邮箱变化。服务器 schema 27 保持，本地账本 schema 为 130，保留已实现的已知旧结构增量升级。
- 发布前 `npm run release:check -- --tag v0.7.0`、全量 ESLint、启动脚本 13 项及发布门禁 35 项通过，发布门禁中 1 项 Linux launcher 集成测试在 Windows 按既有条件跳过。邮箱功能的类型、构建、单元及浏览器验证见下方记录；正式多平台构建、覆盖率、原生及 Linux 验收由 v0.7.0 标签触发统一 Release 工作流，全部成功后才自动创建正式 Release。不手工跳过发布门禁或覆盖既有发行物。

## 2026-11-17 — 自助邮箱绑定与邮箱密码登录

- 用户确认允许直接绑定并用于密码登录，未验证地址不能用于邮件找回。新增已认证的 `PUT /api/auth/email`，无需邮件渠道或验证码即可绑定；同一地址限制一个账号，规范化后保存，重复保存相同地址保留验证与提醒偏好。更换或移除会停用旧邮箱登录、清除待验证代码与邮件重置码、关闭提醒并跳过旧待发邮件；保留账号验证码发送限额。旧通知邮箱重复数据不任意选取账号，不破坏已有记录，仍可通过原用户名登录并更换地址。
- OPAQUE 登录入口接受邮箱别名，以原账号身份完成密码证明并返回规范账号名；登录完成时复查邮箱绑定仍属于原账号。沿用密码变更检查、禁用账号检查及后台两步验证。记账入口、后台与附加同步连接支持邮箱输入，保存的连接和本机缓存继续使用规范账号身份；不新增邮箱密码，也不改变账本身份。
- 邮箱页始终开放绑定，明确区分未验证与已验证；只在邮件服务可用时提供验证入口，手机将验证码放在更换表单前，保留提醒偏好和移除操作。后台详情与日志采用相应中文状态。统一账号邮箱仍由身份源节点管理，邮箱别名不跨节点自动传播。更新注册、账号安全、网页版账号、服务器管理、同步架构和发布说明。
- 验证：`npm run build:server`、最终 Web 构建、全工作区类型检查、修改范围 ESLint 和差异空白检查通过；最终邮箱／通知／MFA 定向 18 项、Web 全部 779 项通过。全量工作区检查中 core 190、db 228、logger 7、sync-server 430、web 779 项通过；sync-server 另有 1 项既有跳过、1 项管理测试在注册夹具时发生 HTTP 网络连接失败，单独重跑管理文件 10 项全部通过。改动前全量的告警渠道测试也出现过一次发送失败，单独重跑 8 项通过，不将全量结果记为一次无失败通过。
- 最终浏览器回归 5 项全部通过：无 SMTP 绑定、退出后邮箱登录回到同一 accountId／单份本机数据库、验证与提醒、更换与移除、邮箱登录后改密／撤销其他设备、后台邮箱登录及原后台改密。修正既有账号安全用例遗漏的分类入口和改密错误文案断言。检查 1280／768／390／320px、浅深色，无横向溢出；截图在忽略目录 `tools/e2e/test-results/email-*.png`。尝试 `192.168.2.167`、`192.168.2.117` 的 SSH 均连接超时，未完成 Linux 交叉验证；未部署或重启用户服务。

## 2026-11-17 — 新手指南分步操作与完成收尾

- 修正教程仅保存“收起”、没有独立完成状态的问题。增加按账号、账本持久化的完成标记；“暂时收起”保留流水入口并记住当前步骤，“完成引导”同时移除教程与流水入口，刷新后不再出现。设置可主动重看，重看后收起也不会恢复常驻入口；旧进度继续可读。
- 电脑与手机复用 4／5 步教程，一次说明一个任务。补齐账户余额起点与默认用途、首笔金额／分类／日期／保存、分类扩展包启用与返回、模板预填与实际保存等说明。首笔保存有完成反馈，电脑保留自动收起；最后说明常用功能与重看路径，账单、物品及备份按需展开，不要求为完成教程新增记录或启用可选功能。切换窗口宽度保留步骤。
- 补上手机资料管理缺失的“返回新手指南”，分类扩展包与模板页面可返回当前步骤；电脑同一入口改为只在教程展开时提供，完成或收起后不再常驻。更新电脑、手机指南、设计约定与发布说明。浏览器覆盖首笔保存、模板取消与保存、分类跳过、扩展包启用与返回、完成后刷新、设置重看及 1280／768／390／320px 浅深色界面；截图保存在忽略目录 `tools/e2e/test-results/navigation-guide-*`。
- 验证：全量 `npm test` 通过（1,627 项通过、1 项既有跳过），Web 定向引导 4 项与全量 779 项通过；全工作区类型检查、Web 构建及修改范围 ESLint 通过。导航与引导浏览器 8 项、账户入口与 320／360／390px 手机完整流程 4 项通过。手机启用扩展包返回与模板实际保存另定向复验通过；既有账户入口测试同步为先进入实际“流水”页查看指南，手机用例修正旧步骤数及已过期的账号／设置目录定位。

## 2026-11-17 — 流水每日卡片与月份完整加载

- 按已确认的原型将金额列前移到分类右侧，随后是摘要和账户，金额继续列内右对齐。移除列表大外框，每日使用单层轻卡片，日期头保留笔数与完整当日收支；只保留一处可见表头，同日记录不再逐行画横线，分类完整路径、原币、退款累计与净支出保持可读。窄窗口时间只显示时分，完整时间仍在详情中，修正勾选框和详情按钮的列内空间。
- 默认展开含今天在内近 7 个自然日，更早日期折叠；增加全部展开／折叠与逐日切换。收起日期暂不渲染明细，日期、笔数和小计仍保留；搜索及其他筛选自动展开命中日期，清除恢复默认。详情目标位于旧日期时自动展开对应日期，手机继续使用原有详情、长按、左右滑动、退款及选择动作。
- 用户明确要求移除继续加载，当前月份及其他查询范围改为自动读取完整结果，作废记录同样不截断。数据库仍以每批最多 1,000 条按游标读取，前端完成后一次替换查询结果；切换范围取消旧查询，后续批次失败不会把不完整月份当作完整结果。期间摘要、每日小计及退款归属继续沿用独立完整聚合。
- 验证：最终 Web 778 项测试、Web 类型检查与构建、修改范围 ESLint、差异空白检查通过。新增 14 项测试包含真实 sql.js 中单月 1,105 笔（另有上月记录）的全量读取与精确合计、关联附件及退款数据合并、共享对账去重、旧查询取消、后续批次报错，以及跨月／闰年／跨年的 7 天边界。其他工作区全量检查中 core 190、db 228、logger 7、sync-server 423 项通过，sync-server 另跳过 1 项；最终以独立重跑通过的 Web 结果为准。
- 最终 10 项浏览器回归全部通过：每日卡片与折叠、完整总数与无继续加载、搜索揭示旧记录、全部内置分类在 768–3200px 的完整路径和摘要空间、部分／全额退款与作废恢复、摘要与分类选择、手机查看／长按／左右滑动／退款及勾选。检查 1440／1024／820／768／390／320px 与深色，修正窄窗口的实际溢出后再次验收通过。截图在忽略目录 `.runtime/ledger-day-cards-final/`。本机完成，未部署、重启用户服务或做原生真机验收。

## 2026-11-17 — 后台顶部风格与侧栏整列背景

- 顶部沿用文楷与墨朱纸面，桌面账册品牌区与 224／208px 深墨侧栏对齐；连接状态去掉胶囊色块，状态与右侧账号操作分区。长用户名省略并保留完整名称提示；平板和手机将账号安全、打开记账应用保留在现有导航抽屉底部，避免顶部挤压。
- 原侧栏背景仅附着于限高导航，长页面下方会暴露主区纸色。新增贯穿内容整列的背景容器，导航继续吸顶并独立滚动，保留手机抽屉、键盘焦点及退出流程。
- 验证：Web 类型检查／构建、修改范围 ESLint 和差异空白检查通过。7 项不同浏览器流程通过，覆盖 64 字符真实账号、320／390／768／1024／1280／1920px 及用户截图宽度 3744px、浅深色、页面中部／底部、导航独立滚动、手机安全入口／Escape 返回焦点／退出登录，以及原有时间范围和只读运维／旧服务器提示。最终截图在忽略目录 `.runtime/admin-chrome-final/`；本机完成，未部署或重启用户服务。
- 独立界面复核检查全部 13 张最终截图、用户原图和源码，确认顶部层级与侧栏整列底色符合既有纸墨风格，范围内无待修复项，结论 `ship`。用户原图显示缩放与测试捕获有差异，3744px 复核用于布局一致性，不声称像素级缩放一致。

## 2026-11-17 — 后台直接复用常显时间范围控件

- 按用户给出的同步诊断控件统一布局，请求／访问／运行趋势与六类日志直接复用 `TimeRangeFilter`，快捷下拉、从／至日期及时分、应用、清除常显；移除另外绘制的快捷下拉和选择自定义才显示日期的结构。宽屏同排、手机顺序换行，“至”与结束日期／时分保持同组，日志其他字段仍可折叠，时间筛选不再藏在其中。
- 共用控件只增加可配置快捷选项入口；趋势适配层负责固定区间、90 天校验与 API 格式，日志适配其既有 range＋起止参数，同步诊断原有全部时间／开放起点保持。直接修改日期会显示自定义及待应用状态，保存和查询继续使用明确的应用按钮；趋势清除仍恢复近 24 小时，相同快捷值重选可重置草稿，控件保留焦点。
- 验证：Web 764 项测试、Web 类型检查／构建、修改范围 ESLint 与差异空白检查通过。5 项浏览器流程通过，覆盖默认即可编辑的完整控件、前后台日期与触屏返回、精确 UTC 起止、重载／切换／未应用状态、清除／重选、全部六类日志的筛选／详情／导出以及日志时间真实请求。检查 1280／1024／768／390／320px、浅深色，无横向越界，截图在忽略目录 `.runtime/admin-shared-time-row-final/`。按此次常显要求，手机日志记录位于完整筛选之后；原首行必须在 844px 内的旧断言改为时间字段可见且首行可滚动阅读，没有隐藏日期或缩小字号。本机完成，未做原生真机验收。
- 独立界面复核对照用户参考图、默认请求及日志单排、窄屏和待应用状态，确认直接复用现有控件且无待修复项，结论 `ship` 限于此次布局与复用范围。同步核对设计文档，保持既有视觉体系与 sidecar 漂移。

## 2026-11-17 — 后台侧栏归并、区间筛选与 90 天请求统计

- 用户指出运维侧栏过长、部分页面只有快捷跨度而没有起止区间。将请求分析／访问分析收在“访问与请求”，将应用、系统、指标目录、独立主机与采集心跳收在“运行监控”，保留原 URL、父级高亮、页面标题与面包屑；手机五个监控入口两列排列，不依赖横向滚动。数据库与维护任务保持独立职责。
- 缺少区间的原因是统计接口仅接收固定 range，而非缺一个前端输入。前后端同时增加明确起止时间，快捷选择“自定义区间”展开共用日期及时分，应用后写入 URL、刷新恢复、同工作区切换保留；初选自定义及已应用区间继续修改均有待应用提示。按用户追加要求，请求、访问与运行趋势统一最多 90 天，请求新增 30／90 天快捷值，切换页面不再缩为 7 天。拒绝缺边界、无时区、反向、零长及超长输入，清除恢复近 24 小时并保留其他筛选。
- 原请求上限对应分钟桶只保留 7 天，原始查询另有 50,000 行限制。新增小时表，每轮以最多 2,000 个源行原子合并计数／耗时／直方图后删除源分钟行，保留到发生后 90 天；查询完整聚合分钟与小时两表，总量、前 50 路由及趋势均不受原始明细行数截断。精度探测与报表查询处于同一事务快照，避免搬移并发导致边界漏算；长区间按天展示，小时覆盖边界、实际窗口和不能恢复已删历史均明确说明。错误／慢请求明细仍沿用 7 天保留。
- 运行趋势覆盖完整分钟／小时桶并显示实际范围，保留原快捷滚动窗口行为；访问按事件时刻筛选，自定义历史中的活跃数以区间结束为基准；打开耗时按 UTC 日覆盖边界并实际限制结束日期。数据库读数、主机文件与采集心跳标明当前快照，顶部实时读数不随历史区间回溯。没有伪造不存在的历史采样，也未远程部署或重启用户服务。
- 验证：`npm run build:server`、最终 Web 类型检查／构建、修改范围 ESLint 与差异空白检查通过；Web 764 项和服务端范围解析／可观测性／运行指标／系统资源／访问聚合共 40 项定向测试通过，其中聚合与接口等 10 项在最后修正后重跑通过。验证分钟搬移幂等、混合表全量 51,001 个维度不漏计、P95 直方图保留、并发搬移时窗口精度一致及日趋势首尾桶 QPS 使用实际覆盖时长。9 项浏览器用例全部通过，覆盖 14 天自定义完整保留、90 天快捷真实响应、超过 90 天阻止、修改未应用状态、UTC 起止／重载／页内切换／旧地址／高亮／快照声明，以及数据库按需扫描／只读权限／版本不匹配提示和原前后台时间回归。检查 1280／1024／768／390／320px、深色与手机菜单，最终截图在忽略目录 `.runtime/admin-workspace-90day-final/`。本机完成，无需 Linux 测试机，未做原生真机验证。
- 独立界面复核确认侧栏归并及手机五入口可见；90 天扩展复核指出已应用自定义继续编辑时缺少明确草稿状态、小时历史仍使用分钟措辞，均集中修正并补充行为验证。13 张复拍中的相关状态及已完成加载的监控页面复审判定两项已解决，结论 `ship` 限于本次范围。设计文档沿用既有体系，保留已有 sidecar 漂移。

## 2026-11-17 — 首页紧凑日历与原位放大

- 用户反馈整幅日历太大，要求适当缩小并能放大。默认改为紧凑 Sheet：宽容器月历与选中日内容并排，日格只显示日期、农历／节日及数量，宽屏日格高至少 44px；手机按顺序排列，日格保持 60px。提供文字明确的“放大日历／收起日历”，复用同一实例并保留日期、视图与筛选，不另开模态日历。
- 搜索／类型／完成状态按需展开，有效筛选在入口标明；当天安排及流水各预览 3 条，超出提供查看全部；周视图每天预览 3 项，议程预览 5 项，年视图收起后使用更小月份网格，完整列表及分页在展开后保留。概况压紧内边距与重复说明，保留四项金额、报告日期／币种和缺价警告；手机首页快捷统计范围默认只显示下拉，自定义仍展开共用起止日期。
- 验证：`npm run build:web`（含类型检查）、修改范围 ESLint、Web 762 项单元测试及 8 项浏览器回归通过。新增用例验证默认高度、双栏、3 条与 5 条预览／展开、选日及筛选保留、年视图收起和手机自定义日期；既有账单／还款、首页金额与近期流水、农历生日／离线随记／ICS、触屏与键盘时分回归通过。检查 1440／1280／1024／768／390／320px、浅深色与长事项，无横向越界；截图保存在忽略目录 `.runtime/home-calendar-compact-delivery/` 和补充选日／年视图截图 `.runtime/home-calendar-compact-review/`。本机完成，未做原生真机验收。
- 独立布局评估先确认控件占高、网格空白与详情距离问题；全新界面复核检查最终多尺寸及展开／选日／编辑截图，返回 `ship`，本范围没有待修复项。结论限于截图、源码与本机浏览器证据，不代表原生通知或其他日历领域逻辑的新验收。沿用既有设计体系并核对布局文档，未修复预先存在的 sidecar 漂移。

## 2026-11-17 — 首页日历、农历节假日与生活事项

- 按用户要求在现有首页账本概况下加入日历，保留原待办与近期活动；支持月、周、日、年和未来 90 天议程、独立翻页定位、搜索及来源筛选。汇集实际流水、定期账单期次、信用卡账单／还款日、物品到期提醒和定投期次；流水按报告归属日完整 SQL 汇总、Decimal 折算与分页读取，不依赖首页首批明细。日历完成操作不生成金额或改变余额。
- 新增日程、提醒事项、生日、纪念日与可关联流水的随记；支持全天／时分、跨日、时区、地点、重复间隔／次数／截止日期、完成／跳过／稍后提醒及只改本次。公历月末／闰日和农历闰月／小月均提供明确规则。重复单次修改原子保存，历史处理状态在整组改期后的备份恢复中保留。
- 首页、共用日期面板与手机触屏选日面板显示农历、节日节气及“休／班”，可独立关闭并设置周起始日；偏好随账本保存，同步到本机缓存。历法计算支持 1901—2099 年，内置固定来源的 2007—2027 年大陆放假调休数据及 MIT 授权，缺少年份明确提示，不猜测安排，运行时不请求第三方接口。
- 新增日历实体与处理状态的加密同步／备份，schema 130 对已知 127／128／129 保留升级，兼容没有日历段的旧备份。支持常见 ICS 导入／导出及相同 UID 更新，拒绝无法完整支持的复杂重复与例外。系统通知由用户启用，按事项时区及稍后提醒计算、同浏览器多标签去重；仅应用打开时检查，不保证完全关闭后的投递，未连接外部日历账号或原生后台闹钟。
- 验证：最终 `npm run build:server`、修改范围 ESLint 与 `git diff --check` 通过；core 190 项、DB 228 项、Web 762 项单元测试通过。日历／首页账单／手机日期共 7 项及统一前后台时间控件 3 项浏览器回归通过，覆盖农历生日、单次例外、离线随记、ICS 更新、偏好重开、周日起始、议程分页及可访问日期说明。目视检查 1280／768／390／320px、浅深色、窄屏编辑、选日明细、五种视图和展开日期面板；截图保存在忽略目录 `.runtime/home-calendar-delivery-e2e/`，时间回归在 `.runtime/home-calendar-range-regression/`。本机完成测试，未做 Android／Tauri 原生真机验收。
- 独立界面复核发现的周日起始边界、读屏日期说明、议程筛选分页与触屏日期注记均修正，复审为 `ship`，结论限于所列发现与最终截图。设计文档按既有纸墨朱色体系核对，不修复已有 sidecar 漂移；更新[首页日历指南](guides/home-calendar.md)、数据库说明与发布说明。`npm run release:check` 仍因既有发布标题“未发布”与期望“0.6.0”不符失败，本次未改变发布阶段。

## 2026-11-16 — 统一快捷时间范围与日期选择面板

- 按用户指定先实施时间控件：抽出共用 TimeRangeSelect，前台与后台同步诊断、运行监控、请求／访问分析及日志使用下拉快捷范围，各页保留原有选项和跨度限制；日志自定义区不重复出现快捷控件。前台 DateRangeBar 的“从／至”复用后台 CalendarDatePicker，日期面板样式从后台移到组件共用文件，电脑与手机均使用同一套年月日、今天、清除及关闭交互。
- 后台保留时分输入、改日期时保留时分、自定义先编辑后应用、本地时刻转 UTC、结束日最后一毫秒和快捷起点后持续读取的原有语义。前台仍按业务日筛选，不增加时分字段；保留快捷范围、清除时间和其他筛选互不干扰。农历、财务月历及随记留在后续方案，未改数据库与同步。
- 验证：`npm test -w @zichan/web`（116 文件、759 项通过）、`npm run build:web`（含类型检查）、修改范围 ESLint 和差异空白检查通过。新增 3 项浏览器测试覆盖共用面板、选日／取消／清除、后台精确时分与 UTC、反向区间、按页选项和日志去重；既有后台资源 5 项及清除其他筛选 1 项通过。检查 1280／390／320px、浅深色与触屏；触屏打开无文本输入焦点，手机返回关闭并还原焦点。截图位于忽略目录 `.runtime/date-range-e2e/`、`.runtime/date-range-touch-e2e/`。本机完成，无需切换 Linux 测试机；未做原生真机验收。
- 同步更新 [Web 统一日期浏览](guides/web.md#统一日期浏览)、[管理后台](guides/server-admin.md#日常使用路径)、发布说明及规划完成边界；保留既有设计系统与此前工作区改动。

## 2026-11-16 — 统一时间控件与日常日历调研

- 用户指定以前台“快捷下拉／从／至／清除”为统一结构，自定义选日参考后台年月日面板；确认日常记录为每天几句随记、可关联账单。整理[统一时间选择与日常日历方案](planning/unified-date-and-daily-calendar.md)，纳入农历、节日、放假调休、选日明细与随记。
- 核对现有 DateRangeBar、CalendarDatePicker、DateTimeInput、后台 TimeRangeFilter 和 TimelineExplorer；发现现有月历依赖首批明细，需改为完整每日聚合并统一报告归属日。参考钱迹、ezBookkeeping、Money Manager 官方资料及历法／节假日数据项目，区分公开事实与设计建议。
- 本轮为设计调研及隔离交互草案，没有修改业务 UI、数据库或上线功能。草案在本机 Chromium 检查选日、随记与关联、区间取消／反向校验／应用、切月及快捷范围；320／390／1056px 预览视口及浅深色检查通过，截图保存在忽略目录 `.runtime/daily-calendar-design/`。正式实现按方案分期验收。

## 2026-11-16 — 区分联网保持登录与离线免密

- 原“记住此设备七天”容易被理解为联网登录期限。改为“离线打开时免输密码（7 天）”，说明仅在断网或服务器不可用后重新打开本设备已有账本时使用，到期仍可用账号密码打开；联网且登录状态有效时无需开启，退出账号清除离线授权。保留在线 100 天闲置／最长 365 天及离线 7 天的现有逻辑。
- 统一 Web 与手机／桌面 App 的离线入口提示，为离线密码输入框增加可见标签；原生端说明已开启的指纹、人脸或设备密码应用锁仍独立验证。同步更新[账本保护](guides/ledger-protection.md)、[离线应用](guides/offline-app.md)与发布说明。
- 验证：Web 类型检查、生产构建、ESLint 与差异空白检查通过；现有断网、HTTP 503、完全离线冷启动及重连浏览器回归 3 项通过；额外使用合成账号验证可见密码标签及密码解锁，以及开启离线免密后无须密码打开本机账本。1280px／390px 实际页面截图检查无横向溢出，截图保存在忽略目录 `.runtime/offline-copy/`，临时检查脚本为 `.runtime/inspect-offline-copy.mjs`。手机和桌面原生 App 未做真机验收。

## 2026-11-16 — 日志字段补全与后台入口归并

- 用户指出日志字段缺失、重复项目，并要求先规划后实施。先记录[页面归属与字段矩阵](planning/admin-log-workspace.md)，侧栏只保留一个日志管理入口；六类通过统一字段目录和页面共用查询、筛选、分页、追踪、详情与导出，移除旧日志/资源页面及无用样式。概览只给摘要；请求、访问、运行监控、数据库各有唯一主页面，旧监控视图和 resources 自动跳转。维护任务管理保留任务中心，账本打开遥测归访问分析。
- 接通系统组件/堆栈、访问请求来源/UA/响应头提交耗时、独立登录事件/设备/认证方式/第二因子、操作时角色/IP/成功与失败/before-after、任务重试次数/实例/阶段/错误/运行事件，以及容器时间/名称/stdout-stderr/内容。请求上下文由服务端产生；独立认证事件不受普通系统日志条数裁剪影响；旧缺失字段显示未记录。复用原中文审计说明，避免重构丢失可读解释。
- 服务端统一时间窗与分类筛选、稳定时间/ID 游标、最多 200 条/页；JSON/CSV 使用分类表头与相同筛选，最多 5,000 条并提示截断，递归脱敏、防公式注入，写入导出审计。新增宿主机白名单日志快照桥接，后台只读固定有界文件、不访问 Docker Socket；保留未配置、损坏、过期与部分读取失败说明。
- 手机六类导航改为三列两行；来源/更新时间/范围前置，默认保留紧凑关键词和时间查询，其余字段与自定义日期展开，显示已启用条件数；正文 16px、标签/标识 14px，长路径/时间/任务名/请求 ID 完整换行。继续共用前端文楷、纸墨朱色、主题与浅深色。
- 验证：`npm run build:server`、工作区类型检查、ESLint、差异空白检查通过；`npm test` 共 254 文件、1,587 项通过、1 项跳过。后续说明抽取与最终界面收口分别通过 43 项服务端定向检查及 8 项界面结构检查。真实浏览器的六类日志、筛选导出、来源/记录首屏、详情焦点、全部既有管理页面、只读角色、MFA、登录失败/限流、数据库按需扫描与维护任务共 21 项通过。宿主机脚本 3 项测试通过；在 192.168.2.167 用隔离 Docker 测试容器验证 stdout/stderr 采集与时间戳，随后清理，仅产生合成记录。
- 用户拒绝旧结果后重新发起独立全量界面复核；其三项修复（手机分类发现、首屏优先级、手机阅读）集中修正，复拍六类桌面/手机、详情/深色和相邻请求/访问页面，逐项评分均 resolved，最终 `ship` 限于该修复清单。证据位于忽略目录 `apps/web/.impeccable/review/log-workspace/`。设计系统文档核对确认属于既有体系扩展，无需改写；既存 sidecar 元数据漂移保留。手册已同步；没有部署生产采集器，SQL 慢查询/锁统计与 PostgreSQL 适配仍按实际能力披露。

## 2026-11-16 — 后台可观测性工作区与前端视觉统一

- 根据可观测性设计基线 v1.1，在现有 SQLite 后台增加请求分析、访问分析、数据库、采集任务、主机与容器及六类日志入口，保留原有账号、会话、邀请、备份、同步、维护、安全与权限。视觉改为复用前端主题偏好、全量文楷、账册标记、深墨侧栏和纸面朱色；连续指标带与手机墨线列表共用现有 token。
- 请求按 UTC 分钟聚合规范化路由、状态类和固定延迟直方图，区分 4xx/5xx，合并直方图后计算 P50/P95/P99；异常和慢请求保留有界明细及 Request ID。页面浏览增加事件幂等、SPA 切换、30 分钟会话与近时活跃、地区联动，遵守 DNT/GPC，不把 IP 当 UV。
- 新增持久化采集心跳和通知 outbox；通知最长 8 秒、有限并行、持久化重试与两分钟投递租约，触发/恢复分别留痕。提供独立 Linux 宿主机探活脚本与 systemd 单元，检查应用、数据卷与容器白名单，未自动安装生产定时任务。SQL 慢查询、PostgreSQL 和内嵌 Docker 日志等边界写入[可观测性手册](guides/observability.md)，不显示虚假指标。
- 验证：构建、工作区类型检查、ESLint、差异空白检查通过；新增指标/接口/隐私测试及既有告警回归通过。Playwright 验证真实统计、六类日志、筛选、请求抽屉、键盘焦点环绕与返回、390px/平板/桌面布局和浅深色，原有后台工作流、权限、两步验证和日志导出回归通过。宿主机探活在 Windows 及 192.168.2.167 的 Linux Node 26.13.0 验证故障、连续恢复、状态文件和 systemd 单元；没有使用真实 Bark 设备密钥发送通知。
- 独立界面复核先返回 `fix`，修复抽屉/导航焦点、刷新失败的来源状态、剪贴板不可用反馈和手机记录边框后，评分修正及告警面板补查返回 `ship`；此结论不代替生产容量、通知送达及恢复演练。截图位于忽略目录 `apps/web/.impeccable/review/admin-observability/`，设计记录同步到 `apps/web/DESIGN.md` 并保留用户已有改动。
- 最终 `npm test`：252 个文件全部通过，1,580 项通过、1 项跳过；`npm run build:server`、`npm run typecheck`、`npm run lint` 与差异空白检查通过。新增后台全流程截图测试通过，既有后台工作流、权限、安全、卡片、导出与多视口回归通过；最后通知并发与租约调整另行运行告警生命周期及可观测性定向测试通过。

## 2026-11-16 — 有本品牌与账册标记

- 用户确认名称“有本”，替换左上角原“资”字方印与“资产生命周期”；使用原创双页账册 SVG、“有本”名称和“收支 · 资产 · 物品”副标题，沿用文楷、深墨侧栏与纸面视觉。账册按侧栏背景使用亮朱语义色，展开／收起和平板窄栏共用同一轮廓。
- 同步网页、添加到主屏幕名称和桌面窗口标题，以及后台、锁定、通知、报表和备份分享中的品牌文案。浏览器图标使用相同账册轮廓，按系统浅深色切换朱色，交给 Vite 生成带哈希资源并进入现有离线预缓存。包名、应用标识、数据库及便携包兼容标记维持原格式。
- 验证：`npm run build:web`（含类型检查）、25 项主题／响应式／原生配置相关测试与修改范围 ESLint 通过。隔离服务器上的 Playwright 验证 1280／1920／1024／390／320px 浅深色、侧栏收起／展开、品牌文字不溢出、图标 SVG 请求及离线缓存清单，未捕获页面异常；截图保存在忽略目录 `apps/web/.impeccable/review/youben/`。本机完成浏览器验证，未执行原生打包与真机验证。
- 独立界面复核补齐折叠／平板状态的品牌命名语义：容器增加 `role="img"` 并保留完整中文名称与悬停提示，内部 SVG 继续作为装饰隐藏。构建与全套品牌浏览器核对重新通过，复核结论为 `ship`，唯一发现已解决。

## 2026-11-16 — 图片原图与 PDF 附件预览

- 原附件只显示缩略图、提供下载，无法直接核对原图和 PDF。新增共用预览弹窗，接入流水／物品表单缩略图、物品详情照片与凭证、资料管理附件列表；关闭预览保持下层表单与键盘焦点。
- 原文读取统一使用原始 Blob 或正文引用，不以缩略图替代。已保存附件沿用按需取回与加密本地存储；账号只读预览使用授权下载接口，不读取管理员本机附件存储。弹窗关闭时回收对象 URL。
- 图片支持缩放、适应窗口与保存原文件；PDF 使用按需加载的 PDF.js，支持翻页、缩放和保存。worker、中文 CMap、标准字体与 wasm 解码资源随离线壳打包，不依赖外部 CDN 或浏览器 PDF 插件。资源禁止内联，兼容现有 CSP；worker 通过 Vite 编译为 JS，避免服务器将 mjs 返回为二进制 MIME。
- PDF 渲染取消过期任务，避免快速翻页／缩放竞争；渲染完成前隐藏上一页，避免页码与内容错配。适应窗口同时按宽高计算。损坏、加密或取回失败给出提示、重试／保存路径。
- 验证：`npm test -w @zichan/web`（114 文件、754 项通过）；`npm run build:web`（含类型检查）；修改范围 ESLint 与 `git diff --check`；附件 Playwright 在 1280／390px 验证原图尺寸、下载字节、中文 PDF、翻页缩放、整页适配、错误、焦点与表单保留、刷新后读取、断网重开；只读账号预览回归通过。截图保存在忽略目录 `apps/web/.impeccable/review/attachments/`。本机完成验证，无需切换 Linux 测试机。
- 界面独立审查要求修正 PDF 整页适配，修正复审结论为 `ship`（该项已解决，四张复拍未发现由修正引入的回归）。设计文档核对确认沿用现有系统，不改设计规范；既有 `DESIGN.md` 新于 `.impeccable/design.json` 的差异保留，未顺带修复。

## 2026-11-16 — 侧栏设置、新手指南与导航用词

- 提交前复核：导航、桌面工作区、引导进度与响应式约定共 33 项单元测试及修改范围 Lint 通过；13 项不同浏览器流程经整组和修正后的定向验证通过。将资料管理同名文本断言限定到页面标题，并同步旧“日常收支”和物品分类页签定位到当前实际导航。提交检查记录位于忽略目录 `.runtime/navigation-commit-*`，临时脚本与原型截图未纳入提交。
- 设置中的“侧边栏与模块”与实际导航共用名称、图标和分组，统一工作台、流水、资料管理、操作历史等措辞，去掉仅供手机使用的资产聚合页配置。手机保留总览／收支／记一笔／资产／更多，设置说明对应关系；同步审查更多任务、资料目录、账户流水入口、异常恢复及初次建账说明。
- 修复桌面目的地生成时忽略已保存顺序的问题。设置按日常、资产与分析、账本工具展示，只调整组内模块顺序；流水固定提供流水、账户、账单与还款、计划四个入口。沿用原偏好格式与显隐数据，排序刷新后仍生效，隐藏电脑侧栏不影响手机任务目录和既有账本数据。配置行使用墨线与间距，上下移动按钮至少 44px。
- 设置增加“查看新手指南”，既有账本也可重新打开；更新弹窗记账与连续保存、普通默认收支账户、余额起点、分类模板、账单与还款、物品配件及服务费用说明，并提供实际跳转。电脑首笔保存后自动收起，重开可见完整内容和完成状态；入口并入流水工具栏，保留首屏列表密度。手机末尾追加常用功能步骤，旧步骤位置不变。
- 指南进度改为按账号、账本在本机分别保存，兼容旧版同账本进度；重开不清空完成步骤或手机位置。跨记账弹窗与主页面通过延迟派发事件同步，避免在 React 状态更新期间同步触发另一组件更新。增加旧进度兼容、账本隔离、恢复进度及真实排序行为测试；同步更新电脑／手机指南、设计约定和发布说明。
- 验证：Web 749 项测试通过；根类型检查、Lint 及 Web 构建通过。17 项浏览器流程经整组与修正后的定向复核全部通过，覆盖侧栏显隐排序与刷新、指南重开及跳转、电脑连续记账和列表密度、账户草稿与对账、手机任务组及物品与备份入口。旧脚本同步当前的折叠筛选、账单余额必填、放弃对账确认和具名编辑弹窗定位。设置浅深色在 1280／390／320px 无横向越界，已目视核对电脑浅色、窄屏深色及指南截图；日志与截图位于忽略目录 node_modules/.cache/accounts/navigation-copy-*。Android／Tauri 原生真机未在本轮执行。

## 2026-11-16 — 物品事件、配件处置与服务费用

- 排查发现三处真实错位：购入配件仅藏于配件页签；启用事件不改变使用状态且无闲置事件；归档底层强制改为 retired，清单又未根据归档标记隐藏。统一状态与事件词汇到 core/fixed-lifecycle.ts，主列表、表单、配件历史及操作历史共用含义：使用中／闲置是使用状态，售出／报废／赠出／清退合称已处置，归档只是档案可见性。
- 事件入口改为共用纸面任务面板，按配件耗材、使用维护、价值处置分组，直接进入已有购入配件／登记原配件／安装拆下／耗材事务。增加 store 闲置事件和独立 maintenance 保养事件，启用与闲置更新状态，编辑资料保留已有状态，处置后的物品需先更正处置记录。状态事件不产生金额；删除与恢复事件重新计算状态，并保留旧闲置档案首次启用前的基线。
- 配件页提供直接报废入口，已处置配件不再显示安装按钮。报废电池只结束该配件，主机继续使用，原购买与维护费用留在整机净投入；处置日期之后存在安装历史时拒绝保存，避免历史归属颠倒。整机历史补齐当前归属配件的购入／安装／拆下及处置，点击正确进入源配件；全局时间线去掉关联副本，按各自购买日期精度展示，无重复费用与伪造精确日期。
- 修复归档保留状态并从日常清单隐藏，提供查看已归档与版本校验后的恢复。成本选择器仍保留归档记录供归属计算；旧版归档误标已清退且没有真实处置事件的档案恢复时，要求用户确认原使用状态，选择使用中／闲置时写入零费用确认事件，真实处置历史不能通过恢复档案覆盖。
- 订阅与服务入口覆盖设备软件、监控云存储、保险延保；沿用 operating_cost/fee 与既有付款事务，可填写服务商和完整服务期间，隐藏无意义电量字段。已付金额在付款日一次进入实际净投入，续费另记实际付款，可关联原账单；不自动生成未来支出、摊销、循环扣款或到期提醒。服务元信息仍保存在现有 JSON，表结构不变，保留旧计量、暂停恢复及备份语义。
- 验证：全仓库 npm test 通过（原有 1 项跳过），最新 Web 744 项、DB 224 项通过；根 typecheck、lint、共享包及 Web 构建通过。实际浏览器 10 项业务回归通过，覆盖配件购入与源记录编辑、独立报废、闲置／启用、归档恢复、99 元服务仅一笔付款及期间编辑保留，以及原有物品、抄表分页、移动物品与游戏编辑；三纸张明暗 × 1280／1024／390／320 布局、事件面板明暗 × 1280／390／320 目视核对通过。日志与截图位于忽略目录 node_modules/.cache/accounts/fixed-events-*。Android／Tauri 原生真机不在本轮浏览器验收范围。
- 更新物品指南、设计约定及发布说明，另列退货退款、借出归还、遗失找回、以旧换新、送修取回和服务退订的后续语义边界；这些尚未新增专用流程。

## 2026-11-16 — 物品默认卡片与展示偏好

- 参考 Sortly 的个人 Grid／List／Table 默认视图（https://help.sortly.com/customize-sortly）和 Itemtopia 的照片、房间位置与物品档案组织（https://www.itemtopia.com/home-inventory-app/），保留现有墨朱、三纸张、全量文楷与单层 Sheet；以个人账本的净投入、实际单位使用成本与待处理提醒作为主要信息。
- 首次默认卡片，将“卡片／清单”直接放在结果旁。展示方式写入按账号、账本隔离的本机长期存储；搜索条件仍只存于当前标签页。清除筛选保留展示方式及排序，应用常用视图时也更新本机展示偏好；旧会话中默认清单不覆盖新的首次默认卡片。
- 拆出 FixedInventoryCard：照片或分类图标、完整换行名称、分类状态、位置年份、连续双栏成本、最早到期提醒及其他待处理数量、选择与直接记录使用。单件不拉伸满整行；无照片、只记年份、未记录用量均有明确状态。卡片底部操作按钮至少 44px，配件展开明确限于清单。
- 实测发现附件元信息在本地图片正文完成写入前已触发页面更新，预览第一次失败后不会恢复；AttachmentPreview 在后续写入后重试未完成的读取，成功预览保留同一对象 URL，避免每次写入重复解密和闪烁，并在替换或卸载时释放 URL。
- 新增展示偏好行为测试；真实页面覆盖带照片及无照片、长名称、刷新与新标签页、搜索隔离、清除条件保留模式、原图 URL 复用、直接记录用量与单位成本回算、批量操作及费用历史。视图无关的业务计数统一使用物品标记；表单测试明确选择底栏保存，并等待窗口缩放后的控件切换，避免附件保存按钮与响应式下拉的歧义。
- 验证：Web 740 项、core 179 项测试、根 lint、共享包构建和 Web 类型检查／构建通过；7 项物品业务浏览器回归通过，最终 44px 调整后的卡片流程与三纸张明暗布局 2 项复核通过。覆盖 1280／1024／390／320px、无横向越界与无嵌套卡片，已目视核对桌面／手机截图。截图及日志位于忽略目录 node_modules/.cache/accounts/fixed-cards-*；指南、设计约定与发布说明同步更新。Android／Tauri 原生真机不在本次浏览器验收范围。

## 2026-11-16 — 全站弹层与长表单边界

- 排查全部 21 处 `DialogShell`／`WorkspaceDialog` 调用及后台独立日期弹层、锁屏层。定位共用标题／底栏的 -26px 负边距与桌面工作区 20px 内边距冲突：1280px 时外框 1020px、标题 1030px，左右各外凸 5px；滚动时标题停在 -26px 并以更高层级覆盖页面顶栏，底部操作区伸到 800px 视口之外的 826px。
- 为共用容器增加 `header`／`footer` 分区，由外框裁切圆角、中间内容独立滚动；移除标题与底栏的负边距、负吸顶偏移。覆盖通用实体表单、快记、账户、对账、转换与详情、价格、成本起点、历史归属、退款历史、批量编辑、确认框、更多菜单、分类／交易对象／日期时间选择。短读取提示保留整体滚动但应用同一视口上限；锁屏层补充长错误文本与纵向滚动约束，不改变解锁逻辑。
- 桌面工作区用 ResizeObserver 读取实际页面顶栏高度并约束表单可用高度，避免标题浮到应用顶栏之上；浮动弹窗统一受视口宽高约束。手机保留全屏业务表单和底部选择面板，窄屏、横屏、较矮视口与嵌套弹层都不再靠固定内边距补偿。关闭控件使用共用 Lucide 图标与至少 44px 的命中区域，长标题完整换行。
- 账户操作区移出内容区后，以原生 `form` 关联保留提交与校验；继续支持快捷保存、未保存保护、草稿、焦点回到原字段及手机返回。后台日期选择移入共用弹层，标题与今天／清除操作保持在框内；保留年月日导航与至少 44px 日期格，修复原相对定位弹层在边缘／矮屏的边界风险。
- 新增 `dialog-boundaries.spec.mjs`：桌面／手机 1280、1024、390、320px 与 844×390 横屏、320px 高度，实际长表单中间滚动、标题底栏相对外框边界、超长中英文标题与说明、嵌套分类焦点、触屏日期／时间面板。旧测试同步改为当前资料目录、流水详情后显式编辑、明确记录页签及日期面板关闭按钮；两项与弹层无关的旧筛选／草稿导航脚本未纳入本次定向浏览器集合。
- 验证：Web 737 项测试、Web 类型检查、根 lint、Web 构建通过；主站页面回归 16 项、最终弹层与账户／转换／退款／交易对象等定向业务 22 项、后台布局与真实操作 3 项通过。已目视核对桌面和手机长表单、后台日期面板；旧有三纸张明暗与多尺寸页面回归继续通过。截图及日志保存在忽略目录。原生 Android／Tauri 真机及操作系统权限／文件选择对话框不在本轮浏览器验收范围。

## 2026-11-16 — 长期抄表记录固定分页

- 修复使用费用“查看更多”每次追加 20 条、物品历史每次再追加 30 条导致页面长期拉长的问题。使用页只保留当前计量状态、全量汇总与最近 3 条费用；原次数／里程／小时使用记录只预览最近五条。完整记录进入既有“记录与凭证”页，不增加弹窗或常驻右侧区。
- 历史按全部／使用费用与抄表／待补费用／使用量／生命周期／耗材、记录月份及费用项目组合筛选，每页最多 10 条，翻页替换当前记录。筛选变化返回第一页；删除后总页数减少时钳制页码，避免末页空白。仅记年份的购买记录不产生虚假的月份归属。使用页有直达全部费用与旧待补价格的入口，全部费用和用量仍按全量记录汇总。
- 键盘与手机翻页定位到记录标题，并预留顶部固定栏空间；320px 分页保留原字号，用紧凑页码和按钮间距避免换行。
- 验证：Web 737 项测试、Web 类型检查、根 lint、Web 构建通过。新增 1003 条记录的分页／汇总、月份与项目组合、旧待补价、末页收缩及年份精度测试；浏览器 16 项回归通过，包含真实连续抄表 24 次（26 条费用记录）、桌面与 390／320px 手机、历史三页切换、组合筛选及旧读数补价。金额和数据库结构无改动。

## 2026-11-16 — 物品使用费用、电量计费与计量空档

- 在物品“使用与成本”增加独立使用费用区，提供直接金额、单次用量、累计计量及明确估算入口；原使用次数／里程／小时、耗材与成本目标继续独立。按单位汇总已记录用量，单记度数标为费用待补，默认显示最近五条并可展开。手机按记录方式与用量、日期与期间、费用与资金组织表单，方式选择留在第一组；沿用纸面、文楷和现有选择／日期／金额／资金控件。
- 累计计量以初次读数为起点，支持同日多次、暂停末次读数或明确未计量、设新起点恢复及换表归零。暂停空档保留起止边界，不跨段计费，不用零耗电掩盖缺测。价格按每段冻结；降读数要求显式重设。充电订单实际总金额替代“度数 × 单价 + 服务费”，避免重复相加；全程使用 core Decimal。
- 实际费用进入净投入、日均／单位成本、配件归属汇总与物品期间趋势；估算不进入这些实际成本，也不能产生资金流水。重叠的同名、同单位计量／估算期间阻止重复估算；无期间的手工账单不能自动判断重复，页面及指南明确同段账单与抄表二选一。
- 沿用生命周期事件和版本化 JSON，不另建流水体系；支持仅登记、现有账单分配及同时创建付款。额度不足整体回滚，关联原流水不再扣款；删除只作废自行创建的付款，原账单保留。历史读数可补价；改读数／删除／撤销保护后续依赖。补查并覆盖持久审计撤销路径，序号保留已删除记录的占位；多窗口提交校验预览时的前一条读数，拒绝静默改变费用。
- schema 升至 129，仅对已知 127／128 结构先验证再事务追加可空列，保留旧位置、购买金额与设置；覆盖 Node SQLite 与真实 sql.js 持久快照升级、重复启动和费用备份恢复。同步沿用原事件实体；自检校验计量状态和费用快照。
- 验证：全仓 `npm test` 通过（core 179、db 217、logger 7、sync-server 409 + 1 skipped、web 734）；撤销保护补充后定向重跑 core 179、db 218、web 734 全过。根 `npm run typecheck`、`npm run lint`、共享库及 Web 构建通过。浏览器覆盖累计读数、暂停后刷新恢复、费用待补、充电实际金额、创建后编辑同一笔付款、估算独立与桌面／手机布局；三纸张 × 明暗 × 1280／1024／390／320 的原页面矩阵继续回归。测试固定未来时钟导致刷新令牌限流，新增真实会话流程已改用与本地测试服务器一致的时钟。
- 最终浏览器回归 `fixed-workspace`、`desktop-workspace`、`mobile-pages` 共 15 项通过（含手机从第一组切换费用记录方式并实际保存），1280／390 的费用表单和 1280／390／320 的费用区截图已目视核对，无横向溢出或卡片嵌套；截图保存在忽略目录。
- 边界：设备自带统计、外接电能表、充电订单目前手动填写，未连接硬件或充电商接口，不自动从瞬时功率推算长期费用。Android／Tauri 真机、键盘与升级验收尚未执行；手机验证为共用 Web 实现。

## 2026-11-16 — 物品资产正式页面与整理维护流程

- 按确认的物品方案及同行对照完善正式页面，保留墨朱、三纸张、全量文楷与共用卡片／分类／日期／附件控件。电脑以比较清单为主，另有照片卡片；手机保留搜索与状态，年份、分类、位置、提醒按需展开，日历与时间线使用紧凑视图选择。详情拆为概况、使用与成本、配件耗材、记录与凭证，完整主区展示，不增加常驻右栏。未设置的使用指标直接提供添加入口。
- 新增按账本保存的层级位置和常用筛选。年份、位置（含下级）、分类、状态、待处理可组合；支持购入时间、名称及分币种的净投入排序。位置可改名、归档子树并迁移物品；物品移动保存当时的路径。已归属配件不重复列为整件；整机归档后的配件仍可找到，安装中随整机展示位置，拆下时保留原整机当前的位置。相同分类新增时可沿用位置。
- 旧物支持仅记年份，携带明确的日期精度；存储边界不作为已知购买日，未知持有天数与日均不显示零或假值。日历与逐日时间线排除低精度购入事件，详情及导出注明年份；准确启用日期可作为日均起点。资金关联要求准确购买日期，已有购买资金关联不能改成低精度日期。
- “从支出登记”读取原支出及剩余可分配金额，预填名称、日期、币种与金额，再确认物品分类及位置，不重复扣款。批量移动、分类、归档在事务内逐项校验版本，失败整体回滚；CSV／PDF 按筛选或勾选范围导出，保留原币与日期精度，并转义 CSV 用户文本公式。
- 新增保修、退货、价保和定期保养日期及提前提醒，接入总览待办并跳转对应物品；耗材沿用用量阈值。保修等截止后退出窗口，逾期保养保留；已处置／归档物品停止日期提醒。完成保养需确认，生成零费用历史，按实际完成日推进下次周期，有实际费用时另记维修。使用指标、成本目标、配件安装转装、耗材更换与历史编辑均沿用原业务服务。
- schema 128 增加可空元数据及版本化目录配置。为保留本轮已有账本，显式支持唯一的 127 → 128 事务升级，先严格验证旧结构，再追加列和更新 marker；没有自动重置，也未扩展为任意开发版本迁移框架。更新数据库兼容边界与物品指南，Node SQLite 与持久 sql.js 快照均验证旧记录保留和重复启动幂等，备份恢复验证目录和移动历史。其他历史结构的拒绝策略保持现行边界。
- 修正桌面缩为手机后进入物品子页时，返回可能误回流水的历史锚点；手机原有草稿保护、记账、物品用量、游戏、账户、预算、备份、登录恢复与返回流程均复查。最终验证：core 173、db 212、Web 731 项测试通过；工作区类型检查、Lint、共享包和 Web 构建通过。本轮工作区全量运行中的 logger 7 项、同步服务 409 项亦通过（另有 1 项原有跳过）。13 项真实浏览器回归通过，含现有支出不重复、年份与层级位置筛选、视图持久化、批量移动历史、CSV 与 PDF、保养完成、桌面连续录入及完整手机任务组。
- 三纸张浅深色分别在 1280／1024／390／320px 核对清单与四分区详情，无横向溢出或卡片套卡；已查看最终桌面和手机、浅深色代表图。日志及截图位于忽略目录 `node_modules/.cache/accounts/fixed-*`。Android 原生权限、系统分享及 Tauri 真机升级仍需发布验收；借用归还、二维码标签、订单识别与物品 CSV 导入仍为后续功能。

## 2026-11-16 — 按完整分类路径实测调整流水列宽

- 用户指出普通分类没有必要截断。遍历全部 375 个内置分类（含可选、隐藏分类）及实际父子路径，最长中文分类为“外币兑换手续费”（7 字），完整路径“金融税费 / 外币兑换手续费”共 14 个字符。当前文楷 16px 实测宽 192.80px，18／20px 分别为 216.91／241.01px；此前桌面 145px、平板 100px 的列宽确实不足。
- 分类列统一预留 12.5 倍正文字号的文字宽度，另加左右 16px 留白（16px 时共 216px），随正文缩放；删除不同断点互相覆盖的分类宽度与分类的内联／CSS 省略规则。普通内置分类在桌面完整单行，更长的自定义分类与手机窄列自然换行，名称直接可读。768–1023px 将时间和账户移至摘要下方，保留分类列及至少 110px 的摘要文字空间；金额与退款继续集中在金额列。
- 更新设计规范、桌面指南、发布说明及原有回归要求。新增浏览器验收逐项将全目录完整路径放入实际流水表格，覆盖 768／820／1024／1280／1920／2560／3200px 与 16／18／20px 正文，全部路径无换行或裁剪。另验三纸张浅深色在 1280／1024／390／320px 下超长自定义分类完整显示、退款金额、弹窗连续录入、手机长按与滑动。9 项浏览器回归、727 项 Web 单元测试、Web 类型检查及构建、Lint 通过；查看桌面、平板与手机代表截图。日志和截图在忽略目录 `node_modules/.cache/accounts/category-*`。

## 2026-11-16 — 流水弹窗、单行分类及退款金额归位

- 用户要求流水记账改成弹窗、修正长分类换行、优化退款，并明确只取消系统预建的两个账户的对账。流水新增、编辑及退款统一使用居中纸面弹窗，账户／转换主区表单保留。共用弹层补齐 Ctrl／Cmd+Enter 保存快捷键与嵌套面板隔离；连续保存后保留常用字段、清空本笔金额及描述并回到金额，草稿和退出保护沿用原流程。
- 分类与账户名单行省略，完整分类保留在悬停与详情；普通桌面流水行收紧至 40px，正文仍为 16px，退款行按真实信息自然增高。原支出的累计退款和净支出从摘要移至金额列，与原消费金额对齐；全额退款保留原消费而不划线成作废。累计冲减按原消费币种展示，实际到账及跨币种差异继续在退款记录中查看，期间统计不改变归属规则。
- 新增按引用读取的退款编辑上下文：原消费不在当前页或筛选只含退款时，单独读取原单、退款、拆分分配及附件。资料未就绪前不渲染会把原单选项归空的表单；刷新资料时保留已经打开的编辑。编辑不重复扣掉当前退款的额度；超额先在可见的金额／冲减字段提示并定位，后端仍校验总额。退款发生日期、时区和秒级时间使用账本时区。
- 系统预建身份按稳定 ID 或旧版预建标记识别，不按名称或当前默认用途判断。只移除这两个账户的新建对账入口与空历史页签；自建“其他”、默认银行卡和默认钱包保留对账。已有系统账户对账仍可恢复、查看及撤销。兼容旧版任意 ID 时保留已有身份标记，普通收支、转账及余额计算保持一致；不新增 schema，不重置数据。
- 更新桌面及账户指南、设计规范和发布说明。验证：core 169、db 206、Web 727 项单元测试通过，工作区类型检查、Lint、共享包与 Web 构建通过。18 项浏览器组合回归通过，覆盖弹窗连续录入及快捷键、编辑退出保护、仅退款筛选下编辑原关联、部分／全额退款、编辑时的剩余额度、超额阻止、退款作废恢复、手机长按与滑动、仅预建账户隐藏对账、自建默认“其他”仍可对账及原有对账完整流程。最后隐藏空页签后另复查 4 项账户与流水流程。三纸张浅深色在 1280／1024／390／320px 输出 24 张流水截图，断言分类单行及无横向溢出，查看最终列表和居中弹窗代表图。证据与日志在忽略的 `node_modules/.cache/accounts/ledger-*`；Android 原生键盘与返回仍按真机清单另验。

## 2026-11-16 — 账户任务互斥与对账流程说明

- 用户发现核对账单和编辑账户可同时展开，且难以理解对账逻辑。根因是多个独立打开状态配合仍保留可操作背景的对账 composer，共用同一主区。改为单一账户任务状态，新增／编辑、对账、历史归属整理、余额起点任务互斥；快速连续触发只保留一个任务。对账改为桌面独立主区，手机沿用纸面弹层，加入未保存输入与勾选的退出保护及保存中重复提交拦截。
- 对账按填写实际余额、勾选账单流水、核对差额组织。分别说明上期／起始余额基准、手动勾选净额、自动计入的资产转换、本次核对余额和实际差额；搜索后的批量勾选只增加当前列表中的记录。未勾选仍计入账面余额，保留至后续核对；普通完成不重复记收支。明示无起始余额按零开始、信用卡欠款负数、已核对／起点之前及截止日之后流水的排除原因。
- 实际余额初值留空，零需显式输入；后端拒绝空值、非有限数、无效日期与超币种精度。余额调整改为展开后明确确认，并在金额、日期、币种、勾选范围或账本变化后失效；预览与计算条件绑定，重算期间不能使用旧差额提交。保存携带已确认差额，后端重算不符则拒绝，不生成用户未看到金额的调整。已完成记录只读展示，撤销仍遵守同账户、同币种从最新一期开始，并作废该期调整。
- 更新账户指南、桌面指南、设计规范与发布说明。验证：数据库 205 项、Web 727 项单元测试通过，工作区类型检查、Lint、共享包与 Web 构建通过。18 项浏览器组合回归通过，覆盖两个入口两种点击顺序、未保存账户不被替换、桌面跳转及手机浏览器返回继续核对、余额留空不可完成、只确认已入银行账单部分而账本余额不变、上期基准滚动、调整确认失效／重新确认、创建调整及撤销、换汇自动计入，以及原有桌面、手机和开户历史流程。三纸张浅深色按 1280／390／320px 生成 18 张对账截图，核对无横向溢出和同类卡片嵌套，并查看桌面及深色 320px 代表图；另对最后说明和候选列表缓存修整复查三项完整对账流程。Android 原生系统行为仍另按真机清单验收。证据与日志位于忽略的 `node_modules/.cache/accounts/reconcile-*` 及 `reconciliation-*`。

## 2026-11-15 — 默认账户按普通“其他”账户统一

- 用户进一步明确默认账户就是系统预建的普通账户，分类选“其他”，不需要特殊归集容器；本条修正上一条账户工作区对默认账户的定位。去掉独立归集区域，两个预建账户与自建账户共用清单、编辑、流水、转账、转换、对账及默认用途设置；名字不限制收支方向，同一账户可同时作为默认支出与收入。所有新建“其他”账户明确使用普通资金用途。
- 移除基于默认用途标记的方向、余额、转账、对账及删除特例。核心分录、SQLite 聚合、资产估值与成本回放统一纳入普通“其他”账户；此前已存在的无用途“外部／入金”平衡账户仅按兼容规则继续排除，避免老账本外部对手分录被重复计入。默认账户历史收支现在参与余额及资产汇总，不产生补记交易或假期初余额。
- 初始化原位转换旧默认账户：保留 ID、名称、原流水和版本引用，将旧系统钱包类型改为“其他”、用途改为普通资金；已被用户改为信用卡等类型的专有资料保留。重复初始化不再更新账户或增建默认账户，未引用默认账户也遵守普通停用／删除规则。旧备份导入／恢复同样完成转换，不再按特殊用途把不同 ID 强行合并；无需改变 schema 或重置数据库。
- 更新当前账户、桌面、设计规范和发布说明，覆盖旧归集说明。验证：core 169、db 203、Web 727 项通过，类型检查、Lint、共享包与 Web 构建通过。13 项浏览器组合回归通过，新增实际预建账户的双向收支、账户间转账、双方精确余额、完成对账和改名流程；复查旧记录整理／撤销、余额起点、资产换汇、桌面与手机页面，三纸张浅深色在 1280／1024／390／320px 无溢出和同类卡片嵌套。查看最终两端代表图。日志与截图在忽略的 `node_modules/.cache/accounts/ordinary-*`。

## 2026-11-15 — 补齐账户工作区与独立默认收支设置

- 用户指出账户界面未完整按已确认设计改造，并要求默认支出、默认收入账户入口。核实旧页仍是账户下拉选择与流水／所有账户对账长表，已有默认用途仅藏在编辑表单。本次改为默认收支设置、可搜索和筛选的资金账户清单、通栏账户工作区；保留零余额，按原币分别显示，标明默认用途、停用及归档，点击账户定位到工作区。沿用三纸张、全量屏幕文楷、阅读字号和共享卡片、选择及日期控件。
- 账户流水、对账记录、账户资料使用页签；仅展示当前账户的对账记录，账户期间独立于收支查询，默认全部时间。沿用 SQLite 每页 100 笔读取，以账户／币种／期间标识查询结果，切换时不在新标题下显示旧账户流水。余额与流水增加独立加载、错误和重试，读取失败不显示假零余额；去掉额外的系统归集月总计，使用日常收支现有统计查询。
- 新增原子默认收支保存服务，复用现有账户方向及启用状态验证，并检查设置版本。默认设置只作用于之后的新记录，系统默认账户仍可归集不分来源的收支且不计入资产；没有新增数据库字段。账户资料编辑同步保护默认设置版本，发生冲突时整批回滚，保留原起始金额、时刻、检查点及历史归属。
- 桌面账户新增／编辑进入主区，手机复用原纸面表单；关闭未保存编辑提供继续或放弃，普通编辑与余额起点调整继续分开。新增成功提示可收起，历史整理从当前账户开始；手机资产页增加“账户管理与默认收支”入口。更新账户指南、桌面指南、文档索引、设计规范及发布说明。
- 验证：core 169、db 202、Web 727 项单元测试通过；工作区类型检查、Lint、共享包及 Web 构建通过。最终 12 项浏览器组合回归全部通过，覆盖不同默认账户的真实新收支及精确余额、旧记录归属不变、同账户双默认、零余额、切换账户、资料保存与放弃、实际完成对账及按账户隔离、历史归属整理／撤销、余额起点前移、换汇分录与日常收支分离，以及桌面连续录入和手机页面。三纸张浅深色在 1280／1024／390／320px 输出 24 张账户截图，核对无横向溢出及同类卡片嵌套，并查看桌面、手机、深色平板代表图。Android 系统行为仍需按真机清单另验；本轮证据与日志位于忽略的 `node_modules/.cache/accounts/`。

## 2026-11-15 — 不依赖资金账户的账单与还款计划

- 用户指出各类账单及还款都应能记录，不能要求先设置信用卡或使用账户系统。将“账单与还款”独立放到电脑日常导航，手机继续从更多／账单进入；首页直接提供通用新增入口及管理全部计划，账户还款日期只是可选的额外来源。原 screen／tab 定位及模块显隐继续兼容。
- 复用现有计划和期次：新增账单计划表单支持仅一次、持续重复、固定期数及截止日期，提供房租、水电燃气、订阅、信用卡还款、借款还款、分期预填。默认不关联账户、不自动入账；高级生成时间、时区、月末锚点与补齐规则放入更多信息。默认入账分类使用待分类，避免把还款计划误归到第一项消费分类。固定期数通过原有日期规则保存并能在编辑时恢复，处理完单次／最后一期后显示计划已完成；没有新增 schema 字段，无需重置既有数据库。
- 新增 `acknowledgeScheduledTransaction`，用户可明确选择“仅标记已处理”，记录处理时间及本地审计，不生成流水、不修改余额或收支。与自动补齐／手动入账共用同一期的 SQLite claim 协议，显式期次幂等，并发只能产生一次处理结果。主动“登记流水”仍使用原有真实交易服务，账户可选；账户转账才要求双方账户。
- 标记支持短时撤销，使用独立的撤销回调，避免误消费上一笔保存的补偿记录；撤销只恢复本期提醒。执行历史明确区分已生成与未入账，账单页不再展示收支记账的新手引导。按钮组折行，避免操作列裁切；金额按币种精度展示。更新[账单与还款](guides/bills-and-repayments.md)、桌面指南、设计规范、索引及发布说明。
- 验证：core 169、db 200、logger 7、服务端 409（另 1 项跳过）、Web 727 项分别通过；工作区类型检查、Lint、共享包及 Web 构建通过。新增单元样例覆盖无账户、单次／短月分期、金额精度、显式期次幂等、无流水及双客户端并发。15 项浏览器组合回归通过，包含无账户创建还款、标记／撤销／重新处理、三期分期截止与编辑恢复、只有主动登记的一笔进入支出、手机首页直达及处理；并复查桌面、手机、纸张主题、字体及原有账单生成流程。最终操作列修整另通过独立完整流程和按钮边界检查，并查看最终两端截图。日志位于忽略的 `node_modules/.cache/bills/`，截图位于 `tools/e2e/test-results/bills-regression/` 与 `tools/e2e/test-results/bills-final-ui/`。

## 2026-11-15 — 工作台统一卡片与账单还款日期提醒

- 用户指出最近流水未使用卡片，并希望优化首页、展示定期账单及还款日期。最近流水改为共享 Card，保留日期、账户、原币和对应记录下钻，空状态及查看全部入口统一；内部使用行间墨线，不嵌套第二层卡片。
- 合并原先重复的资产快照与概况，用一张概况 Sheet 展示净资产和期间收支。桌面并排显示账单提醒及最近流水，投资与使用成本另用 Sheet 内连续指标带展示，其他待办及配置、动态随后组织。手机收支优先模式先看流水，提醒默认两项并支持展开；完整投资指标仍按需展开。保留现有三纸张、全量文楷、禁用合成粗体和阅读字号。
- 新增纯选择器，按真实定期交易及执行记录生成未来 30 天／待补记提醒，每个计划取最早未处理期次；生成失败、计划日已过和自动记账分别表述，避免将未记账等同未付款。信用卡沿用账户账单日及还款日，仅提醒日期，不从余额推算应还金额或判断逾期；短月与闰年按有效月底处理，可进入对应账户核对。支持按账单／信用卡筛选，提醒独立于统计期间，并在跨日、窗口聚焦及前台恢复时刷新。
- 同时修正首页净资产与配置显示负余额时丢失负号的问题；存在负余额时只展示净额，不绘制可能超过 100% 或反向的配置占比，不改变底层账本计算。更新工作台指南、设计规范及发布说明。
- 验证：Web 724 项单元测试、Lint、含类型检查的 Web 构建及差异空白检查通过；新增确定性样例覆盖精确原币金额、执行后推进、失败／停用／远期筛选、闰年短月与跨年日期。14 项浏览器组合回归全部通过，包含真实账户、账单及生成流水，核对跨日刷新、统计期间独立、金额和负号、筛选／展开与账户／流水跳转，以及手机编辑返回、桌面连续录入、完整字体及离线缓存。三纸张浅深色按 1280／1024／390／320px 生成 24 张工作台截图，另对页面组生成 132 张截图，核对无横向溢出及无同类卡片嵌套，并查看桌面、手机与深色平板代表图。证据位于忽略的 `tools/e2e/test-results/dashboard-verified/`，日志位于 `node_modules/.cache/dashboard/`。

## 2026-11-15 — 去掉屏幕文楷的合成粗体

- 用户反馈文楷加粗后显得拥挤，并提出是否改用普通文楷。查明完整屏幕字体只有常规字重，而原页面仍以 600／700 请求强调，浏览器会合成粗体；屏幕版原本已加强笔画，叠加后损害字内留白。
- 保留全量屏幕文楷和 16px／14px 阅读字号，在 body 设置可继承的 `font-synthesis: none`，禁止浏览器补造粗体与斜体。汉字回到字体原本的笔画，以字号、墨色、留白及当前状态表达层级；金额的系统数字字体仍可选择其真实粗体。更新设计规范、发布说明和字体浏览器回归，检查实际继承到不同宽度的页面。
- 验证：设计尺度及主题对比度 20 项单元测试、含类型检查的 Web 构建及差异空白检查通过。4 项浏览器回归通过，覆盖桌面连续录入、完整字体加载、字号、禁用合成、离线缓存以及三纸张浅深色的 1280／390px 页面组，并查看最终桌面截图。证据位于忽略的 `tools/e2e/test-results/typography-no-synthesis/`。

## 2026-11-15 — 提高阅读字号并内置全量屏幕文楷

- 用户反馈部分文字细小。核查上轮桌面迁移未改全局字号，但压紧行高、降低局部摘要层级，让原有正文 13px／说明 12px／元信息 11px 的问题更明显；Windows 标题依赖设备宋体，也缺少稳定的屏幕显示效果。正文提高到 16px、说明 14px、元信息 13px、区块标题 18px、页标题 24px；基础行高 1.6，2560／3200px 字号同步递增。
- 按用户选择接入官方霞鹜文楷屏幕阅读版 v1.530，随后明确“保持全量”。最终仅保留单个完整 WOFF2，不分包、不裁剪字符；47,883 个 Unicode 字符、48,338 个字形，转换前后字符映射及字形顺序完全一致，字体文件 10,318,500 字节。来源和 SHA-256 固定在 `scripts/fonts/build-wenkai.py`，SIL OFL 1.1 及版权说明随应用分发。由 Vite 输出版本化字体资源，已有离线壳完整缓存，运行时不依赖字体 CDN。
- 标题、正文、导航和表单共用屏幕文楷；金额、数量及数字输入使用系统无衬线与等宽数字。手机汇总使用专属金额字号，取消大额数字的省略号截断，空间不足时完整换行。以可读性优先，1280×800 普通流水首屏目标从 8 条调整为至少 7 条，测试同时核对金额字号至少 16px。
- 验证：Web 720 项单元测试、Lint、含类型检查的 Web 构建及差异空白检查通过。13 项浏览器回归通过，覆盖真实字体常用字／扩展字加载、同源字体请求、完整字体离线缓存、320／390／1280／2560／3200px 字号与溢出，以及桌面连续记账、手机表单与返回、三纸张浅深色共 132 张主页面截图。查看最终流水两端代表截图，确认手机大额汇总完整显示。证据位于忽略的 `tools/e2e/test-results/typography-full/`，日志位于 `node_modules/.cache/typography/`。

## 2026-11-15 — 收敛电脑侧栏重复资产入口

- 用户指出“资产与分析”下的“资产”与独立模块重复，移除电脑侧栏聚合入口，保留资产转换、物品资产、游戏赛季和报表；账户从日常任务进入，资产概况在工作台查看。手机固定“资产”入口和旧资产定位继续可用。
- 设置中同步移除无效的资产侧栏开关，调整排序时跳过保留的旧资产项，并纠正手机底栏说明。更新桌面操作指南与结构方案。
- 验证：桌面导航与导航偏好 12 项单元测试通过；Web 构建含类型检查通过。新增浏览器回归通过，核对全部模块开启后的桌面侧栏、设置开关及 390px 手机资产入口，并查看两端截图；差异空白检查通过。

## 2026-11-15 — 桌面任务结构落到真实账本

- 用户确认拆分预览后授权实施，并要求融合项目特色与控件。沿用“大福帳 · 墨与朱”、三种纸张、Card／CardFact／CardMetric、分类、日期、附件与草稿控件；未复制原型的示例数据或计算。侧栏按日常／资产与分析／账本工具组织，保留模块显隐及旧 screen-target，增加账户、计划和收起侧栏入口。
- 流水改为通栏与行内只读详情，编辑需明确选择；桌面新增放到列表上方，保存并继续及 Ctrl／Cmd+Enter 成功后清空本笔金额与描述，重新聚焦金额，可选择沿用常用字段。跨页暂存查询、账户和视图；切页、快速记账、切换编辑及退款前保护未保存内容。日小计沿用完整 SQL 查询聚合；1280×800 普通样例首屏至少显示 8 条流水。
- 新增共享 WorkspaceDialog：桌面复杂编辑进入主区、快记及核对位于列表上方，手机保留 DialogShell 及现有选择面板；嵌套维护和确认保留弹层。工作台优先任务与最近流水；资产展示原币数量与已知估值，物品提供桌面比较清单及概况／使用／事件，游戏先详情再编辑，转换默认时间线并保留持仓概览，历史不再并排右侧详情。资料、设置和账号采用局部目录，宽屏报表并排展示图表。
- 计划包含预算、账单与定投，定投复用实际 DcaPlan 仓储及转换表单，核对计划投入后登记真实买入。修复手机快速切页时弹层历史清理可能晚于页面切换的问题，清理结束后同步当前页面身份，避免后续返回跳过可见页面。
- 更新[电脑端账本工作台](guides/desktop-ledger.md)、DESIGN.md、结构方案、文档索引及发布说明。Android 系统键盘、返回、权限、文件与前后台仍待真机验收；本轮浏览器触摸模拟不代替真机。
- 验证：工作区单元测试通过（core 169、db 198、logger 7、服务端 409，另 1 项跳过）；最终 Web 719 项通过。工作区类型检查、Lint、Web 构建及差异空白检查通过。32 项组合浏览器回归全部通过，覆盖连续保存、查询往返、切换编辑保护、定投带入实际买入、转换整组编辑与作废恢复、退款、对账、分类、附件／草稿恢复及手机手势与返回。手机快速返回路径另重复 3 次通过。
- 视觉验证：11 页面 × 三纸张 × 浅深色 × 1280／390px，共 132 张主页面截图；另遍历 1024／1280／1440／1920px 并检查无文档横向溢出、无同类卡片嵌套，抽查流水、工作台、资料、资产、设置及转换等代表截图。浏览器证据位于忽略的 `tools/e2e/test-results/desktop-verified/`，运行日志位于 `node_modules/.cache/desktop-workspace/`。更新旧测试中的侧栏、表格和详情定位以匹配新结构，金额、退款、资产定义和原生控件断言继续保留。

## 2026-11-15 — 拆分桌面预览的首组界面

- 用户再次反馈完整页面组不可见，改为分组逐次交付；首组只保留流水、连续录入、账户对账与本次操作历史，去掉图表加载及其余页面的启动代码，文件从约 157 KB 降至 62 KB。尚不能确认宿主失败是否由体积引起。
- 首屏预先包含完整可读内容，脚本禁用时也能显示流水；另提供静态截图作为查看备选。保留行内展开、完整详情、连续保存、筛选与核对，仍是示例设计，未改实际产品。
- 最终文件通过内联语法检查；Chromium 验证禁用脚本仍可见、正常启动与主要操作，以及 1024／736／390／320px 无文档横向溢出。
- 第二组拆出资产总览、金融持仓与物品，约 43 KB，首屏同样预置可读内容。补价更新参考估值且保留成本，物品详情包含概况／使用／事件，可记录和编辑使用量、维护生命周期；仍仅操作隔离示例。验证缺价、补价金额校验、同单位使用成本分摊、状态事件和新增物品，浅深色四种宽度及禁用脚本首屏均通过。
- 第三组拆出连续转换与游戏记录，约 48 KB。转换保留整页步骤录入、逐步承接余额、来源／目标手续费与中途保留数量；确认前同时列示实际收付和手续费明细。游戏区分收入、支出、未估值产出，产出估值不混入现金结算净额。验证手续费、保留量及余额承接、错误校验、核对保存、未保存内容保护，以及游戏未知金额与零金额区别；浅深色四种宽度、禁用脚本首屏与最终文件内联检查通过，仍未改实际产品代码。

## 2026-11-15 — 修复桌面预览的内联启动兼容

- 用户反馈 `desktop-ledger-pages.html` 内联启动失败。复查确认独立浏览器可运行，而最终交付文件没有通过内联脚本解析检查；此前只用等价副本通过校验，不能代替交付文件的直接检查。
- 将脚本中的非 ASCII 字符改为等价 Unicode 转义，保留中文界面及全部交互；示例数据快照使用本地纯数据复制，移除对 `structuredClone` 的启动依赖。可选设计控件与状态保存接口失败时，预览仍可运行。
- 最终原文件直接通过 `render.py --check`，并验证 3 组图表配置。浏览器完整页面组与原流水回归通过；另在直接内联沙箱中检查正常、缺少复制 API、可选宿主接口抛错三种环境，均能启动、切页、录入并保存示例记录。没有修改实际产品界面或业务逻辑。

## 2026-11-15 — 桌面页面组交互设计预览

- 用户确认电脑端优先查流水、对账和连续录入，否决右侧详情区；后续接受通栏列表、行内展开的方向，并要求补齐其他页面。预览以行内展开为主，保留完整记录页和独立编辑，维持“大福帳 · 墨与朱”。
- 扩展工作台、资产总览、预算账单与定投、持仓与补价、连续转换与手续费核对、物品概况／使用／事件、游戏、报表、资料、历史、同步备份恢复，以及设置、账号和登录保护界面。物品按同单位累计使用量核算，缺价与未知估值不显示为零；资产总览区分原币余额、估值与参考残值。
- 预览中的编辑、账单生成、模板录入、撤销、同步、邮箱、备份演练和合并／替换均使用隔离示例状态。没有迁移实际 React 页面，也未连接真实账号、邮件、同步服务器、附件或文件导出。产品实现范围与后续顺序见[桌面结构方案](planning/desktop-workspace-redesign.md)。
- 验证：Chromium 逐页操作检查、原流水与账户交互回归通过；检查 1024／736／390／320px 无文档横向溢出、无右侧详情。三种纸张 × 浅深色 × 四个代表页面生成并核对 24 张截图，另有各任务、深层详情与原生报表图形截图。补查模板记账与撤销、当前报表 CSV／PDF 预览、注册与服务器配置，校验两张默认图和空期间共 3 组图表配置。Windows 校验器对中文脚本的处理需使用等价 Unicode 转义副本，原始脚本另经 Node 语法和浏览器执行检查。日志与截图位于忽略的 `tools/e2e/test-results/`；原型保存在会话中，不纳入产品代码。

## 2026-11-14 — 完整移动端页面组接入真实账本

- 将确认的移动端设计落到 Web／Android 共用的 React 前端，覆盖总览、收支、预算账单、资产账户持仓、物品、转换、报表、游戏、资料、历史、同步备份恢复、设置账号及登录注册找回。固定五项底栏，更多与维护页面使用分组目录；桌面侧栏保留独立配置。总览默认收支优先并提供资产优先偏好，最近流水可定位到真实历史记录。
- 新增共享 TaskList、MobilePageHeader、MobileDisclosure、手机子页历史和跨页定位。物品按概况／使用／事件组织；游戏、历史、预算、账单、备份和账户持仓先看详情再操作。所有新增、编辑、生成、演练及恢复入口继续使用原有服务与约束，没有产品演示数据分支。
- 通用长表单按任务分组，单值选择在手机使用可搜索纸面面板、桌面保留原生 select；账户余额截至时间接入共用日期／时间选择器。新增转换增加实扣与到账核对，保留连续转换、成本依据、草稿、作废和恢复保护。新增资产详情和游戏记录展示保留 decimal 精度与缺价含义。
- 从其他页面快记后留在原页面。DialogShell 接入手机返回历史，页面恢复在弹层占有返回期间让位；修复加载面板替换编辑器时历史回退的竞争，以及未保存表单先被页面返回卸载的问题。回归覆盖继续编辑、保留加密草稿、恢复并保存。补总览读取状态，并使视觉截图等待账本内容完成，避免把加载前空白当成验收结果。
- 更新[移动端操作手册](guides/mobile-ledger.md)、[逐页落地清单](planning/mobile-pages-implementation.md)、DESIGN.md、发布说明及索引。Android 键盘、系统返回、权限、文件与前后台仍明确列为待真机验收；本轮 Windows Chromium 触摸模拟未冒充真机结果。
- 验证：工作区全量测试通过（core 169、db 198、logger 7、服务端 409，另 1 项跳过），最终 Web 715 项通过；工作区类型检查、Lint、Web 构建及差异空白检查通过。17 项组合浏览器回归全部通过，另后台用户卡回归 1 项通过；视觉矩阵扩展到 11 页面 × 三纸张 × 浅深色 × 1280／390px，132 张主页面截图，另验 320px 深色及任务详情。补加载就绪守卫后，页面组和视觉矩阵 8 项再次通过，逐张数量确认 132。截图和运行日志存于忽略的 `tools/e2e/test-results/`。

## 2026-11-14 — 手机流水手势、每日账头与纸面操作面板

- 手机点按流水进入只读详情；长按约 500ms 或左右滑动至少 56px 打开操作，行尾更多按钮提供同一入口。编辑、退款及关联对账继续使用原有处理链路；详情保留原币精度、分类、状态、退款情况和已有附加信息。桌面保留点行编辑。
- 手势避开交互控件与左右 24px 系统返回区域，纵向滚动、第二根手指和取消事件终止识别。拦截长按或横滑释放时的合成点击，避免新面板立即被背景点击关闭；保留键盘操作与关闭后的焦点恢复。
- 每日账头增加 1px 墨线、支出合计及报表币种。小计仍使用完整筛选聚合，增加逐日缺价标记，涵盖未加载 SQL 页中的金额；展示保留负支出和币种小数精度。手机行去掉重复日期，将实际发生日与归属日不同的日期保留在元信息中，并收紧为两行记录加更多入口。
- 新增共享 `ActionSheet`，使用纸面、宋体标题、墨线分组和朱色图标，复用 `DialogShell` 焦点、滚动与主题门户。修正 body 固定高度导致弹窗锁滚动时回到页首的问题；撤销提示放在弹窗下方，避免覆盖退款按钮。
- 更新 DESIGN.md、[手机流水与操作](guides/mobile-ledger.md)、发布说明和文档索引。手机 Web 与 Android 继续共用页面；系统返回、键盘、权限、附件和前后台等 Android 真机检查另列待验收。
- 验证：Web 712 项测试、Web 类型检查／构建、Lint 和 `git diff --check` 通过。新增触摸回归 2 项通过，验证长按、双向滑动、只读详情、编辑、退款后每日合计、短滑不误点、滚动、勾选、键盘焦点、弹窗前后滚动位置及 320px 深色面板。已有日期时间／每日每周支出 3 项、卡片矩阵 2 项分批通过，后者覆盖三种纸张 × 浅深色 × 1280/390px、10 个页面的 120 张截图。截图位于忽略的 `tools/e2e/test-results/`。本轮在 Windows Chromium 完成，未把浏览器触摸模拟记为 Android 真机验收。

## 2026-11-14 — 收敛卡片、指标与告警体系

- 统一 Sheet、tight、flush 的内边距契约，完善原有未接入的 `ui/Card.tsx` 草稿，提供 Card、CardHead、CardGroup、CardMetric、CardFact、CardAlert 和 CardEmpty。CardHeader 保留兼容导出，共用新标题实现；原生 article／details／button 语义和标题关联可保留。删除旧 `.zc-card-header*` CSS。
- 总览与物品摘要改为无间隙的连续指标带，手机换行时只保留 1px 分隔；总览长金额按单元宽度调整字号。物品内部指标移除上下双线，游戏、备份状态及账号配额共用指标词汇。Convert 的换算步骤与收付明细、预算按钮、报表分析和同步设置内层面板改为无外框分组，保留折叠、下钻、编辑、作废及选择行为。
- 直接带 `.zc-card` 的 JSX 内联 padding 已清除；表格外壳使用 flush，手机 `.zc-card-table` 行内边距由 12/14px 收为 10/12px。缺价与读取错误采用语义底色和 1px 墨色短线，补充已有页面入口对应的恢复说明。后台用户卡与面板统一 1px 边线、8px 圆角及表面色，去掉用户卡 4px 彩色左边线和静态投影，保留状态徽章；用户列表外框取消，卡内配额区只保留顶部分隔线。
- 新增 JSX AST 结构守卫、边线约束及标题／原生元素／播报语义测试。原报表网格响应式检查改为验证共享指标带；既有转换端到端测试的三种旧主题名称更新为当前纸张名称。同步更新 DESIGN.md、[卡片与信息分组](guides/card-system.md)、文档索引及发布说明。
- 验证：改动前启动的工作区全量测试通过（core 169、db 198、logger 7、服务端 409，另 1 项跳过、Web 706）；最终全工作区类型检查、Web 711 项测试、Lint、Web 构建和 `git diff --check` 通过。Vite 保留已有动态／静态重复导入提示。
- 浏览器：新增主站 2 项矩阵测试覆盖三种纸张 × 浅深色 × 1280/390px、10 个页面，共 120 张页面截图，另检查展开后的同步设置和预算跳转；新增后台 1 项测试覆盖四种浅深色／视口组合及禁用徽章、选择操作。跨组件 DOM 无嵌套卡片，页面无横向溢出；已逐组核对截图。现有转换 3 项和日期时间／每日每周支出 3 项回归全部通过，含 320px 深色触屏与整组转换编辑、作废、恢复。截图与日志保存在忽略的 `tools/e2e/test-results/`。均在 Windows 本机完成；未进行实体 Android／iOS 真机验证。

## 2026-11-13 — 数据安全提醒移入设置

- 按使用反馈移除各业务页顶部常驻的数据安全横幅；备份、自检、演练等提醒继续在“设置 → 本机备份”显示，并保留原有处理按钮。同步结果和提醒判断逻辑不变。
- 更新 Web 指南及界面方向简报。本机验证：Web 安全状态测试 4/4、类型检查和生产构建通过；源码检查确认横幅及其专用样式已移除，设置页提醒仍在。

## 2026-11-13 — 手机日期时间选择与每日每周支出

- 日期和时间字段按输入设备适配：粗指针触屏用按钮打开同一纸张／朱色面板，打开前结束文本输入，面板内仅用按钮选择，取消保留原值，确认后焦点回到按钮；鼠标设备保留原生键盘输入。接入完整记账、快记、日期筛选、资产转换和精确成本起点，后者支持秒。
- 收支页增加今日／本周支出入口，按设备本地日期和完整有效流水汇总，点击进入相应期间并清除其他筛选。列表改为每日分组并显示筛选后的小计；SQL 分页只限制可见记录，不限制小计金额，退款沿用报表归属日冲减。
- 验证：Web 全量测试 706 项、类型检查、服务端／Web 构建通过；Lint 无错误（已有 FirstUseModeGate 未使用变量警告）。新增 3 项 Chromium 端到端检查覆盖 390px 触屏选择与滚动、每日／每周金额与入口、320px 深色闰日选择、取消与焦点恢复、桌面日期时间输入，均通过。截图保存在忽略的 tools/e2e/test-results 下；未连接实体手机，系统输入法行为尚待 Android／iOS 真机确认。

## 2026-11-13 — 恢复演练结果跨设备同步

- 修复新设备登录后重复显示“还没有做过恢复演练”：账本设置中的自检和演练结果现在进入同步提交。同步快照只保留这两类共享状态，本机备份时间及失败原因仍留在设备上。
- 旧客户端已保存但未同步的演练结果，在原设备下次同步时补发一次；无新结果时不会重复生成提交。双设备回归测试覆盖新提交、旧状态补发和设备状态隔离。
- 本机验证：数据库同步测试 25/25、数据库全量测试 198/198、Web 安全状态测试 4/4、数据库与 Web 类型检查通过。

## 2026-11-13 — 大福帳 · 墨与朱前端视觉收尾

- 以偏冷文献纸、暖墨和朱色统一浅色与深色；原有三套主题存储标识继续兼容，改为三种纸张底色。侧栏、页标题、汇总、卡片标题、按钮与状态朱印按同一设计语言收拢；补齐总览与物品资产的桌面网格基础样式。
- 日常收支改为连续汇总、常显搜索与展开式筛选。桌面记录改为带列头的真实表格；手机使用两列汇总，压缩首屏并将常用模板移到记录之后，使搜索与第一笔流水在底栏上方出现。“已对账”朱印只由真实记录状态触发。
- 独立视觉复核指出首屏密度、导航符号、触控尺寸和提醒色的问题：导航统一为 Lucide 线性图标，手机外观选项命中高度达到 44px，普通安全提醒改用黄土色。
- 同一复核在修正后的桌面、手机及深色手机截图上给出 `ship` 结论；方向简报保存质量标准、用户钉选和 seed 引用，原始掷选过程未保存，未伪造记录。
- 同步更新 `apps/web/DESIGN.md`、`.impeccable/design.json` 和 Web 指南；新增隔离账号的视觉端到端检查。验证：Web 类型检查、构建及交易页桌面／手机端到端检查通过，深色模式及纸张偏好端到端检查 2 项通过；手机／平板 9 个视口逐屏布局矩阵通过，交易行触屏操作均达 44px。
- 收尾修复可选视觉基线：接入现行首次记账流程和模块导航，按“日常收支”与“设置”现行页面生成截图，两个拒绝保存弹窗也完成基线更新与常规比较。同步服务启动耗时按 UTC 日聚合，查询起始日现用 core 日期函数计算，避免从 UTC 时间直接截取账本日期。完整 Web 测试 705/705、服务端定向测试 30/30、服务端类型检查及构建、视觉基线生成与比较均通过。

## 2026-11-12 — 浏览器账本打开耗时遥测

- 账本可用后异步上报分阶段耗时；服务端严格限制阶段名和数值范围，仅将总耗时与阶段耗时写入匿名日直方图。后台监控中心展示近 7/30/90 天样本、平均值和分桶近似 P95；不写逐次日志或账号、设备、账本身份。随指标保留策略裁剪。
- 本机服务端遥测及 API 测试 30 项、Web 计时测试 2 项和全工作区类型检查通过。按用户要求暂缓 Linux 测试机测试，尚未获得真实新设备耗时样本。

## 2026-11-12 — 新设备首次恢复分阶段计时与缩短等待路径

- 在账号保护、远端身份及密钥、同步连接/拉取/应用/推送/前沿核对、完整性检查、导出、导入、附件恢复、维护和末次同步记录耗时；UI 显示当前阶段。仅把耗时与聚合数量存入当前标签页，不记录凭据和账本身份。原“已接收 X/Y 条”实际是同步序号，改为“同步位置 X/Y”。
- 离线密码封装改为账本可用后浏览器空闲时执行，并在账号保护状态变化时放弃旧结果。首次恢复仅在等待路径内恢复未完成的附件文件操作；完整附件状态整理放到可用后的空闲时执行。末次账本同步跳过附件目录处理，附件正文仍按需下载；后续后台同步负责附件目录。
- 本机定向验证：数据库同步测试 23 项、Web 计时与后台同步测试 4 项、远端恢复/替换/附件测试 15 项，全工作区类型检查、Lint 和服务器/Web 构建通过。真实新设备耗时尚未采集；用户要求暂缓 Linux 测试机测试。

## 2026-11-12 — 默认跨重启保持记账登录

- 访问令牌仍为 15 分钟。记账会话改为 100 天闲置期限，刷新时续期，但最长不超过创建后 365 天；管理员会话仍为 7 天固定期限。
- HTTPS 本站、本机回环地址及显式启用的局域网 HTTP 地址的记账 Cookie 使用与服务器会话到期时间一致的 Max-Age，默认跨浏览器重启保持登录；管理 Cookie 仍只在浏览器会话内保存。局域网 HTTP Cookie 不带 Secure，仅在可信内网启用。
- 验证：服务端浏览器会话与 API 定向测试 38 项、管理后台测试 10 项、Web 管理客户端与会话测试 26 项、全工作区类型检查、Lint 和服务器/Web 构建通过。Windows 服务端完整测试长时间无输出，按约定尝试两台 Linux 测试机，SSH 均超时，完整测试未完成。

## 2026-11-12 — 浏览器会话失效提示与续期竞态

- 本站 Cookie 是浏览器会话 Cookie，关闭浏览器后可能消失，但账号绑定仍保留；自动续期收到 401 时改为明确提示重新登录，不再显示原始 `invalid refresh token`。
- 失效的旧续期请求不再发送清除 Cookie 的响应，避免迟到的 401 覆盖新登录或新续期的有效 Cookie。补充服务端集成断言。

## 2026-11-12 — 首次恢复导入性能排查

- 新设备首次打开会经历多次 Argon2id 密钥处理、完整加密提交拉取与验证、临时库导出、本地库导入和首次同步；当前缺少分阶段耗时，尚不能认定主耗时。
- 修正 `importLedger` 的交易聚合校验：预先按交易 ID 归组分录和退款分配，避免每笔交易重复扫描整个列表。数据库相关 43 项测试及类型检查通过。

## 2026-11-07 — v0.6.0 发布结果

- 注释标签 `v0.6.0` 指向 `aebce16`；[GitHub Actions 发布运行 42373610471](https://github.com/602star/zichan/actions/runs/42373610471) 的五项 CI、Windows MSI/NSIS 安装验收、便携 ZIP、Linux DEB/AppImage、Android APK、签名更新包、镜像构建和最终发布作业均成功。
- [正式 Release](https://github.com/602star/zichan/releases/tag/v0.6.0) 已公开，17 个资产齐全。镜像摘要为 `ghcr.io/602star/zichan-sync@sha256:a4c4fde8fb538ab2ca67634fcf2acfb2e98733c5e7e88e39a3e73c46cc38ca9f`。

## 2026-11-07 — 准备 0.6.0 发布

- 统一更新 npm 工作区、锁文件、Tauri、Compose 和部署说明中的正式版本为 0.6.0；发布说明包含管理后台升级按钮及更新权限修正、登录 401 日志诊断和 CI 时限调整。服务器 schema 与同步协议不变。
- 本地 `npm run release:check -- --tag v0.6.0` 和完整 `npm run ci` 通过：发布脚本测试 35 项通过、1 项跳过，覆盖率套件 232 个文件通过、1479 项通过、1 项跳过；服务端与 Web 构建、Lint、类型检查通过。标签推送后由统一发布工作流构建并验收 Windows、Linux、Android、签名更新包及 Docker 镜像。

## 2026-11-07 — 同步放宽单项测试超时

- 将 CI 所用 Vitest、Playwright 的默认单项测试超时提高到四倍；原先使用 Vitest 默认 5 秒的四个工作区显式设置为 20 秒，服务端 Vitest 45 → 180 秒、覆盖率 Vitest 60 → 240 秒，浏览器套件 90 → 360 秒。本地视觉测试的 300 秒上限也提高到 1200 秒。
- 48 个 Vitest 测试和 33 个 Playwright 测试中显式设置的单项上限均提高到四倍；两个同步子进程测试的子进程时限也同步提高，避免测试本身仍被内部超时提前中断。断言等待和网络请求的超时仍由各自检查控制。
- 逐项比对 81 处覆盖值均为原值四倍；Playwright 两组 CI 套件可分别列出 65 和 90 项，`@zichan/core` 169 项、同步服务端定向 6 项测试通过，`git diff --check` 通过。

## 2026-11-07 — 放宽 CI 作业超时上限

- 将五个 CI 作业的超时上限提高到原来的四倍：质量检查和桌面 Rust 检查 45 → 180 分钟，服务端容器检查 35 → 140 分钟，两组浏览器测试 50 → 200 分钟。此项只调整 GitHub Actions 作业时限，不改变各测试用例的超时设置。
- 核对 v0.5.9 的发布运行 42355651783：发布和五个 CI 作业均成功，没有触发作业超时；提高上限用于后续慢速运行。验证工作流中五个新值与原值的四倍关系，并运行 `git diff --check`。

## 2026-11-07 — 修复更新按钮状态与补充偶发登录诊断

- 0.5.8 → 0.5.9 管理后台升级实测中，更新检查已返回 `available: true`，但 `update-result.json` 尚不存在时状态轮询固定返回 `available: false`，每 2.5 秒将按钮重新置灰。状态轮询现从实际更新状态计算可用性；回归测试覆盖首次更新前缺少结果文件的情况。
- 管理登录的 `HTTP 401 invalid credentials` 是多个失败路径共用的对外响应；现仅在服务器 `login_failed` 运行日志详情记录内部原因码，区分登录状态缺失、IP 变化、过期、重复使用、凭据变化和密码证明失败。登录接口继续保持统一报错与现有 IP 绑定。尚无用户生产日志，不能断定此次偶发 401 的唯一原因。
- 用户实测更新成功后要求取消更新与回滚的 5 分钟重新登录门槛；两项操作现仅要求有效的所有者会话，签名包、schema 与更新前备份校验不变。其他高风险管理操作仍沿用最近登录要求。测试覆盖超过 5 分钟的所有者会话可到达更新/回滚能力检查。
- 本地完整 `npm run ci` 通过：覆盖率套件 232 个文件、1479 项通过、1 项跳过。移除更新/回滚时效门槛后，定向 `npm test -w @zichan/sync-server -- --run test/admin-operations.test.ts test/updater.test.ts test/server.test.ts` 通过 55 项；服务端和 Web 类型检查、ESLint 均通过。

## 2026-11-07 — 准备 0.5.9 升级测试版

- 将工作区、锁文件、Tauri、Compose 与部署文档中的正式版本统一为 0.5.9；服务器 schema 和同步协议不变，使 0.5.8 部署可验证签名更新、更新前备份和健康检查。
- 本地 `npm run release:check` 与 `npm run test:release` 通过（35 项通过、1 项跳过）；标签发布后由统一工作流运行完整 CI，并验收所有平台构件和 Docker 镜像。

## 2026-11-07 — 准备 0.5.8 发布

- 将 npm 工作区、锁文件、Tauri 配置、Cargo、安装模式标记及部署文件版本统一到 0.5.8；发布说明记录 1Panel 与命令行生产 Compose 合并、旧布局迁移要求和未签名 Windows 安装版。
- 本地 `npm run release:check`、`npm run test:release`、`npm run build:server` 和 `npm run ci` 通过；完整 CI 中覆盖率测试 232 个文件通过、1477 项通过、1 项跳过。正式产物由 `v0.5.8` 标签触发的统一发布工作流生成并验收。
- 标签 `v0.5.8` 指向 `46ee8b7`。GitHub Actions [Release 运行 42351342800](https://github.com/602star/zichan/actions/runs/42351342800) 全部成功：CI、Windows MSI/NSIS 安装与卸载、便携 ZIP、Linux DEB/AppImage、Android APK、签名更新包及 Docker 镜像均通过。公开 Release 含 17 个资产；`image-digest.txt` 为 `ghcr.io/602star/zichan-sync@sha256:d146de53cac0f8156aede7ea8ed5f93a01c3d6c01d26421068d78f1ce0de65ed`。

## 2026-11-07 — 合并生产与 1Panel Compose

- 两份生产配置原先分别使用宿主机网络加三个绑定目录、桥接网络加一个绑定目录；统一为根目录 `compose.yml`，一个服务和 `/opt/zichan/data` 一个绑定目录。生产脚本仍按 Release digest 验签，显式使用 `zichan-prod` 项目名；1Panel 自行指定项目名。桥接网络下用 `ZICHAN_BIND_IP` 限制宿主机监听，旧的 `ZICHAN_HOST=127.0.0.1` 会被脚本拒绝。
- 首次安装、部署、恢复及自更新验收脚本改用 `server/`、`backups/`、`runtime/` 子目录。旧三目录布局和旧环境变量要求先迁移；部署脚本会阻止与其他正在运行的容器共用数据目录，避免 1Panel 与命令行同时启动两台同身份服务器。
- Linux 测试机 Docker Compose v5.7.0 验证统一配置解析和 Bash 语法。缓存的 0.5.4 测试镜像在隔离目录与端口启动后健康，只有一个业务容器；目录权限为 `1000:1000 0700`，重启后 `serverId` 不变。另验证占用同一目录的其他容器会被部署保护拦截。测试资源已清理；未用正式 v0.5.7 镜像执行完整签名部署。

## 2026-11-07 — 避免 1Panel 编排名称重复

- 1Panel 截图显示两条创建时间仅相隔一秒的编排：面板项目 `zichan`（已停止、来源 1Panel），实际运行项目 `zichan-1panel`（来源本地）。结合 Compose 文件顶层固定 `name: zichan-1panel` 与 Docker 的项目名优先级，推断面板名称和实际 Compose 项目名冲突；删除顶层 `name`，让 1Panel 选择项目名。已存在的双记录需在核对挂载和服务器身份后清理，不能删宿主机数据。
- 管理后台没有预置账号。`/api/health` 的 `claimed` 由数据目录中的 `server_ownership` 决定；已存在所有者时后台显示登录，未初始化时显示创建所有者。浏览器若显示已填入的用户名，前端初始值为空，可能来自浏览器自动填充。
- Linux 测试机 Docker Compose v5.7.0 在名为 `zichan` 的临时项目目录解析修改后的文件，得到 `project=zichan` 且只有一个服务；传入 `-p panelchosen` 时得到指定项目名。临时文件已清理。该测试验证 Docker Compose 命名规则，不代表用户的 1Panel 实例已完成迁移。

## 2026-11-07 — 1Panel 编排合并为单容器

- 取消单独的 `prepare` 服务。`sync-server` 仍用短格式绑定自动创建宿主机目录，容器启动时先以 root 设置 `/state` 及三个子目录的 UID 1000 权限，再用 Alpine 自带的 `su` 执行更新启动器和业务服务。镜像默认版本保持 v0.5.7，无需新镜像；旧的已退出初始化容器可在新服务健康后移除。
- Linux 测试机用缓存的旧测试镜像隔离验证修改后的完整 Compose：从不存在的数据目录成功启动，只有一个服务容器；目录为 `1000:1000 0700`，更新启动器和业务 Node 进程均为 UID 1000，`/api/ready` 成功。重启后 `serverId` 不变。另以独立 Node 进程验证 `su` 路径能转发 SIGTERM 并在超时前退出。正式 v0.5.7 镜像因测试机无 GHCR 拉取授权未直接验证，测试容器、网络和临时数据均已清理。

## 2026-11-07 — 1Panel 单目录部署改为自动创建宿主机目录

- 上一修正要求用户先在宿主机运行 `install -d`，仍增加了首次部署步骤。对照 Docker Compose 规范和 Immich 的部署文件后，1Panel Compose 的两处目录绑定改为短格式，由 Compose 自动创建缺失的 `/opt/zichan/data`；一次性 `prepare` 服务继续将目录和子目录设为 UID 1000 可写。
- Sub2API 的本地目录方案明确要求用户手动 `mkdir -p`，因此项目间做法并不一致。若特定 1Panel 版本在导入时转换挂载并丢失自动创建语义，部署文档保留宿主机预创建命令作为补救。
- Linux 测试机 Docker Compose v5.7.0 隔离验收：从不存在的临时数据目录启动修改后的完整 Compose，以本机缓存的旧测试镜像覆盖镜像变量，`prepare` 退出码 0，业务服务健康且以 UID 1000 运行；数据根目录及三个子目录均为 `1000:1000 0700`，`/api/ready` 返回 `ok: true`。测试容器、网络和临时数据已清理。该测试不代表用户 1Panel 版本已验证。

## 2026-11-07 — 修正 1Panel 首次部署的绑定目录前置条件

- 用户在 1Panel 导入 v0.5.7 单目录 Compose 后，Docker 创建 `prepare` 容器时因 `/opt/zichan/data` 不存在而拒绝绑定；容器内的建目录命令尚无机会运行。Compose 的两个绑定挂载均显式启用 `create_host_path`，同时部署文档要求先在 Docker 宿主机创建 UID 1000 持有的目录，以兼容 1Panel 的创建行为。
- 已发布的 v0.5.7 镜像和标签不变；现有数据目录不得用新空目录替代。
- 验证：本机 YAML 解析和 `git diff --check` 通过；Linux 测试机 Docker Compose v5.7.0 可解析修改后的完整文件。在隔离的临时路径中，`create_host_path: true` 让缺失的宿主机目录自动创建，测试容器退出码 0；测试容器、网络和临时文件已清理。1Panel 自身仍以用户提供的报错为依据，部署前需按文档显式创建目录。

## 2026-11-07 — v0.5.7 发布结果

- `v0.5.7` 标签指向 `c3c2ad8`；统一发布流水线 [42341067148](https://github.com/602star/zichan/actions/runs/42341067148) 全部成功，正式 [Release](https://github.com/602star/zichan/releases/tag/v0.5.7) 已公开。17 个资产包含 Android ARM64 APK、Windows 便携 ZIP/MSI/NSIS EXE、Linux DEB/AppImage、签名服务更新包和镜像摘要。
- 发布镜像为 `ghcr.io/602star/zichan-sync@sha256:ccc8840984284ab3839e859bb8ce3ceedae9724b4bba4394f1c7626c21adc653`，同时标记 `v0.5.7`。五项 CI 检查、Windows MSI/NSIS 安装与卸载冒烟、各平台构建及最终资产摘要校验均通过。单目录 Compose 只适合全新安装；现有 1Panel 节点须先迁移原状态和运行目录。

## 2026-11-07 — 准备 v0.5.7 统一发布

- 将 npm 工作区、锁文件、Tauri、安装标记、两份生产 Compose 和当前安装示例同步到 0.5.7。发布重点是可直接导入的 1Panel 单目录 Compose，以及其 UID 1000 目录初始化；服务器代码与 0.5.6 相比没有业务行为变更，schema 与同步协议不变。
- 1Panel Compose 已在 Linux 测试机用旧测试镜像隔离验收：自动创建子目录、业务服务非 root 健康启动、重建后服务器身份不变；版本标签改动后两份 Compose 也通过 Docker Compose `config --quiet`。正式 v0.5.7 产物仍需由标签流水线构建和验收。
- 本机 `npm run release:check -- --tag v0.5.7` 与完整 `npm run ci` 通过：启动器 10 项、发布脚本 35 项通过与 1 项跳过、服务端及 Web 构建、lint、类型检查；覆盖率套件 232 个文件中 1477 项通过、1 项跳过。正式构件仍由标签流水线构建。

## 2026-11-07 — Compose 默认镜像改为版本标签

- 1Panel 单目录 Compose 和原生产 Compose 的默认镜像均改为 `ghcr.io/602star/zichan-sync:v0.5.6`；1Panel 文件通过一个 YAML 锚点集中指定两个服务的镜像，升级基础镜像时只改一处。生产部署脚本仍从 Release 读取 digest、验签并通过 `ZICHAN_IMAGE` 覆盖默认标签。
- 文档区分镜像标签与持久运行目录的版本：更换镜像标签不会自动替换已安装程序，日常更新仍走后台签名包流程；直接 Compose 部署也不具备脚本的验签与身份检查。
- 验证：本机 YAML 解析与 `git diff --check` 通过；Linux 测试机 Docker Compose v5.7.0 对两份 Compose 的 `config --quiet` 均通过，默认展开为 `ghcr.io/602star/zichan-sync:v0.5.6`，`ZICHAN_IMAGE` 覆盖时两项 1Panel 服务都展开为指定 digest。临时校验文件已清理。

## 2026-11-07 — 补齐可直接导入的 1Panel Compose

- 生产 Compose 默认镜像改为已发布 v0.5.6 的固定 digest，避免直接导入时报缺少 `ZICHAN_IMAGE`；部署脚本仍要求显式验签摘要。另增 1Panel 单目录 Compose，把 `/opt/zichan/data` 一次绑定到 `/state`，内部区分服务状态、备份和更新目录，启动前一次性以 root 设好 UID 1000 权限，业务容器维持非 root；显式提供签名更新配置。
- 原有三目录生产流程不改挂载布局，避免已有节点误切空目录。说明镜像目录所有权会被 1Panel 自动创建的宿主机绑定目录覆盖，迁移必须先核对服务器身份并完成备份。
- 验证：`compose.prod.yml` 与 `compose.1panel.yml` 的 YAML 解析及 Linux 测试机 Docker Compose v5.7.0 `config --quiet` 通过；在 `192.168.2.167` 的隔离临时目录，用测试机已有的 v0.5.4 镜像覆盖镜像变量验证新 Compose 的目录与启动逻辑。一次性初始化服务退出码 0，业务容器以 UID 1000 健康启动，三个子目录权限均为 `1000:1000 0700`，更新启动器创建 `runtime/current` 成功；强制重建后服务器身份保持不变。测试容器和临时目录已清理。此验收只验证 Compose 布局和权限，不代表重新构建或重新发布 v0.5.6 镜像。

## 2026-11-07 — v0.5.6 发布结果

- `v0.5.6` 标签指向 `e69386d`；统一发布流水线 [42335687302](https://github.com/602star/zichan/actions/runs/42335687302) 全部成功，正式 [Release](https://github.com/602star/zichan/releases/tag/v0.5.6) 已公开，17 个资产包含 Android ARM64 APK、Windows 便携 ZIP/MSI/NSIS EXE、Linux DEB/AppImage、签名服务更新包和镜像摘要。Docker 镜像为 `ghcr.io/602star/zichan-sync@sha256:22340c715b66fdcab54d6dbf9724cebff34a694283fd38dd7c3af32a4bceb202`。
- 五项 CI 检查、Windows MSI/NSIS 安装与卸载冒烟、各平台构建及最终资产摘要核验均通过。镜像默认 `TRUSTED_PROXIES=private`；1Panel 桥接容器升级镜像并删除旧的显式 `TRUSTED_PROXIES=127.0.0.1` 覆盖值后，可在 `ALLOW_INSECURE_HTTP=1` 模式下使用代理保留的 `Host` 与浏览器 `Origin` 完成管理页同源校验。

## 2026-11-07 — 准备 v0.5.6 统一发布

- 将 npm 工作区、锁文件、Tauri 和安装标记统一到 0.5.6，发布说明记录 1Panel 私有网桥代理的同源误判修复，以及质量作业等待调整。镜像继续默认 `TRUSTED_PROXIES=private`；显式 HTTP 模式按 `Origin`/`Host` 校验同源，用户不必配置网桥 IP。服务器 schema 27、本地账本 schema 127、同步协议 v3 不变。
- 本机 `npm run ci` 全部通过：启动器 10 项、发布脚本 35 项通过与 1 项跳过、服务端及 Web 构建、lint、类型检查；覆盖率套件 232 个文件中 1477 项通过、1 项跳过。正式产物仍由 v0.5.6 标签流水线构建与验收。

## 2026-11-07 — 修复私有网桥代理下的 HTTPS 管理页同源误判

- 1Panel 桥接容器使用 `TRUSTED_PROXIES=private` 时，服务会信任网桥对端并用其 `X-Forwarded-Proto` 推断浏览器协议；如果 HTTPS 已在上游终止、内层代理报告 `http`，浏览器的 HTTPS `Origin` 与推断出的 HTTP 地址不符，返回 `SESSION_ORIGIN_REJECTED`。改为 `127.0.0.1` 后网桥对端不在信任列表，显式 HTTP 模式转而用 `Origin` 与 `Host` 核对，所以能正常访问。
- 显式允许 HTTP 时，对可信私有网桥同样使用严格的 `Origin`/`Host` 同源匹配；格式错误或多值的可信代理协议头仍拒绝，严格 HTTPS 模式仍要求可信代理报告 `https`。增加单元及管理员初始化 HTTP 集成回归测试。已发布 v0.5.5 镜像不包含此修复，现有实例可继续使用已验证有效的 `127.0.0.1` 配置。
- 验证：回归测试在修复前按预期复现 403；修复后相关 3 个测试文件共 39 项通过，服务端 TypeScript 类型检查、`npm run build:server` 和 ESLint 通过。
- Linux 测试机 `192.168.2.167` 从提交 `4002d5e` 构建隔离 Docker 镜像，以宿主机端口映射接入网桥容器。容器日志确认 `trustedProxies=private`；模拟上游 HTTPS、内层代理报告 `http` 时，同源管理注册请求越过同源检查（测试请求故意使用无效 OPAQUE 数据，随后返回 400），跨域 `Origin` 仍返回 `SESSION_ORIGIN_REJECTED` 403。临时容器、镜像和源码目录已清理。
- 主分支 [CI 42329226590](https://github.com/602star/zichan/actions/runs/42329226590) 的五项作业全部通过，包含 Windows 质量与完整覆盖率、账户浏览器流程、Docker 容器和桌面 Rust 检查。

## 2026-11-06 — 调整慢速 Windows CI 的两处测试等待

- 核对 v0.5.5 发布流水线原始日志：第一次质量作业中，数据库 ANALYZE 集成测试明确触发 Vitest 的 60 秒超时；第二次质量作业中，启动器测试在服务约 8 秒后才就绪时提前结束了约 3 秒的固定轮询。第三次重跑均通过，说明这两次是测试等待边界触发，但日志不能证明 ANALYZE 测试内部究竟慢在哪一步。
- 仅将 ANALYZE 集成测试的总时限增至 120 秒；启动器就绪轮询改用实际经过时间判断，真实构建服务允许 30 秒，普通轻量夹具仍限 5 秒，单次请求限 2 秒并在失败时显示 URL 与时限。v0.5.5 已发布标签和产物不变。
- 验证：本机启动器 10 项、定向资源 API 6 项、lint、类型检查通过；主分支 [CI 42230763994](https://github.com/602star/zichan/actions/runs/42230763994) 的五项作业全部通过，包含 Windows 启动器与完整覆盖率测试。

## 2026-11-06 — v0.5.5 发布结果

- `v0.5.5` 标签指向 `e315e4c`。统一发布流水线 [42222241738](https://github.com/602star/zichan/actions/runs/42222241738) 最终成功；正式 [Release](https://github.com/602star/zichan/releases/tag/v0.5.5) 已公开，包含 Android APK、Windows 便携 ZIP、MSI、NSIS EXE、Linux DEB/AppImage、签名服务更新包和镜像摘要。镜像为 `ghcr.io/602star/zichan-sync@sha256:d557838ede913bc474cb7cca7403f3a37001baf9d4b7c2c9494bcdca50b703d8`。
- 首次质量作业在 Windows runner 的覆盖率套件中有一项 `admin-resources-api` 测试超过 60 秒；第二次仅重跑失败作业时，启动器烟雾测试的 3 秒就绪轮询早于服务约 8 秒的实际启动时间结束。第三次重跑质量作业全部通过，其他 CI、构建、安装器烟雾和最终资产校验均通过。标签未移动；这两处测试等待对慢速 runner 较敏感，后续应单独调整。

## 2026-11-06 — 准备 v0.5.5 统一发布

- 将 npm 工作区、锁文件、Tauri、安装标记和发布说明统一到 0.5.5。此版包含根路径用户端、Linux Docker 首次安装入口与通用稳定版本回滚列表；服务器 schema 27、本地账本 schema 127、同步协议 v3 不变。
- 本机 `npm run ci` 全部通过：发布脚本测试、服务端与 Web 构建、lint、类型检查及覆盖率套件；覆盖率套件为 232 个测试文件、1475 项通过、1 项跳过。正式发布产物与镜像仍由版本标签的统一 Actions 流水线构建和验收。

## 2026-11-06 — 更新面板移除过时的 0.3.x 限制

- 服务端自更新仅按正式三段版本号、较新版本、最新签名发布及相同数据 schema 判断，没有固定次版本上限。管理后台此前把回滚列表筛选硬编码为 `0.3.x`，导致 `0.5.x` 的已安装历史版本不可选；现改为通用版本比较，并修正更新说明。
- 验证：Web 定向版本比较测试 2 项与 `npm run typecheck -w @zichan/web` 通过。

## 2026-11-06 — Linux Docker 首次安装入口

- 将生产 Compose 放到仓库根目录 `compose.prod.yml`，部署脚本统一引用该路径；README 和生产部署文档增加可直接复制的 Linux 首次安装命令。
- 新增 `scripts/production/install-docker.sh`：从指定 Release 读取不可变镜像摘要，拒绝已有服务器状态，再调用现有验签、目录与健康检查部署流程。已有 1Panel 或生产节点仍按原挂载目录迁移，不走首次安装。
- 验证：v0.5.4 Release 的摘要文件可下载且格式有效；Linux 测试机 `192.168.2.167` 对新增脚本执行 Bash 语法检查，对根目录生产 Compose 执行 `docker compose config --quiet` 均通过。未在测试机启动或替换业务容器。

## 2026-11-06 — Web 记账入口统一到根路径

- 本地浏览器复现：已安装在 `/` 的 Service Worker 可把缓存的旧首页交给 `/app/`，旧首页的相对脚本地址会落到 `/app/assets/*` 并返回 404，形成空白页，而根路径正常。当前构建在新浏览器的回环和局域网 IP 地址下均可打开两个路径，说明问题与旧缓存有关。
- 记账应用以站点根路径（或 `BASE_PATH/`）为唯一入口；旧 `/app/` 对 GET/HEAD 返回不缓存的 302 并保留查询参数，`/app/*` 资源路径不再公开。根路径 Service Worker 放行旧入口导航，并在根页面加载时注销旧 `/app/` Worker，使浏览器能收到跳转。管理后台、联邦登录、启动日志和文档均改用根路径；保留旧同步地址的 `/app/` 解析兼容。
- 验证：`npm run build:server`、服务端相关 26 项测试、Web 同步地址相关 16 项测试、启动脚本 10 项测试、ESLint、完整账户浏览器套件 89 项均通过。补上旧 Worker 注销后，再次构建 Web 并运行离线浏览器 4 项及普通浏览器首次使用 1 项，均通过。已发布的 v0.5.4 镜像不会因主分支修改而自动变化。

## 2026-11-06 — 生产宿主机目录改为 /opt/zichan

- 将生产 Compose 及部署、验收脚本的默认状态、备份、运行目录从 `/srv/zichan` 改为 `/opt/zichan`；保留 `ZICHAN_STATE_DIR`、`ZICHAN_BACKUP_DIR`、`ZICHAN_RUNTIME_DIR` 显式覆盖，供已有节点继续使用旧路径。开发 Compose 的命名卷不变。
- 生产部署文档增加开发/生产配置对照和旧目录迁移提醒，同步更新自更新及升级文档的示例路径。此改动不移动服务器现有数据，也不修改 1Panel 中已创建容器的挂载。
- 验证：检查生产 Compose 和脚本的三个默认路径一致，`git diff --check` 通过；当前 Windows 主机未安装 Docker CLI，未在此主机执行 `docker compose config` 或改动运行中的容器。

## 2026-11-06 — GitHub 账户流程测试等待登录恢复

- v0.5.4 标签的首轮发布流水线中，账户流程 Playwright 的多服务器用例在刷新后只等待主界面 5 秒。失败 trace 显示 `login/finish` 成功但耗时约 4.8 秒，随后 `/api/auth/me` 成功又耗时约 4.4 秒；页面仍显示“处理中…”时测试便判失败，其余 87 项账户用例和另外四项 CI 作业通过。第二轮重跑的失败位于另一项手机首次建账用例：点击“开始记账”后，账本仍在创建，测试同样在 5 秒后判断引导区未出现。
- 将多服务器用例等待主界面的时限设为 30 秒，手机首次建账引导也等待 30 秒；账户套件的通用断言时限增至 15 秒，以覆盖受共享 runner 负载影响的异步操作。本机多服务器定向重复运行 3 次通过，完整账户套件 88 项通过。v0.5.4 标签不移动，测试稳定性修正作为后续主分支提交；标签发布流水线第 3 次运行全部通过，包含 5 项检查、Docker、Windows 便携版与 MSI/NSIS 冒烟、Android、Linux、同步更新签名和最终发布。

## 2026-11-06 — v0.5.4 Docker 代理默认值

- 对照 Immich 的代理实现后，v0.5.4 同步服务 Docker 镜像默认设置 `TRUSTED_PROXIES=private`，涵盖 Docker 常见私有网段；1Panel 的宿主机端口映射若让容器看到网桥对端，服务现可按代理提供的 `X-Forwarded-Proto: https` 判断管理页请求。生产 Compose 使用宿主机网络，继续覆盖为精确的 `127.0.0.1`。信任私有网段意味着这些网段内的直连者也能提供代理头，部署时须限制后端端口；可在容器环境变量中改为实际代理 IP/CIDR。
- Docker 宿主机端口映射也会让无反向代理的内网 HTTP 直连显示为网桥对端，故显式允许 HTTP 且代理协议头缺失时按直连 HTTP 处理；严格 HTTPS 模式仍拒绝。补充私有网桥代理、内网直连、跨域 `Origin`、重复代理协议和公网对端伪造头的测试。
- 验证：本机版本一致性检查、服务端类型检查、`browser-session.test.ts` 8 项、管理员注册集成用例和 `npm run build:server` 通过。Linux 测试机 `192.168.2.167` 对最终源码执行完整 `npm run ci` 与同步服务 Docker 构建，退出码均为 0；测试镜像环境和启动日志均显示 `TRUSTED_PROXIES=private`，容器健康接口返回 200。使用有效 OPAQUE 注册请求模拟 HTTPS 代理、内网 HTTP 直连和跨域访问，分别得到 200、200 和 `SESSION_ORIGIN_REJECTED` 403。GitHub v0.5.4 第 3 次流水线全部通过，公开 Release 包含 Android APK、Windows 便携版、NSIS EXE、MSI、Linux DEB/AppImage 和镜像摘要 `ghcr.io/602star/zichan-sync@sha256:5971060df0aa34e33ab4106f2c02a1bf9b3d93e7594584ce2b6b9254cbefee23`。

## 2026-11-06 — 1Panel Docker 网桥下的浏览器同源判断

- 用户提供的 1Panel OpenResty 规则已设置 `Host $host` 与 `X-Forwarded-Proto $scheme`，代理目标是 `127.0.0.1:34567`，而 Zichan 镜像内监听 `8787`。宿主机端口映射后，业务容器看到的代理对端未必是 `127.0.0.1`；v0.5.3 只信任配置中的代理 IP 来推断浏览器协议，因而 HTTPS 管理页可能被误判为 HTTP 并返回 `SESSION_ORIGIN_REJECTED`。
- 在显式允许 HTTP 的部署模式下，浏览器请求现从浏览器 `Origin` 与代理保留的 `Host` 做严格匹配，匹配后才发浏览器 Cookie；不信任未经验证的 `X-Forwarded-Proto`，跨域来源和改写 Host 仍被拒绝。`ALLOW_INSECURE_HTTP=0` 的代理传输要求保持不变。v0.5.3 镜像尚无此修复，当前实例须将实际网桥对端配置为可信代理或使用生产 Compose 的宿主机网络。
- 验证：Windows 本机 `browser-session.test.ts` 7 项、模拟宿主机到网桥代理的管理员注册 API 用例、服务端 TypeScript 类型检查、`npm run build:server`、管理页首次创建所有者 Playwright 用例和 `npm run release:check` 通过。Linux 测试机 `192.168.2.167` 在隔离目录对相同源码归档执行 `npm ci`、上述两项定向 Vitest、`npm run build:server`、`npm run release:check`、完整 `npm run ci` 和同步服务 `docker build`，均以退出码 0 通过。同步服务器全套 Vitest 在 Windows 本机数分钟未输出结果，已中止；完整 CI 已由 Linux 测试机验证。

## 2026-11-06 — 管理员首次初始化输入与 HTTPS 代理提示

- v0.5.3 管理员首次初始化时，网页允许输入含 `@` 的邮箱式用户名，服务端按账号规则拒绝并返回笼统的 `invalid registration fields`。管理页现在提交前按服务端规则验证用户名，明确提示只允许中文、字母、数字或 `_ . -`；HTML 最短长度同步为 2。`npm run build:server` 与 `admin.spec.mjs` 中的首次初始化浏览器用例通过。
- 1Panel 容器在 HTTPS 域名代理后仍显示 `trustedProxies=none` 时，服务忽略 `X-Forwarded-Proto` 并把请求视作 HTTP；浏览器的 HTTPS `Origin` 因此触发 `SESSION_ORIGIN_REJECTED`。部署文档补充 `TRUSTED_PROXIES` 应填实际代理 IP、保留原始 `Host` 和覆盖为单一 `X-Forwarded-Proto: https` 的要求；生产 Compose 增加 `ZICHAN_TRUSTED_PROXIES` 覆盖默认值。v0.5.3 已发布镜像需修改容器配置并重建；本次源码与文档修正不会改变已发布镜像。

## 2026-11-06 — v0.5.3 正式发布验收

- [标签发布流水线 42137939308](https://github.com/602star/zichan/actions/runs/42137939308) 第二次尝试全部通过；五项 CI、Windows 便携版与 MSI/NSIS 安装卸载验收、Linux DEB/AppImage、Android ARM64 APK、签名同步更新包、GHCR 镜像和最终发布汇总均成功。[公开 Release v0.5.3](https://github.com/602star/zichan/releases/tag/v0.5.3) 含 17 个资产，标签剥离后的提交为 `444322ea957e58ba2f84ebb827397310cd872e9a`，镜像摘要为 `sha256:14362795a3fae5f0af121a40400a305f6e9225fecf6d906639ad15aa0766c577`。
- 首次账户浏览器作业 88 项中有 1 项失败：首次建账按钮仍显示“正在创建…”，测试却在默认 5 秒后要求新手引导出现；原标签重跑后全部通过。随后把共享测试辅助函数的等待上限调至 30 秒，本机定向 `mobile-layout.spec.mjs` 通过。该测试修复位于标签之后的提交，不改变已发布的产品构件。
- 本机匿名查询 GHCR 拉取令牌收到 `UNAUTHORIZED`，无法确认镜像可匿名拉取；镜像摘要已由发布流水线生成并验证。1Panel 若遇到认证拒绝，仍需使用具备 `read:packages` 的凭据或在 GitHub 包设置中核实可见性。

## 2026-11-06 — 准备 v0.5.3 发布

- 将根工作区、全部 npm 工作区、锁文件、Tauri 配置、Rust 包与 Windows 安装模式标记统一升至 0.5.3，并补充本版生产容器局域网 HTTP 直连的发布说明。
- 本机 `npm run ci` 全部通过：发布一致性、开发脚本和发布工具测试、服务端与 Web 构建、Lint、类型检查，以及 231 个测试文件中的 1,470 项通过、1 项按平台跳过。正式产物以 `v0.5.3` 标签流水线为准。

## 2026-11-06 — 生产镜像支持局域网 HTTP 直连

- 用户在 1Panel 中直接部署 v0.5.2 镜像时，生产 Compose 原先固定 `HOST=127.0.0.1` 与 `ALLOW_INSECURE_HTTP=0`，远端内网 HTTP 注册返回 426。生产 Compose 现默认监听 `0.0.0.0:8787` 并允许 HTTP；下一版镜像也默认允许 HTTP。可通过 `ZICHAN_HOST=127.0.0.1` 和 `ZICHAN_ALLOW_INSECURE_HTTP=0` 恢复原有 HTTPS 代理模式。v0.5.2 已发布镜像不变，现有 1Panel 容器需显式设置容器环境变量并重建。
- `0.0.0.0` 同时覆盖公网网卡，HTTP 开关在服务端对所有来源生效；文档要求在局域网模式用主机防火墙限制 8787，公网模式仍使用 HTTPS。Linux 测试机 Docker Compose v5.7.0 解析默认配置为 `HOST=0.0.0.0`、`ALLOW_INSECURE_HTTP=1`，显式覆盖后为 `127.0.0.1`、`0`。本机 `browser-session.test.ts` 与 `server.test.ts` 共 30 项通过，`npm run release:check` 通过。

## 2026-11-06 — v0.5.2 发布流水线收尾

- 第三轮标签流水线的五项 CI 经重跑均通过，Windows MSI/NSIS 构建及两项安装验收、Linux、Android、同步服务更新包和镜像作业也通过；Windows 便携版因跳过重复门禁后未生成 `apps/web/dist/index.html` 而失败，发布作业因此未启动。便携版脚本在已有 CI 通过的路径上先运行 `build:server`（同时构建 API 与 Web），再执行 Tauri 打包。
- 浏览器同步副本的异步落库断言在 GitHub runner 上偶发触及 Playwright 默认 5 秒窗口；本机延长等待后又复现源端哈希更新、测试却持有旧期望值的问题。现在轮询时同时读取两端当前提交哈希并比较，相关等待为 20 秒。GitHub 工作流的 Node 20 Action 升至使用 Node 24 的主版本，并将浮动的 `ubuntu-latest` 固定为 Ubuntu 24.04，以消除重复的弃用警告和 Ubuntu 26 迁移提示。保留现有发布作业拆分，以便每个平台单独验收。
- 本机对全部工作流运行 Actionlint 通过；以标签发布的跳过门禁模式完整执行 Windows 便携版构建，生成可执行文件、ZIP 和 SHA-256 旁车文件（ZIP 摘要 `7757135f921655642a8f87c3eb05bc39317a07e5c516fe01811768a42dc8b448`）。`npm run release:check` 和 `npm run test:release`（35 项通过、1 项跳过）通过；浏览器副本定向测试通过。新标签发布验收待记录。
- 第四轮标签流水线 [42064292696](https://github.com/602star/zichan/actions/runs/42064292696) 的五项 CI（账户浏览器因管理登录耗时超过默认 5 秒而重跑一次）、Windows 便携 ZIP、MSI/NSIS 构建及两项安装验收、Linux、Android、同步更新包和 GHCR 镜像全部通过。最终 `publish` 在校验标签时失败：`checkout@v5` 把本地注释标签临时改为提交引用，随后未加 `--force` 的显式 `git fetch` 被 Git 拒绝覆盖。现在强制更新本地标签后仍核对其剥离后的提交 SHA 与 `GITHUB_SHA`，避免把错误标签发布。下载该轮六组发布构件后，核对 17 个文件名与所有 SHA-256 旁车均通过。管理后台登录的浏览器断言改为等待最多 30 秒，本机相关 3 项通过。
- 最终 [v0.5.2 发布运行 42075023833](https://github.com/602star/zichan/actions/runs/42075023833) 的五项 CI 首次全部通过；Windows 便携 ZIP、MSI/NSIS 构建与两项安装验收、Android、同步更新包及 GHCR 镜像通过。Linux runner 从 Azure Ubuntu 镜像下载 GTK/WebKit 依赖异常缓慢；取消时安装刚完成，重跑仅 Linux 作业后 DEB/AppImage 构建及安装生命周期验收通过，随后 `publish` 自动通过。公开 [Release v0.5.2](https://github.com/602star/zichan/releases/tag/v0.5.2) 含 17 个资产，MSI、NSIS `setup.exe`、便携 ZIP、DEB、AppImage 的 SHA-256 旁车与 GitHub 远端资产摘要一致；Android APK 的 `SHA256SUMS`、镜像摘要和未签名提示也核对通过，MSI、EXE、APK 的公开 HEAD 请求均为 200。最终 15 项作业成功，GitHub 检查注释数为 0。

## 2026-11-05 — v0.5.2 自动发布 Windows 安装版

- 将原本独立手动运行的 Windows 安装版验收工作流接入统一标签发布：构建 MSI 和 NSIS `setup.exe`，在隔离的 Windows runner 上分别完成安装、资源完整性、用户数据保留与卸载验收；汇总发布时核对两个安装包及旁车 SHA-256，再以 ASCII 文件名上传。手动运行保留为可选的发布前验收入口，正式发布不依赖人工触发。
- 构建脚本在标签发布的前置 CI 已通过时只重新构建服务端与 Web 资源，避免重复跑整套测试；手工运行脚本仍执行全部原有门禁。仓库没有受信任的 Windows 代码签名证书，也没有为免费开源签名服务准备 OSI 许可证；用户决定 v0.5.2 先发布明确标注的未签名 MSI/NSIS，后续正式签名需所有者完成身份/证书配置。
- 版本元数据更新到 0.5.2，服务器 schema 保持 27、本地账本 schema 保持 127、同步协议保持 v3。发布流程修复包括 v0.5.1 首次运行发现的 Cosign 身份和 Linux 构件目录问题。
- 本机 `npm run release:check` 通过、`npm run test:release` 为 35 项通过/1 项按平台跳过，Actionlint 检查两个发布工作流通过；提取的 0.5.2 Release 正文包含未签名提示。本机完成 MSI（SHA-256 `018b234d1966e8bab37d846137cef829d287a2df2ea4c799413f2bef18b66aa8`）与 NSIS `setup.exe`（`02b1cccade5bc9b2b45326b45367c169555d8dc148af5c9becb2a50b3b8ea956`）构建，脚本核对离线 WebView2、安装资源和摘要。GitHub Actions 手动预检 [42019938917](https://github.com/602star/zichan/actions/runs/42019938917) 的构建、MSI 安装卸载和 NSIS 安装卸载均通过；下载候选产物后再次核对目录、摘要和未签名状态。
- 首轮 v0.5.2 标签 CI 的覆盖率作业有 3 个集成测试在 GitHub runner 上触及 30/60 秒限时；重跑后只剩多节点同步测试再次触及 60 秒。相同提交在 Linux 测试机通过 1,471 项单元测试、65 项普通浏览器测试、88 项账号浏览器测试，Rust 检查与测试、DEB/AppImage 内容校验和 Docker 构建也通过；Linux 本地打包第一次因旧版 0.5.1 DEB 残留而校验失败，清理生成物后 0.5.2 校验通过。将这 3 项耗时集成测试的限时分别调到 120/180/90 秒，本机定向 15 项测试通过后重新运行标签 CI。
- 第二轮标签 CI 中上述三项通过，附件分块恢复测试又触及自身 30 秒限时，说明并发运行的服务器和 SQLite 集成用例在 GitHub runner 上有资源争用。将覆盖率作业在 CI 中调整为单 worker，本地开发仍为两个；附件分块恢复用例限时调到 90 秒。本机以 `CI=true` 运行完整覆盖率测试，231 个文件、1,470 项通过、1 项按平台跳过，耗时 458 秒。

## 2026-11-05 — 统一版本发布流水线与 CI 故障定位

- 首次 `v0.5.1` 标签发布中，GHCR 镜像成功构建并上传，Cosign 签名也成功，但本地验证预期身份写成调用方 `release.yml`，实际证书身份是被调用的 `sync-server-image.yml@refs/tags/v0.5.1`，因此该作业失败且 Release 发布被门禁阻止。已将镜像验证和生产部署允许身份改为实测证书主体；后续发布需在新标签上重新验收，不移动现有标签。
- 本次 Linux 构件 Artifact 下载后保留 `deb/` 与 `appimage/` 两层目录，汇总发布作业原先只查找顶层文件。现先把这两组构件展平再校验和上传；`v0.5.1` 标签中的旧工作流无法读取此修复，因此需对已生成构件逐项验签后完成首次发布。
- Windows 便携包构建前的全量 Web 测试在 GitHub runner 上有两个网络/SQLite 集成用例触及默认 5 秒限时，导致便携包未生成；两个用例的限时调整为 30 秒，以覆盖并发运行时的正常波动。首次标签中的用例限时不变，需要重跑旧作业或在本机从同一标签源码构建。
- 自动发布在最前面的 `checks` 作业已经运行完整 CI；Windows 便携包调用时现在传入门禁已通过标记，避免构建脚本重复执行全量测试。手工调用构建脚本仍执行原有门禁。
- `v0.5.1` 首次标签流水线的前置 5 项 CI、Android APK、Linux DEB/AppImage、签名服务更新包构建全部通过；GHCR 镜像按 `sha256:3ed6073f26ac4a186209b92d79691a01289b369eaa1a1f90d509734db8ad55f5` 推送并签名，后续验证因工作流身份预期错误失败。Windows 首轮因两个 5 秒测试超时未出包，定向重跑通过并上传 Actions 构件（ZIP 摘要 `5293307fda6cb74b79d129218aafeeff6cb02b2275257f53c5483fd86d3ace8d`）。首次 Release 采用此前本机在与标签相同的应用源码和版本元数据上生成且校验过的便携 ZIP，摘要为 `29a3ad07472ef5949f43f1d7db354d354dabfb156c2a3741feef92cbde06d336`；两份构件因构建环境不同字节不相同。
- Linux 测试机 `192.168.2.167` 在标签提交上通过 `npm run ci`（1,471 项）、浏览器 65 项、账号浏览器 88 项（补齐测试机缺失的 `python` 命令后定向复跑 1 项）、`cargo fmt --check`、`cargo check --locked`、`cargo test --locked`、Linux 桌面构建和 Docker 构建。
- 以 v0.5.1 不变标签手动补齐首次 Release：下载 Actions 产物，校验 Linux/Android 的 SHA-256 旁车文件、Android 更新清单与 APK、服务端签名更新包；本机便携 ZIP 校验后改用 ASCII 文件名。草稿上传的 13 个文件逐项比对 GitHub 远端名称、字节大小和 SHA-256，随后公开发布并设为 Latest；未登录的 HTTP 下载请求返回 200。后续标签使用主分支已修复的自动流水线。
- 后续 GitHub CI 覆盖率已通过；账号浏览器 320px 用例在重载后仍显示“正在加载账本”时触及默认 5 秒断言窗口，重载断言改为等待至 30 秒。Linux 全量浏览器 65 项中有 1 项在选中流水后异步查询刷新清空选择，导致“批量修改”按钮消失；刷新时现在只移除不在当前页的选中 ID，保留仍可见的选择。两项对应的本机定向 Playwright 测试和类型检查通过。
- 后续 GitHub 手动 CI 的覆盖率套件 1,470 项通过、1 项双节点就绪测试在 Windows 并行负载下触及原有 20 秒限时；本机该用例覆盖率运行约 6 秒，故将该网络与 SQLite 集成用例限时调整为 60 秒。OPAQUE 登录测试中的 `localhost` 可能在 IPv4 与 IPv6 间切换，而服务端登录状态绑定 IP；测试地址固定为 `127.0.0.1`，避免跨请求出现偶发 401。
- 公开仓库使用的 `windows-latest`、`ubuntu-latest` 等标准 GitHub runner 按 GitHub 文档免费且不限分钟；此前把未启动作业的通用“付款或支出上限”注释解释为公开仓库额度不足并不准确。仓库 API 只能确认作业在执行步骤前被账户级门禁拒绝，具体账户原因仍需在 GitHub Billing 页面核对。
- `ci.yml` 改为拉取请求、可复用调用及手动入口，普通推送不触发。`release.yml` 是唯一版本标签入口：完整 CI 通过后统一调用 Windows、Linux、Android、同步服务签名包和 GHCR 镜像构建；汇总验签、摘要及产物后才公开 Release，既有版本资产不覆盖。`production-release` 环境新增 `v*` 标签规则，保留 `main`。
- 生产 Android 签名 keystore 与更新清单 Ed25519 密钥已在本机被忽略的 `.runtime/release-keys/android/` 创建，并存入 GitHub `production-release` 环境 Secret；公钥固定在客户端。该本机目录需要另作受控备份。新版 Android 更新比较支持完整稳定版本号。仓库尚未配置可直接提供清单与 APK 的 HTTPS 静态更新源，故 Release 中的 APK 可手动安装，应用内更新仍待部署该源。
- GitHub Windows CI 日志显示，多标签浏览器测试的“保存”被未处理的草稿恢复提示禁用；测试现按界面流程处理提示。后台副本物理扫描的错误记录可能再次遇到 SQLite 锁而成为未处理拒绝，现收束该异常并在关闭服务器时等待任务执行完。Rust 临时 SQLite 文件在 Windows 被短暂占用时延长有限重试；管理后台全视口布局测试延长总时限。
- 本机 `actionlint`、`npm run typecheck`、`npm run test:release`（35 项通过、1 项跳过）、`npm run build:server`、定向服务端 40 项、两个失败的 Playwright 用例以及 Android 私钥/公钥与清单模拟校验通过；完整 GitHub 发布流水线仍须在下一个版本标签上验收。

## 2026-11-05 — 0.5.0 发布准备

- 将前期仅在本地提交的修复和依赖升级归入 0.5.0，统一 npm 工作区、锁文件、Tauri、Cargo、安装标记及发布说明版本。数据库和同步协议版本保持不变。
- 本地 `npm run release:check`、精确标签检查 `--tag v0.5.0`、`npm run test:release`（35 项通过、1 项按平台跳过）和 `npm run build:server` 通过。此前同一代码在 Linux 测试机完成完整 CI、浏览器套件、Docker 和桌面包验收；发布后的 GitHub Actions 结果另行核对。
- 提交 `48cba84` 推送至 `main`，并创建指向该提交的 `v0.5.0` 注解标签。[正式 Release](https://github.com/602star/zichan/releases/tag/v0.5.0) 已公开并成为 Latest；[签名同步服务发布作业](https://github.com/602star/zichan/actions/runs/41941531755)通过。从 Release 下载更新包后，以仓库固定公钥验证 Ed25519 签名及包 SHA-256 通过。
- 标签触发的 [Linux 桌面包](https://github.com/602star/zichan/actions/runs/41941090031)和 [Windows 便携包](https://github.com/602star/zichan/actions/runs/41941090153)作业通过。已将 DEB、AppImage、便携 ZIP 与各自 SHA-256 旁车上传至正式 Release；下载前核对三个包的 SHA-256 分别为 `93fda9e2a837cd7cc0780fb017f65f8e2a69ceabb45d1a1e839c57119f23d256`、`4ab3b14c8939f88e4e30027ea6efe26e36288885de6e57e78322eb3b739fcc5c`、`d919db7f44c16b57ae86374f28c8cb78dbd0b580d4e666415d156a43d4e5f68a`；GitHub 资产摘要一致。便携 ZIP 的发布下载名使用 ASCII，以免 GitHub 把中文文件名替换后与校验文件不符。
- 标签 [CI](https://github.com/602star/zichan/actions/runs/41941089895) 首轮的普通浏览器、同步服务容器与桌面 Rust 作业通过；覆盖率测试在 Windows runner 上有 1/1,471 项登录断言失败及两处后台扫描 SQLite 锁异常，账号浏览器套件 86/88 通过、两项超时。`main` 的并行 CI 也出现这些间歇失败，并有一项 Windows Rust 测试清理文件时遇到占用；标签 Rust 作业通过。重试失败作业时，GitHub 立即拒绝启动，注释为账户近期付款失败或 Actions 支出上限需提高。故不能宣称 GitHub 全套 CI 通过；前述 Linux 测试机完整 CI 和浏览器套件仍为通过状态。

## 2026-11-05 — Linux 测试机完整验收

- 在隔离 Ubuntu 24.04 测试机 `192.168.2.167` 以本地 Git bundle 检出提交 `e5018bc`，使用经 SHA-256 校验的 Node 26.13.0、Rust 1.99.1 和干净的 `npm ci`。最终提交的 `npm run ci` 全部通过：覆盖率 231/231 个文件、1,471/1,471 项测试通过；服务器/Web 构建、Lint、类型检查、发布检查及脚本测试均通过。根工作区依赖审计为 0 项；独立 ESLint 工具仍保留前述 10 项上游 `minimatch` 中危关联告警。
- 最终提交在 Linux Chromium 上，常规 Playwright E2E 65/65、账号与跨服务器 E2E 88/88 通过；`sql.js` 账本重开、刷新后持久化、双标签写入、离线缓存、跨服务器恢复及图标显示均包含在验证中。首次账号套件发现的 3 项等待/布局问题已修复，定向复测 3/3、完整套件复测 88/88 通过。
- 按 CI 镜像流程构建普通同步服务 Docker 镜像，核对独立运行包与 Web 资源、非 root 运行、健康/就绪、备份与校验、重启后服务器身份不变。桌面 Rust Debug/Release `cargo check`、格式检查及默认单测通过（20 项通过、1 项按设置跳过）；导出 schema 127 合同后，单独运行被跳过的 SQLCipher 合同测试通过。
- `npm run build:desktop:linux` 成功生成 DEB 与 AppImage，两包均核对 62 项服务资源及内置 Node 26.13.0；SHA-256 分别为 `5eca02e15de9af40e1356066c15357d2577f43a2a5c2aee4f1496fe3c4c831ea`、`700658b277fa579c4469355e6c1f1254fe283887e82cd28260bab48caccb6043`。隔离用户目录下的真实 DEB 安装、升级、卸载及 AppImage 启动测试通过，用户数据哨兵保留。未推送、打标签或发布，未接触生产数据；这些结果是测试机本地复现，并非新的 GitHub Actions 运行。

## 2026-11-04 — Web 图标与浏览器数据库依赖升级

- `lucide-react` 升至 1.68.0、`simple-icons` 升至 16.36.0、`sql.js` 升至 1.15.2，更新 Web 工作区最低依赖声明和根锁文件。`sql.js` 新版的 `Database.export()` 使用 SQLite backup API，并要求写事务提交后导出；现有驱动在根事务提交后持久化。扩展驱动测试，核对提交快照可重新打开且原连接可继续写入和再次导出。
- Web 工作区的 `test` 脚本直接调用 Vitest，但此前没有声明 Vitest 开发依赖，干净安装后定向 CI 命令会找不到可执行文件；现补齐 `vitest@5.1.0`。本机定向 `sqljs-driver` 测试 8/8、`npm run ci` 通过，覆盖率 231 个文件、1,470 项通过、1 项平台跳过；服务器与 Web 构建、Lint、类型检查均通过。
- Linux 测试机初次完整 CI 的 231 个测试文件中有 1 个失败：浏览器任务锁测试用固定 20 毫秒等待 IndexedDB 锁，机器负载下回调尚未开始；断言失败后首个任务未释放，使下一项连带超时。改为等待明确的锁取得信号，并在断言异常时释放。修复后 Linux 定向锁与 `sql.js` 测试 11/11 通过。
- 第二轮 Linux 完整 `npm run ci` 通过：231 个文件、1,471 项测试全部通过；常规 Chromium E2E 65/65 通过。账号 E2E 初次运行发现第二设备恢复账本超过默认 5 秒等待，以及 Linux 字体下窄屏预设卡片中文断行、环形图金额行高少 1 像素。分别延长恢复等待、让 460px 以下预设卡片单列显示，并增大金额行高；最终复测结果见上方 Linux 验收记录。

## 2026-11-04 — Node 26 LTS 与开发工具链升级

- 发布 Node 从 22.23.3 升至 26.13.0 LTS，根工作区与同步服务最低要求同步调整；Windows 本机 Scoop Node 也更新到 26.13.0。两个同步服务 Dockerfile 改用经 OCI 摘要固定的 `node:26-alpine`，核对镜像配置为 `NODE_VERSION=26.13.0`。Linux 桌面构建补装 Node 26 所需的 `libatomic1`。
- 升级 Vite 8、React 插件 6、Vitest/覆盖率 5、ESLint 10、Playwright 1.64、esbuild 0.28、Tauri CLI 2.12 及对应锁文件；`systeminformation` 升至 5.33.19，避开 Windows `services()` 命令注入受影响版本。TypeScript 升至 6.0.3，仍在当前 `typescript-eslint` 的 `>=4.8.4 <6.1.0` 支持范围内；core/db 显式声明 DOM 类型，适配 TypeScript 6 的默认类型行为。本机 Rust stable 更新到 1.99.1，仓库 Rust 最低声明不变。
- Node 26.13.0 下 `npm run release:check`、`npm run test:release`（35 通过、1 项 Linux 专用跳过）、`npm run build:server`、`npm run typecheck`、`npm run lint`、`npm run test:scripts`（10 通过）及 `npm run test:coverage`（231 个文件、1,470 项通过、1 项平台跳过）均通过。根工作区、覆盖率与 E2E 工具的 `npm audit` 为零；ESLint 独立工具仍有 10 项中危关联告警，根因是其上游直接要求 `minimatch` 10，当前修复版在 11 系列；本地 ESLint 仅使用固定仓库文件模式，未强制覆盖上游主版本范围。
- Windows 本机升级 Rust stable 后，`cargo fmt --check` 和 `cargo check --locked` 通过。`cargo test --locked` 首次运行发现两个并行测试复用了 Windows 时钟同一时间戳创建的临时目录；测试夹具加递增编号后重跑，24 项通过、1 项按原设置跳过。
- Playwright 1.64 的 Chromium 常规浏览器套件 65/65、账号套件 88/88 通过。新版 npm 的依赖布局不再把 Web 的 Vite 放在根 `node_modules`，开发启动器与两处 E2E 脚本改为从 Web 工作区解析 CLI。桌面资源准备脚本补声明直接使用的 `esbuild`；服务端与桌面打包目标改为 Node 26，开发启动预检及 Windows 命令脚本的最低版本检查同步调整。
- 补齐直接依赖与 Node 26 打包目标后重跑 `npm ci`、`npm run test:scripts`（10/10）、`npm run typecheck`、`npm run lint` 和 `npm run test:coverage`（231 个文件、1,470 项通过、1 项跳过），均通过。Windows 启动脚本预检确认 Node 26.13.0；桌面资源内置 Node 与安装清单也均为 26.13.0，内置服务端 bundle 通过 `node --check`。
- `npm run build:desktop:binary` 在 Rust 1.99.1、Tauri CLI 2.12.4 下生成 Windows Release 二进制 `zichan.exe`（20,712,960 字节）；原生 libsodium/OpenSSL 链接提示缺少 PDB 调试信息和默认库冲突警告，构建退出码为 0。当前 Windows 本机没有 Docker，因此两份 Node 26 Alpine Dockerfile 未在本机实际构建；Linux 桌面 CI 的 `libatomic1` 变更仍待 CI 环境验证。
- 复核 `typescript-eslint@8.72.1` 的 TypeScript 范围为 `>=4.8.4 <6.1.0`，因此将 TypeScript 从 5.9.3 补升至 6.0.3，而不是停在 5.9。适配其默认类型行为后，`npm run typecheck`、`npm run lint`、`npm run build:server`、`npm run release:check`、完整覆盖率测试（231 个文件、1,470 项通过、1 项跳过）及 Windows 桌面 Release 二进制构建再次通过。独立 ESLint 工具已是当前最新版；10 项中危审计记录来自同一个 `minimatch@10.2.6` 问题沿依赖链展开，上游 ESLint、`@eslint/config-array`、`@typescript-eslint/typescript-estree` 仍声明 `minimatch` 10，修复版从 11.0.1 开始。

## 2026-11-04 — CI 失败定位与隔离 Linux 验收

- GitHub CI 的 Rust 格式检查失败来自桌面 `system-share` 插件两个源文件；已按 rustfmt 整理。Linux 桌面发行包能构建，但普通发行配置没有 updater 公钥，启动时仍无条件注册插件，导致 `invalid type: null, expected struct Config`；现按最终合并配置注册 updater，未配置的构建在设置页明确显示更新不可用。
- 覆盖率检查中的扫描检查点测试会创建 2,500 个附件对象；测试夹具从每项独立提交改为单事务写入。跨服务器浏览器用例在 CI 的主界面恰好于默认 5 秒等待结束时出现，延长对应等待。同步轮次报告的客户端 ID 是 26 位，而服务端只接受 36 位 UUID，导致重复 HTTP 400；现同时接受两种已有格式并增加接口测试。
- 隔离 Linux 浏览器测试在编译负载下复现了同站会话刷新竞态：页面重载取消正在进行的刷新请求，但服务端已轮换 Cookie，下一次刷新收到 401。Cookie 模式的刷新请求现使用浏览器 `keepalive`，并放宽两处主界面等待；Token 模式仍维持原请求行为。
- 本机最终源码验证：`npm run test:coverage` 通过 231 个文件、1,470 项测试（1 项跳过）；`npm run typecheck`、`npm run lint`、`npm run build:server`、Rust `cargo check`/`cargo test`/格式检查均通过。账号浏览器完整套件 88/88 通过；会话改动重建后，相关 4 项定向用例再次通过。
- 测试机 `192.168.2.167`（Ubuntu 24.04，Node 22.23.3）上，扫描检查点与新轮次 ID 接口测试通过；重建后的 Chromium 相关账号用例重复三轮共 12/12 通过，另在桌面构建负载下重复 HTTP 503 离线恢复 2/2 通过。首次 Linux 桌面 DEB/AppImage 构建与资源校验通过，真实安装、升级、卸载及两种包启动保留了用户数据哨兵。
- 最终源码在同一测试机重新构建 DEB 与 AppImage，两包均校验 56 项服务资源和内置 Node；第二次包生命周期验收再次通过。此脚本在缺少历史包时将当前 DEB 的版本字段改为 `0.0.0` 来演练包管理器升级，不代表真实跨应用版本迁移。GitHub Actions 的 Ubuntu 22.04 作业仍需以后推送才能验证；本次仅在本地提交，不推送、打标签或发布，也未接触生产数据。
- 对照 GitHub CI 使用的 Node 22.23.3，在 Windows 本机执行 `npm run ci` 成功：覆盖率 231 个文件、1,470 项通过，1 项 Linux 专用进程锁用例按平台跳过；该锁用例在 Linux 测试机单独运行 2/2 通过。Windows `test:release` 为 35 项通过、1 项 Linux 专用启动器用例跳过，Linux 发行构建已执行该用例；Rust release check、被标记为 ignored 的 SQLCipher schema 合同测试也通过。Linux 测试机按 CI Dockerfile 构建镜像，并验证非 root 启动、健康/就绪、备份校验及重启后身份不变。
- 用 Node 22 和 Playwright 自带 Headless Shell 跑账号浏览器套件 88/88 通过。常规浏览器套件首次运行发现分类浮层在向上弹出后内容变高的短暂间隔超出视口，原有即时边界断言在 CI 浏览器中连续失败；改为固定向上弹出浮层的底边，让内容增长时向上扩展。失败用例重复 5/5 通过，完整常规浏览器套件复跑 65/65 通过。最终改动后 Node 22 的 `npm run ci` 再次通过，覆盖率仍为 231 个文件、1,470 项通过、1 项平台跳过。完整 Chromium 安装在本机解压时停滞，Headless Shell 安装成功并承担上述浏览器验收；远端此前已成功执行相同的完整安装步骤。本地结果不等于新的 GitHub CI 结果，当前提交尚未推送。

## 2026-11-03 — 生产镜像内置私有 Release 只读凭据

- 按部署决策将更新签名公钥固定在生产镜像，并将仅能读取 `602star/zichan` 的细粒度 Token 由仓库 Actions Secret `ZICHAN_RELEASE_READ_TOKEN` 在 Docker BuildKit 构建时注入最终镜像；源码和 Dockerfile 不包含 Token 内容。生产 Compose 不再挂载宿主机的 Token 或公钥文件，部署预检改为确认镜像内文件可读。用户已明确接受镜像读取者可离线提取该 Token 的后果；镜像保持私有，撤销或轮换 Token 后须重新构建并部署基础镜像。
- 隔离 Linux 测试机从当前代码构建含凭据镜像 `zichan-sync:embedded-token-e2e`，镜像内 `/keys/github-token` 为 UID 1000、模式 `0600`，固定公钥 SHA-256 为 `c19dc8e44eb08e241de4a92c0c4fbadb5688a0172ac5f6baa924a11335d37f0a`。容器自身从 GitHub API 读取到私有正式 Release `v0.4.1` 和 `v0.4.0`，未使用宿主机 Token 挂载；不带 Secret 的普通 CI 镜像也成功构建。提交 `77d3ebe` 的[正式候选镜像作业](https://github.com/602star/zichan/actions/runs/41617975139)通过全套门禁、构建、推送及 Cosign 验证，摘要为 `sha256:49be4ac9322364be984584d25f2c1342a00f5f442412d633f56e3227567a3bf0`。尚无生产主机，因此该摘要未在生产部署。
- 另用 0.4.0 标签源码及新的 Dockerfile 构建内置 Token 和公钥的隔离基线镜像，容器只有 `/state`、`/app/runtime`、`/backups` 三个数据挂载，无凭据挂载。在回环端口 `18793` 建立测试所有者、账本提交和加密附件后，管理 API 直接从私有 Releases 升到 0.4.1，任务 `4d82aaf2-0d3b-4b56-8d75-695ba965379f` 成功。预更新备份独立校验 9 个文件且数据库 `ok`，节点身份和三份密钥不变；账号、提交和附件解密通过。保留数据目录重建容器后仍运行 0.4.1，业务读取再次通过。构建时在测试机 `/dev/shm` 暂存的 Token 文件已删除。

## 2026-11-03 — 私有 Releases 直连升级验收与生产灾备盘点

- GitHub 新建 `zichan-production-release-read` 细粒度 PAT，范围仅 `602star/zichan`，Contents 只读及 GitHub 必需的 Metadata 只读，没有账户权限。本机密钥文件在仓库外，测试机凭据文件由容器 UID 1000 拥有、模式 `0600`，只读挂载到独立测试容器。GitHub 页面显示该 Token 无到期日，后续生产运维需明确轮换策略。
- 在 `192.168.2.117` 的 `/opt/zichan-private-release-e2e-20261103` 新建隔离实例，以 0.4.0 生产 Dockerfile 镜像、独立状态/运行/备份目录和回环端口 `18792` 启动；创建测试所有者、账本提交和 AES-GCM 加密附件。更新源只配置 `UPDATE_GITHUB_REPO=602star/zichan` 与只读 Token 文件，没有挂载本地 feed。所有者管理 API 从私有 Releases 直接检查、下载并安装签名的 0.4.1 包，任务 `6c6ed1b6-fde2-442f-a6c4-a0e52d2e50cf` 成功，schema 保持 27。预更新备份 `/backups/pre-update-6c6ed1b6-fde2-442f-a6c4-a0e52d2e50cf` 独立 `verify-backup` 通过（9 个文件、数据库 `ok`）；`server-id` 与三份密钥文件同备份一致，账号登录、提交读取和附件解密通过。保留状态/运行/备份目录重建 0.4.0 基础镜像容器后，仍运行 0.4.1，业务读取再次通过。此项**私有 Releases 容器直连升级验收通过**。
- 测试机无 `/srv/zichan` 生产目录；查到的 `/srv/zichan-test/restic` 与两套 `/opt/zichan-*-e2e-20261103/backups` 都是同机测试数据。用户确认当前没有真实生产数据及第二台空白恢复主机；**真实生产数据和异机恢复目前不具备验收条件**，不能把同机测试结果标记为通过，也没有接触运行中的生产数据。

## 2026-11-03 — v0.4.0 → v0.4.1 私有签名发布与 Linux 实测

- 已推送 `main` 及 `v0.4.0`、`v0.4.1` 标签；两版均由 `production-release` Environment 签名作业发布正式私有 GitHub Release，均含 `latest.json`、版本清单和完整更新包。发布作业分别成功：[v0.4.0](https://github.com/602star/zichan/actions/runs/41584818987)、[v0.4.1](https://github.com/602star/zichan/actions/runs/41585733860)。两版资产下载后以固定公钥验证 Ed25519 签名和包 SHA-256 通过。v0.4.0 的生产候选镜像构建及 Cosign 验证作业也通过，摘要为 `sha256:b1d777d0704f8e1691b32ae34613372fcfd3862778bc6396e73f7cece1f842b6`。
- 在 `192.168.2.117` 的 `/opt/zichan-release-e2e-20261103` 独立目录与 `127.0.0.1:18791` 端口，用 `v0.4.0` 标签源码构建同一生产 Dockerfile。基线 `/api/health` 为 0.4.0、`/api/ready` 为 schema 27；创建专用所有者账号、账本提交和 AES-GCM 加密附件。测试机公钥哈希与发布环境变量一致；从已发布私有 Release 下载并复制签名资产到只读更新目录后，服务端验证 0.4.0 清单为当前版本。
- 在 0.4.1 正式发布后，将测试目录的 `latest.json` 原子切换到已验签的 0.4.1 清单，从所有者管理 API 发起更新。任务 `93b2fa45-f18f-42c4-9798-782abdac1316` 成功切换到 0.4.1；停服前完整备份 `/backups/pre-update-93b2fa45-f18f-42c4-9798-782abdac1316` 再次独立执行 `verify-backup` 通过，校验 9 个文件且数据库结果为 `ok`。更新后所有者可重新登录，账本提交仍可读取，加密附件读回并解密出原文；`server-id`、节点签名密钥、服务端密钥、托管密钥的哈希保持一致。保留状态、运行和备份目录重建 0.4.0 基础镜像容器后，仍运行 0.4.1，数据读取再次通过。
- 测试机尚未配置私有 GHCR 拉取凭据及仓库 Contents 只读 Token，因此本次用标签源码构建基础镜像、由已认证的本机下载私有 Release 资产再复制到只读目录；未验收容器直接读取私有 GitHub Releases 的认证路径。数据为隔离测试数据；真实生产数据恢复、异机 Restic 恢复及 RPO/RTO 尚未验收。

## 2026-11-03 — v0.4.0 发布门禁修复与 0.4.1 准备

- v0.4.0 的首次签名发布工作流在干净的 Ubuntu runner 上失败：服务端测试早于工作区构建，测试加载不到 `@zichan/core` 和 `@zichan/db` 的 `dist` 文件；签名作业未运行，未创建 Release。候选镜像工作流按先构建后测试的顺序通过。
- 调整签名工作流为先 `npm run build:server`，后运行服务端测试，再制作未签名候选包。v0.4.0 标签不改写；修复从 `main` 的工作流定义重新调度，构建作业仍检出 v0.4.0 标签并校验提交来源。
- 0.4.1 元数据已统一升版，服务器 schema 与同步协议未改；本机 `npm run release:check` 通过。

## 2026-11-03 — 0.4.0 签名自更新发布准备

- 统一工作区、Cargo、Tauri 与安装标记版本为 0.4.0；服务端更新器、启动器、私有 Release 选择、签名和验证脚本改为识别稳定版本号，使 0.4.0 可作为 0.4.1 的升级基线。服务器 schema 与同步协议不变。
- 补充跨次版本比较与私有 Release 选择测试，并将 Linux 启动器集成测试的基线改为 0.4.0 → 0.4.1。修复 Android 与桌面清单生成器在项目升至 0.4.0 后拒绝版本的检查。
- 本机 `npm run release:check`、`npm run typecheck`、`npm run build:server` 与 `npm run test:release` 通过（35 通过、1 项 Linux 专属跳过）；服务端完整测试和远端发布验收另行记录。

## 2026-11-03 — 生产同步服务器签名包自更新接入

- 将现有 Linux 自更新启动器加入生产镜像；生产 Compose 固定私有 GitHub Releases 更新源，以只读文件挂载 Token 和 Ed25519 公钥，运行版本目录独立持久化。保留镜像内维护入口供现有备份恢复脚本使用。
- 启动器在旧服务退出后、目标版启动前，使用旧版维护入口创建并验证完整备份；任务中断后重新验证已有备份。备份失败切回原版，健康验收失败仍按现有逻辑切回原版。部署预检增加运行目录、凭据可读性和节点签名密钥连续性检查。
- 增加 Actions 的两阶段候选构建与签名发布工作流，签名私钥仅在签名作业中注入，GitHub Release 包含签名清单和完整包。新增签名与备份关口测试；本机尚无 Docker/WSL 和生产备份，真实跨版本与异机恢复验收仍需外部环境。
- 在 GitHub 私有仓库创建 `production-release` Environment，限定 `main` 分支，录入 `ZICHAN_UPDATE_SIGNING_KEY_PEM` Secret 与对应公钥 SHA-256 Variable；Ed25519 私钥保留在本机仓库外，公私钥本地验签通过。GitHub 页面提示该私有仓库套餐不会强制执行标签规则集，工作流因此增加构建与签名前的标签提交一致性核对；尚未创建私有 Release 或将公钥、只读 Token 安装到生产主机。
- 本机验证：改动前全工作区 `npm test` 通过；改动后 `npm run release:check`、`npm run test:release`（35 通过、1 项 Linux 专属跳过）、`npm run build:server`、服务端类型检查、更新与真实服务器备份定向测试（10 项）、Actions `actionlint`、Shell `bash -n` 与 `git diff --check` 通过。用本机生成的临时 Ed25519 密钥完成实际 0.3.5 未签名包生成与签名烟测；临时私钥已删除。Linux CI 将运行启动器跨版本备份/切换测试和生产镜像重启数据保持检查。
- 添加隔离 Linux 主机的更新前后验收脚本，复核在线版本、持久身份、运行目录和更新前完整备份。账号、账本与附件业务读取、真实异机恢复仍需在用户指定的 Linux 环境执行。

## 2026-11-03 — 账本查询与快照加载修复

- 修正分类趋势的币种检查：只检查目标分类实际参与汇总的流水，其他分类和仅记余额记录不再造成误报；目标分类跨币种汇总仍拒绝。
- 月度汇总改为按报表日期分页读取，并在每页按交易 ID 配对拆分和退款分配，避免逐笔扫描整库关联项。新增跨 500 条分页边界的分角精度测试。
- 账户流水将转换分录缓存在当前 store 的账户/资产排序索引中，翻页按游标定位；本地业务写入立即失效，跨连接写入由操作日志末条 ID 检测。保持现有 schema 127、同步载荷及期末余额口径；测试覆盖跨页、币种日期筛选、更新失效与另一连接作废转换。
- 页面快照读取失败现在进入已有的错误恢复页；切换 store 或页面范围时不返回旧快照，同一账本刷新期间保留已显示内容。
- 验证：core 169 项、db 196 项、Web 701 项测试通过；工作区类型检查、lint 与 `git diff --check` 通过。

## 2026-11-02 — 0.3.5 精简生产服务端镜像与 Linux 验收

- 最终 Docker 镜像只复制运行所需的 `server.mjs`、`maintenance.mjs` 和 Web 构建产物，不再携带 TypeScript 编译产生的服务端 `.js`、声明文件与 source map；构建阶段和本地开发流程不变。
- 容器 CI 增加镜像文件清单检查，要求服务端只有两个打包入口、Web 首页存在，且 `/app` 下没有 TypeScript 文件或 source map。现有 CI 继续验证容器启动、健康端点与备份维护命令。
- 所有工作区、Tauri 和安装元数据统一升至 0.3.5；本机 `npm run release:check`、`npm run build:server`、服务端 `runtime.test.ts`（5 项）和 `git diff --check` 通过。
- 隔离 Linux 测试机实际构建 0.3.5 生产镜像：`/app/dist` 只有两个 `.mjs`，Web 首页存在，`/app` 下没有 TypeScript 文件或 source map；镜像大小 65,609,490 字节。独立容器的健康接口报告 0.3.5，服务端 source map 的 HTTP 请求为 404；原有 8787 实例保持就绪。
- 同机以独立 Compose 项目、卷和 127.0.0.1:18789 端口，从 0.3.4 基线实际安装临时 Ed25519 密钥签名的 0.3.5 更新包。升级后 `/api/ready` 正常，服务器身份不变，更新历史记录为成功；保留卷强制重建容器后仍运行 0.3.5。未推送代码、创建远程 Release 或操作生产实例。测试密钥和包只存于测试机隔离目录。

## 2026-11-02 — 新账本记账币种选项补齐

- 新账本初始化只创建基础币种，原有下拉框只读取已建资产，所以 CNY 新账本打开“更多信息”或“日常记账默认币种”设置时只能看到 CNY。日常收支、轻量快记及设置中的日常默认币种现列出常用预设，用户选择后才新增或重新启用对应资产定义，使用真实资产 ID；不生成余额或汇率。
- 390px 触控浏览器从仅有 CNY 的账本选择 USD、显示“美元”并保存 118 USD 的流水通过；设置中选 USD 后新记账表单也预填美元。Web 类型检查、构建及全套测试通过。

## 2026-11-02 — 手机记账分类与币种录入优化

- 触屏打开分类选择器时聚焦关闭按钮，避免搜索框自动唤起软键盘；用户点搜索框后仍可按名称筛选。桌面键盘流程保持原有搜索焦点。
- 日常收支表单把币种选择放入“更多信息”，金额旁持续显示当前币种名称；快记金额旁同步显示币种。新记录继续沿用设置页“日常记账默认币种”，已存记录的币种不变。
- 验证：Web 全套 Vitest 701 项、类型检查与生产构建通过；390px 触控浏览器用例验证分类初始焦点、金额旁币种及“更多信息”里的币种选择通过。浏览器用例不能模拟 Android/iOS 系统软键盘，真机弹出行为仍需端上核对。

## 2026-11-02 — 0.3.4 Linux 测试机跨版本验收

- 使用 Linux 测试机独立 `/opt/zichan-update-e2e-20261102` 目录、Compose 项目、卷和 127.0.0.1:18787 端口，不动原有 8787 实例。从本地 0.3.1、0.3.3 和 0.3.4 源码归档构建，发布包在测试机用临时 Ed25519 私钥签名；没有推送仓库或创建 GitHub Release。
- 在真实管理后台点击完成 Docker 0.3.1 → 0.3.3 → 0.3.4、0.3.4 → 0.3.1 回滚、0.3.1 → 0.3.4 再升级。下载/验证/重启状态、目标版本、`/api/ready`、服务器身份、所有者会话和 schema 27 均核对。保留卷强制重建容器后仍运行 0.3.4。旧 0.3.1 启动器没有历史日志，导致旧版回滚的一条历史可能停在中间状态；0.3.4 新增对旧启动器最终结果的幂等补记和单测。
- Linux 原生端在 Node 22、Rust 1.97、Tauri/WebKitGTK 环境中构建 0.3.3 和 0.3.4 `.deb` 与 AppImage；Rust 测试、57 项 Linux 包资源校验和签名校验通过。修复测试构建叠加配置没有 updater 公钥、AppImage 完成封装后二次签名与已有环境变量冲突两处真实构建失败，并增加发布一致性回归测试。
- 独立 Xvfb 会话中启动 0.3.3 AppImage，创建测试账本；使用独立 HTTPS 签名更新源和临时测试 CA。应用进程发现 0.3.4 后触发安装，AppImage 文件被替换且 SHA256 与发布资产一致；自动重启后原账本可解锁，应用显示 0.3.4、“已安装”记录和最新版本状态。虚拟显示器上 WebKit 画面不随 DOM 刷新，交互与状态核对由 WebKit 远程检查器在真实 AppImage 进程内完成，真实桌面视觉仍待复核。`.deb` 未运行系统包管理器安装流程；Windows/Android 未在此 Linux 测试机验收。
- 本批版本仅增加补丁号并修复验收发现的历史与构建问题；服务器 schema 27、本地账本 schema 127 与同步协议 v3 未变。测试密钥、CA、包和截图均在忽略的运行目录或测试机隔离目录，不入库。
- 最终本机门禁：`npm run release:check`、`npm run test:release`（33 项）、`npm run lint`、`npm run typecheck`、服务端 updater 定向 Vitest（5 项）和 `git diff --check` 均通过。Linux 包构建脚本已在测试机完整运行；Windows/Android 的实际安装不计入通过项。

## 2026-11-02 — 0.3.3 多端签名更新候选

- Linux/Docker 测试更新在既有 0.3.1/0.3.2 基础上支持私有 GitHub Releases 只读 Token 源、自动发现、已安装版本回滚、下载进度和持久历史。固定启动器的健康失败切回逻辑继续复用；新增独立私有 Releases Compose，不将 Token 交给 Web。
- Windows 安装版按 MSI/NSIS 标记选择签名安装器；便携版验签后解压到同级目录，由独立 PowerShell 助手保留 `data/` 并在新程序提前退出时恢复旧目录。Linux AppImage 走 Tauri updater，`.deb` 验签后由系统包管理器确认。Android 走 Ed25519 清单、SHA256 下载校验与系统 APK 安装界面；候选工作流改为稳定测试 keystore 签名，未配置时只输出未签名 APK。客户端面板保存最近 20 次本机更新尝试，重启后依据实际版本确认结果。
- 提供桌面与 Android 清单制作脚本、0.3.3 文档和跨版本测试步骤。客户端不包含私有 GitHub Token；更新资产由单独 HTTPS 服务提供。旧客户端需手动安装 0.3.3 后才能用下一补丁版演练应用内更新。
- 本机验证：`npm run release:check`、`npm run test:release`（32 项）、`npm run lint`、`npm run typecheck`、`cargo check --locked`、`cargo test --locked`（24 通过、1 项既有忽略）和服务端更新源定向测试通过。core 168、db 194、logger 7、Web 701、sync-server 395 项通过，服务端另有 1 项既有跳过。默认 Node 26 的全套运行曾使一个测试 worker 达到 4 GiB 堆上限；提高该测试进程堆上限至 8 GiB 后，服务器 84 个文件全部通过。Web 一条不允许 updater 插件的旧架构断言已按新设计修正。`npm run build:server` 成功；本地 0.3.3 签名发布包通过 Ed25519、SHA256、版本与 schema 解析，含 56 个文件。Windows 本机无 Docker、Linux 构建环境和 Android SDK/设备，未宣称这些平台的端到端升级已通过。
- 本批仅在本地工作区构建和提交；未推送 GitHub、创建远程 Release 或触碰生产部署。密钥与测试包位于忽略的运行目录。

## 2026-11-01 — 0.3.2 本地升级演练版本

- 在 0.3.1 自更新基线之后递增所有工作区、Tauri 与锁文件版本，用于制作可由 0.3.1 Linux 测试容器安装的 0.3.2 签名包。更新入口移到独立的「版本更新」设置分组。没有改变数据库 schema 或同步协议；未推送远端。
- 0.3.2 完整 `npm test` 通过：core 168、db 194、logger 7、sync-server 391（另有 1 项跳过）、web 701。发布版本一致性检查与服务端构建通过；本机仍无 Docker，因此未宣称 Linux 容器升级实测通过。
- 本地临时测试密钥制作的最终 0.3.2 发布包已通过签名、SHA256 和内容解析，识别为 schema 27、56 个文件。包与密钥只保留在忽略的 `.runtime/update-test/`，不进入 Git。

## 2026-11-01 — 0.3.1 Linux 测试机签名包自更新

- 根据现有 Node 单文件服务包和 Web 静态资源，增加 Ed25519 签名清单、完整包摘要与路径校验、0.3.x 补丁版本门禁，以及所有者后台“一键更新”入口。只有最近登录的所有者能触发安装。
- 新增独立的测试镜像与 Compose。固定启动器管理持久化版本卷、重启后的版本健康确认和启动失败回退；现有生产签名镜像 Compose 不改为容器内自更新。
- 本机无 Docker 命令，因此容器级测试留给 Linux 测试机；手册给出 0.3.1 启动、0.3.2 制包、校验、容器重建与篡改包拒绝的复现步骤。密钥和发布包不入库。
- 本地基线 `npm test` 全工作区通过；变更后签名包与管理员权限定向测试通过，`npm run lint`、`npm run typecheck -w @zichan/sync-server`、`npm run build:server` 与 `npm run release:check` 通过。用临时 Ed25519 测试密钥生成 0.3.1 包，实际解析结果为 schema 27、56 个文件；测试密钥和包保留在忽略的 `.runtime/` 下。

## 2026-09-29 — 重复启动复用已有服务

- 用户再次运行 Windows 启动脚本时，被 `server.pid` 预检查直接拒绝。确认 PID 31980 为本项目正常运行的 HTTP 子进程；根因是启动器先判断目录占用，未识别已由同一项目管理的服务。
- 启动器新增带令牌验证的本地状态接口，核对项目、实例身份、配置指纹及健康状态后复用现有服务。相同配置再次启动返回成功并显示访问地址，不重建、不创建重复进程；不同端口、路径或配置仍拒绝，并提示先停止再启动。未受管理的进程仍不会被自动结束。
- 同时双击时合并到已取得启动记录的实例；部分服务已运行时只启动缺少的组件。停止命令等待原启动器释放服务和记录后才返回，避免“刚停止又启动”的端口竞争。
- `npm run test:scripts` 10 项全部通过，新增重复启动、配置冲突、部分复用及同时双击验证。本机旧启动器已正常停止并换成新版；实跑 `scripts/windows/start-sync-server.cmd --no-build` 返回 0 和“已在运行”，HTTP 子进程 PID 前后均为 21844，8787 健康接口与 5173 开发入口均返回 200。
- 日志 `.runtime/launcher-reuse-*.log` 为本机产物。重复启动不会应用新代码或新环境配置，需要更新时先 `npm stop` 再 `npm start`；自动备份仍保持原配置。

## 2026-09-29 — 自动备份执行器

- 标准服务器入口增加监督进程，按服务器本地时区的每日/每周维护窗口执行停服备份；等待自己启动的 HTTP 子进程退出后才调用现有备份与校验流程，成功或失败后恢复服务。不引入在线复制或绕过停服约束。
- 窗口标识在停服前同步落盘，同窗口并发调用、服务重启和时钟倒退不重复执行；崩溃中的记录转为失败/中断。状态损坏不静默清空重试，启动锁防止同目录出现两个执行器，备份路径检查覆盖实际路径和公开网页目录。
- 管理 API 返回执行器身份、心跳、时区、下次执行、上次结果与错误；存储页自动刷新，失联和接口失败不显示成在线。设置说明明确短暂停服影响；新计划要求明确时间格式，旧版自由文本计划仍允许打开后台修正，执行器拒绝执行无效配置。
- 新增 11 项调度与执行单测、1 项真实打包进程流程测试、1 项旧配置兼容测试，以及 1280px/390px 两项浏览器状态测试。真实进程测试完成停服 → 备份与校验 → HTTP 恢复、重启不重复、写入失败后恢复服务。
- 全量测试基线 1,216 项通过；实现后全量 1,228 项通过，最终增加兼容用例后服务端 45 文件/306 项全部通过，其他工作区保持 core 135、db 175、logger 7、web 606 项通过，合计 1,229 项。后台 Chrome 回归 44 项全部通过；启动脚本测试 7 项、Lint、类型检查、服务端与 Web 构建、release 一致性检查通过。
- 说明见 `docs/backup-executor.md`，管理手册与路线图同步更新。自动备份继续默认关闭，本批不选择用户的备份目的地或维护窗口，也不自动删除历史备份。通知渠道表单、恢复向导等后续模块不计入本次交付。
- 验证日志 `.runtime/backup-executor-*.log`，页面截图 `tools/e2e/test-results/accounts/admin-backup-executor-*`，均为本机产物不入库。
- 本机按原有 all 组合加载最新构建，8787 健康接口/管理入口及 5173 开发入口均 HTTP 200，静态 HTML 与最新构建一致；执行器心跳正常，时区 Asia/Shanghai，自动备份保持 disabled。未更改真实账本、备份目的地或维护窗口，未部署外部服务器。

## 2026-09-29 — 补齐后台各页直接操作与交付验证

- 补齐用户、会话、邀请、同步、任务、日志、审计、告警、安全事件、资源与账号安全页面；全站统一紧凑页头与常驻筛选。用户列表直接提供预览、启停、配额、角色和会话操作；不再经过“快捷处理”入口。桌面用户记录分组排列，手机表格变为带字段名的记录卡片，默认不隐藏次要信息。
- 邀请列表移到增长统计之前，同步记录移到分类说明之前。任务创建后自动打开顶部详情，防重复提交，账号参数只传给支持账号范围的附件校验；同类任务日志链接改用实际 action 筛选。审计详情在当前记录下方显示，日期使用可选时间输入。告警可就地知晓、暂停通知、恢复通知，状态筛选支持刷新恢复。
- 新增 1280px/390px 真实流程验证：连续禁用、启用、修改配额，告警处理，创建维护任务，生成邀请，展开审计，以及所有剩余页面导航和溢出检查。修复测试发现的同一账号连续操作表单残留；截图复查修正用户字段挤压、任务操作裁切和时间筛选占满多行的问题。
- 全量 `npm test`：167 个文件、1,216 项通过（core 135、db 175、logger 7、sync-server 293、web 606）。Lint、TypeScript 与 Web 构建通过；浏览器验证使用本机 Chrome，默认 Playwright 浏览器未安装的首次启动失败不计入验证成功。
- 最终 Chrome 后台回归 **42 项全部通过**（含新增两种视口的完整操作流程）；复查桌面用户/任务/日志及手机用户/告警/邀请/账号安全截图。最终日志 `.runtime/admin-complete-final-chrome.log`，其余检查日志 `.runtime/admin-complete-*.log`；逐页截图位于 `tools/e2e/test-results/accounts/admin-workflows-*`。
- 管理手册与路线图已同步，逐页交付矩阵及未来功能边界见 `docs/admin-experience-roadmap.md`。日志与截图仅留在本机测试产物中，不提交临时数据。本机 8787 健康接口和管理页面、5173 开发入口正常，静态管理入口使用最新构建；未部署外部服务器。

## 2026-09-29 — 推翻折叠式后台，改为直接操作布局

- 用户反馈上一版操作需要反复展开。参考 Tabler 的页头/布局与 React-admin 的列表工具栏（来源链接见后台路线图），重做后台壳层：独立的蓝灰工作界面、紧凑页头、桌面常驻分组导航、手机全部入口直接排列，删除“更多入口”和菜单展开步骤。浅色/深色跟随设备偏好，用户记账预览仍使用原有记账界面。
- 总览用并排的待办/常用操作、趋势/资源面板组织信息；维护表单、管理员登录记录直接显示，增加分区定位链接。手机状态摘要压缩为横向字段行，保证待处理事项仍能进入 900px 高度首屏。
- 用户详情将预览移到页头、管理操作移到顶部，账号与配额并排；备份记录紧跟执行摘要，计划与空间并排。设置默认值、范围和部署信息直接显示，保存工具栏置于字段之前并随滚动保持可达。保留权限、审计、敏感操作确认及分组草稿规则。
- 新增真实浏览器断言：所有导航入口不经展开即可访问、总览无折叠区、用户预览入口在首屏、设置说明可直接读取、深色模式与返回导航。修订旧单测中“手机必须折叠菜单”的过时断言；实际可见性由浏览器验证。截图复查修正了首屏待办被挤出、长账号 ID 溢出和保存栏遮挡末项的问题；最终回归还捕获并修复了预览按钮误放进错误分支的问题。

- 验证：全量 167 个测试文件、1,216 项通过；最终 Chrome 后台回归 40 项通过，覆盖 1280px/390px、深色模式、预览与附件、角色权限和设置保存。类型检查、Lint、Web 构建、release 一致性检查与差异检查通过。日志为 `.runtime/admin-redesign-*.log`，最终浏览器日志为 `.runtime/admin-redesign-e2e-verified.log`，复查截图保留在 `.runtime/admin-redesign-evidence/`，均不入库。
- 本机 8787 管理入口与健康检查 HTTP 200，返回 HTML 与当前 Web 构建一致；本批只更新界面，无需重启后端，未部署外部服务器。

## 2026-09-29 — 后台操作路径整理与交付验证

- 导航归入六个稳定领域，常用入口直接显示，次要入口展开访问，保留既有 URL。总览优先显示服务结论、待处理事项、常用操作与数据保障，技术指标及维护操作收起；未加载或过期数据不冒充健康，从未触发的采样规则不冒充待办。
- 用户详情增加访问、最近同步、容量与只读预览条件摘要；关联入口携带账号。告警区分知晓、暂停通知与恢复；失败任务及请求可进入具体结果或日志。
- 备份摘要从完整记录查询最近实际尝试，不受列表分页和筛选影响；排除保留清理、恢复演练与未执行计划。页面明确自动执行器运行状态未知，配置启用不等于执行成功。
- 设置按备份、通知、安全、保留和高级阈值分组，提供用途说明、默认值、范围、来源与保存前变更预览；只提交本组，保留其他组草稿，服务端规范化后的值能回填。手机端按字段纵向排列。
- 新增 `docs/admin-experience-roadmap.md`，记录本批边界和后续执行器、通知表单、事件处理、恢复及完整性能力的归属与验收条件；更新管理手册。未新增自动备份调度器或将规划功能显示为已完成。
- 全量 `npm test` 通过：167 个文件、1,216 项（core 135、db 175、logger 7、sync-server 293、web 606）。类型检查、Lint、服务端及 Web 构建、release 检查（schema 119）和差异检查通过。
- Chrome 管理后台浏览器回归全部 39 项通过，包含 1280px/390px 操作路径、设置分组保存与规范化、接口失败显示未知、维护窗口、权限、用户预览及附件下载。首轮发现结束维护后面板自动收起隐藏成功反馈，已修复并完整重跑；折叠菜单测试改为真实展开再点击。最终检查总览、用户支持、备份和设置截图，手机端无横向溢出。
- 验证日志保留在 `.runtime/admin-clarity-*.log`，截图为测试产物，不入库。本机开发服务按原有组合启动方式重启，8787 健康接口及管理入口、5173 开发入口均返回 HTTP 200；未部署外部服务器。

## 2026-09-28 — 修复管理员预览按钮跳转

- 用户反馈管理员仍不能从界面预览。核对发现用户列表和详情页按钮还指向旧的 `/preview/<username>`，而预览页只从查询参数读取用户名；统一改为 `/preview?username=...`。
- 上一轮浏览器测试只断言按钮存在，随后手动访问正确地址，漏掉了真实入口。回归改为实际点击列表预览、退出后从详情页再次进入，并刷新预览页验证；不再用手动导航替代这两个入口。
- 相关单测 15 项、浏览器 3 项（两个入口、刷新、私密拒绝及附件下载）、Lint、Web 构建（包含类型检查）与差异检查通过。本机 8787 管理入口 HTTP 200，返回的入口脚本与新构建一致。日志见 `.runtime/preview-entry-*.log`。

## 2026-09-28 — 管理员预览附件下载收尾与交付验证

- 收齐此前留在工作区的预览附件改动：管理页可下载服务器解密后的附件，保留中文文件名；服务端校验密文分块与正文大小、SHA-256，响应禁止缓存，下载日志不含正文。兼容账号存储拼写、小写拼写、打开预览时提供的原串及历史附件密钥。
- 退出预览改为显式 DELETE，关闭、过期和淘汰时清理附件缓存；下载途中关闭会话不再返回或保留下载结果。清理缓存释放引用，不承诺进程内存的安全擦除。
- 最终 `npm test` 全量通过：166 个文件、1,209 项（core 135、db 175、logger 7、sync-server 292、web 600）。首次运行有一项 `admin-list-sort` 在 fixture 注册账号时连接本地服务器失败；该文件 7 项单独复跑通过，随后完整重跑通过，未改动该测试或业务代码。
- `npm run typecheck`、`npm run lint`、`npm run build:server`、`npm run release:check` 和 `git diff --check` 通过。
- 使用本机 Chrome 运行 `admin-ledger-preview.spec.mjs` 与 `admin-preview-attachment.spec.mjs`，3 项通过；覆盖只读账本、私密模式拒绝访问、中文附件文件名与正文逐字节校验、退出发送 DELETE。已检查 `tools/e2e/test-results/accounts/admin-preview-attachment-a-9d05e--from-the-read-only-preview/preview-attachment.png`，附件行、下载入口及横幅显示正常。
- 验证日志保留在 `.runtime/preview-delivery-*.log`；截图及运行产物不入库。方案追加当前验收记录，旧记忆标明阶段 5 待办已完成。未部署服务或打包新的桌面发行版。

## 2026-09-23 — 统一资料录入、查重与标签分组

- 游戏账号按游戏/区服/名称，赛季按游戏/名称，标签按分组/名称，交易对象按名称及已有别名，在数据库写入事务内统一查重。首尾空格与英文大小写不影响判断；已有重复资料的非身份字段编辑不受阻，恢复流程不自动合并资料。表单可查看并编辑匹配的已有资料。
- 定期交易改为统一的保存前提示：同名但不同账单可以确认继续，类型/金额/账户/周期等一致时强调重复生成风险。管理页不再单独硬拦同名计划。
- 标签快捷输入遇到多个同名对象要求选择分组，新增可选分组；停用标签需要明确恢复，普通输入不再自动恢复。模板复用同一个标签组件，新标签和模板一起提交，取消或失败不留下资料。
- 账户新增与管理页编辑共用 AccountSetupPanel，类型共用定义并补齐 8 种；更多信息提供平台、备注、信用额度和贷款资料。编辑时已有值自动展开，资料与默认收付款用途原子保存，余额起点强制保留并提供独立核对入口。普通取消按钮统一为“取消”。
- 验证：改动前全量测试通过；改动后数据库和 web 全量测试通过（web 600 项），新增身份查重/余额保护测试与标签分组测试通过。账户引导 6 项、游戏/交易对象既有回归通过；新增分组标签、模板保存、账户编辑、重复账号复用、定期交易确认的浏览器流程验证并检查手机截图。构建及 Lint 通过。期间修正旧取消文案测试、房租内置模板导致的行计数误匹配；一次测试服务器初始化连接失败复跑通过。
- 保留工作区另一批后台账本预览/附件相关改动，本批未提交。

## 2026-09-22 — 管理员预览用户记账（前端）

- 管理后台的「预览」现在能用：用户列表每行有「预览」，用户详情页也有入口；打开后整个页面换成用户端记账界面（总览、日常收支、报表、资产、物品、游戏），顶部一条只读横幅常驻。**复用现有界面而不是另做一套只读页面**，所以预览里看到的就是用户看到的。
- 打开预览会解密用户数据，因此先要填查看原因，服务端把原因写进管理审计后才返回数据。横幅常驻显示「管理员 X 正在查看 Y 的记账」、本次查看已记录审计、数据只在服务器内存中，并倒计时到过期；过期后不再显示账本，改为提示重新打开。
- 写入在**驱动层**被拒绝，而不是靠禁用按钮：预览用的存储是只读包装，任何 `run`/`exec`/事务都抛错。界面里按钮再多、某个副作用忘了判断只读，也改不动用户的数据。读路径原样放行，所以每个报表和图表都照常渲染。
- 预览不装载本机的同步生命周期、自动备份、维护任务和到期定期交易生成——这些在预览里不只是没用，而是会拿管理员的身份去写用户的账本。备份与自检提示同样不显示：它们描述的是这台机器，而屏幕上是他人的账本，「还没有本地备份」会变成一句关于用户数据的假话。
- 「同步」与「设置」两页在预览里不出现，且被重定向到总览：它们列的是本机的同步连接、备份文件和存储占用，放进预览会把管理员自己的机器状态说成用户的。附件列表保留元数据，但「本机/服务器副本」两列改为「预览不显示」，取回正文与删除也不提供。
- 预览地址把账号放在查询串（`…/preview?username=…`），不新增一层路径。产物用的是相对资源路径，深一层会让 `./assets/...` 解析到多出来的那一段并在刷新时 404——顺带发现用户详情页（`…/users/<id>`）今天就存在同样的问题，硬刷新会白屏。
- **修掉服务端一个真实的安全洞**：`GET /api/admin/users/:username/preview` 本意是「报告已打开的预览」，实际调的是会**创建**会话的 `open()`——一次普通的页面加载就能解密用户账本，既没有最近登录校验，也不写审计原因。现在 GET 只读注册表，没打开就回 404；注册表新增 `find()`，只查不建。
- 验证：全量 `npm test` 通过，163 个 suite（core 18、db 20、logger 1、sync-server 42、web 82；web 595 项）。`npm run typecheck`、`npm run lint`、`npm run release:check`（schema 119）通过。新增浏览器流程覆盖：以用户身份记一笔 128.40 → 管理员打开预览 → 横幅与只读标识、账本界面出现、该金额可见、侧栏没有设置/同步、没有导出/导入 → 退出预览回到用户列表且会话确实关闭；私密模式账号被明确拒绝而不是显示空账本。单测覆盖只读驱动拒绝一切写入并放行读取、导入后金额一致、预览库与本机库互不可见、倒计时归零与非法日期、预览导航的隐藏与重定向。

## 2026-09-22 — 管理员预览用户记账（服务端 + 管理后台）

- 管理后台新增「预览」：管理员可在用户列表打开某个账号的记账数据，界面与用户端完全一致（仪表盘、交易、报表、资产管理）。技术路径是服务端用托管主密钥与账号封装密钥解出账本密钥，把已解密提交重放进一个无文件名的内存库，再以现有便携备份格式交给前端导入渲染——不新增第二套只读界面。
- 预览只存在于进程内存：不写磁盘、不进任务表、不落日志。闲置窗口随每次读取滑动续期，并有绝对上限；管理员关掉页面也不会让明文无限期留在内存里。同一账号只保留一个会话，第二次预览不会让明文翻倍。
- 打开预览会解密用户数据，因此要求最近一次登录，并把操作者填写的原因写进管理审计后才返回结果；关闭同样是审计事件。审计只记谁看了谁、何时、为什么，不记任何解密内容，在导出中显示为可读句子。
- 预览不推进账号修订号：它不改变账号，推进会让并发管理员的保存被误判为过期。它同样不受特权目标保护限制——读取是管理员对任意账号唯一可以执行的动作。
- 未配置托管主密钥的部署不创建预览注册表，接口明确报错，而不是返回一个空账本（后者会被读成“这个账号没有数据”）。私密模式账号一样拒绝：服务器没有可解密的密钥。
- 验证：全量 `npm test` 通过，153 个 suite（core 18、db 20、logger 1、sync-server 42、web 79）；web 584 项通过。`npm run typecheck`、`npm run lint`、`npm run release:check`（schema 119）通过。新增服务端用例覆盖解密重放导出、会话滑动与绝对过期、同一账号单会话、无托管主密钥时的失败、路由权限与过期响应、审计原因与关闭记录。

## 2026-09-22 — 游戏记录可见性、账号入口与赛季表单

- 修复赛季页新增记录未带入当前游戏/赛季的问题；新增账号可直接在游戏模块完成，并作为后续新增记录的账号默认值。切换表单游戏时清空不兼容的赛季与账号，草稿按游戏/赛季隔离并确认恢复。
- 增加“全部记录”和带数量的“未分配赛季”入口，无赛季的游戏也能查看已有记录。旧记录不自动归类，可点击编辑补归属；全部记录显示所属赛季。选择器同时按游戏 ID 过滤，避免跨游戏混入。清除归属使用显式空串保留同步语义。
- 保存记录后切到对应游戏/赛季、重置日期/账号/类型筛选并滚动到记录，页面说明筛选已重置。单独的“清除其他筛选”只清账号与类型，不清日期。
- 两处新增赛季原本已共用 `gameSeasonForm`；继续共用完整字段，统一标题与 680px 布局，模块入口预填当前游戏，保存后切换至新赛季。手机新增按钮独立于横向赛季列表，记录行改为两行以保留名称阅读空间。
- 验证：web 全量 584 项通过；构建、Lint、差异空白检查通过。新增浏览器流程覆盖模块内新增账号、默认归属、保存后可见、未分配记录补归属、刷新保留、两处赛季字段一致、多游戏隔离与 390px 布局；手机截图检查通过。测试初次失败来自导航启用后入口移位和必填字段标签带星号，修正测试定位后通过。

## 2026-09-22 — 补齐交易对象选择与平台资料管理

- 定期交易、交易模板、物品购入/事件/耗材关联流水、游戏结算与手续费统一使用交易对象选择器，支持场景、别名、图标与自由输入；物品购买商户资料支持名称建议，不改写历史流水。
- 新对象创建/复用与所属记录在同一个审计事务内保存，失败回滚；定期交易生成流水保留对象 ID。新增真实数据库回归覆盖模板、计划、物品与游戏保存路径。
- 管理页新增“我的交易对象 / 平台目录”：未使用的平台可添加并编辑，已有平台编辑同一实体，保留目录别名。管理页搜索、归档/合并确认直接读取实体名称，编辑入口改为按钮。
- 流水筛选、高级查询与批量修改增加已有对象搜索及图标；批量“不改”和“清空”分开，清空同时移除 ID 与名称。手机检查发现撤销提示遮挡选择器，调整该选择器层级并补点击遮挡断言。
- 验证：改动前全量测试通过，改动后 web 既有 579 项测试通过；新增入口/目录测试 7 项通过，相关浏览器回归共 10 项通过。补充高级查询、批量清空、390px 布局回归并复跑通过；构建、Lint、差异空白检查通过。桌面平台目录与手机选择器截图已检查。维护约定见 `docs/entity-icons.md`。

## 2026-09-22 — 分类与交易对象图标、自定义上传

- 收支分类选择器与管理页统一使用 Lucide 小图标；按稳定分类 ID 分配默认值，二级分类可继承父级图标，保留完整名称和窄屏换行。交易对象选择器和管理列表增加图标，首批接入淘宝、美团、哔哩哔哩、网易云音乐、Steam、App Store 的 Simple Icons 标识，其余回退通用图标。
- 分类、交易对象编辑表单支持 28 个内置图标、上传预览、替换和恢复默认。PNG/JPG/WebP 最大 2 MiB，等比重编码为 128×128，限制最终 data URL 大小；不保存原图，不加载外部图标地址。上传期间禁止保存/关闭，保存期间禁止继续更换图标，取消只保留草稿。
- 小图与实体一起进入现有加密同步、导入导出和审计。同步回归发现省略字段不能表达清除，因此恢复默认明确写入空串，已验证另一设备能清除旧图标。
- schema 119 增加 `payees.icon`，支持 117/118 原地升级并保留记录。同步更新数据库和协议现状文档，图标规范见 `docs/entity-icons.md`；许可证随前端发布在 `apps/web/public/licenses/`。
- 验证：全量 `npm test` 通过；新增上传边界与表单测试通过；数据库升级、图标同步/恢复测试 9 项通过；构建、Lint、release:check 通过。浏览器分类布局 6 项、交易对象 2 项通过；新增上传 3 项通过（390/1280px 的上传、刷新保留、取消、恢复默认和内置图标；分类搜索与已选值显示）。曾因测试遗漏“启用管理后再打开”的导航步骤超时，修正测试后通过。已检查手机和桌面截图。

## 2026-09-22 — 分类选择器视觉收敛

- 恢复轻量下拉观感：取消重复标题、关闭按钮改图标、降低分类字重；高度按内容变化，搜索少量结果不再保留大块空白。
- 手机保留两栏，仅极窄面板分步；保留独立浮层、边缘避让、长名称换行和焦点恢复。
- 验证：构建、Lint、33 项设计与响应式测试、6 项浏览器布局回归通过；检查 390px 和桌面截图，新增搜索结果面板收缩断言。

## 2026-09-21 — 统一分类选择器布局

- 共享分类选择器改为独立 DialogShell 浮层，桌面自动避让边缘，窄屏全屏并按可用宽度分步选择；选项与已选名称允许换行，搜索展示完整路径。
- 取消筛选调用点的 minPanelWidth 补丁；物品列表和历史记录整理分类筛选迁移到相同组件，保留各自选项范围。表单原有宽度未调整。
- 新增布局回归覆盖四种视口、窄触发框、长名称与隐藏标记、右下角避让、窗口缩小、真实半宽表单、普通及高级筛选、焦点恢复与 Escape。账户入门和平台选择的 8 项回归通过。
- Web 全套 576 项中首次有 1 项设计 token 检查失败，修正 CSS 后相关 38 项复验通过；构建和 Lint 通过。接入清单与后续验收规则见 `docs/category-picker-layout.md`。

## 2026-09-21 — 配额校验、精确会话筛选与设置整批校验

- 配额输入严格校验十进制格式、1 MiB–1 TiB 范围及最多 30 位小数，以整数计算换算并舍入到字节；非法输入不发请求，仅显式恢复默认发送 null。提交配额初始值不再截为两位小数。
- 用户详情的会话入口传 accountId；会话页复用账号选择器，服务端增加独立等值筛选，与搜索、状态和权限范围取交集，清除筛选时同时清除账号限制。
- 系统设置校验全部可编辑数字字段，任何非法值阻止整个请求，逐字段标记错误并保留草稿；刷新生效值时清除旧字段错误。
- 验证：构建、Lint、数字输入测试 2 项通过；服务器相关测试 28 项通过。后台可用性浏览器测试中 7 项通过；配额与设置用例调整为等待保存后的详情查询后单独复跑通过，覆盖非法值不发请求、合法配额、显式恢复默认和混合合法/非法设置。
- 额外发现（未修改）：用户详情深链接刷新白屏。浏览器 trace 显示资源请求落到 `/admin/users/assets/…` 并返回 404；本轮测试改为等待保存后的详情查询，未把该问题当作已解决。

## 2026-09-21 — 后台搜索框随历史导航同步

- 用户页与会话页在 URL 的 search 条件变化时同步搜索草稿，修复浏览器前进、后退后输入框与实际列表不一致。未提交的输入仍只是草稿，不直接改变查询。
- 验证：Web 构建（含类型检查）、Lint 通过；两项真实浏览器回归分别覆盖两页的连续搜索、未提交草稿、后退至上一搜索与无搜索状态、再前进恢复，并同时断言 URL、输入框和列表内容。

## 2026-09-21 — 撤销全部会话增加确认

- 用户列表与详情共用的账号操作增加撤销确认区，显示用户名、账号 ID、当前有效会话数和重新登录影响；明确数量是当前快照，可能随登录、退出变化。
- 取消不发请求；提交期间禁用入口、确认、取消与其他操作入口，并以同步锁防止重复提交。失败保留确认区，成功刷新账号数据。
- 验证：Web 构建（含类型检查）、Lint 通过；新增真实浏览器回归通过，覆盖取消、目标与数量展示、请求等待期间重复点击、失败恢复及成功后有效会话归零。

## 2026-09-21 — 平台选择交付与收尾复验

- 日常记账合并为可搜索、可直接输入的「商家 / 平台」（收入为「付款方」），管理页统一称「交易对象」。提供九个场景、分类相关推荐及全账本最近/常用对象；保存交易时才原子创建对象，不自动绑定首笔分类和账户。
- 兼容旧名称、别名、字段偏好和历史记录；平台改名后复用原对象，停用或删除后不通过目录重复创建。范围详见 `docs/payee-platform-design.md`。
- 核实账号 ID 可读文本和复制按钮、schema 文档修复已由 `d08060a` 提交。关闭方案 F9 的过期红灯状态，明确服务器 6–10 白名单升级还会补齐表与账号身份映射。
- 验证：构建、Lint、网页端 574 项测试通过；账户入门回归 6 项、平台选择浏览器流程 2 项通过，检查了桌面与手机截图；管理端 appearance 流程 5 项复验通过（含账号 ID 文本与复制按钮断言）；`npm run release:check` 通过（schema 118）。

## 2026-09-21（补 2）— 账号 ID 可读，且发布门禁恢复绿灯

**Goal:** 收尾工作区里未提交的一处改动（用户列表「账号 ID」列），并处理自 2026-09-17 起就红着的 `npm run release:check`。

### 1. 账号 ID 列：一个只写着「账号 ID」的按钮，等于什么都没显示

上一批（`d8c5652`）给「账号 ID」列加的是 `CopyValue`，而它渲染出来的**只有一个按钮**。列头写着「账号 ID」，
单元格里却没有任何 ID 可读——想读它、想用鼠标选中它、想让屏幕阅读器念出来的操作者，看到的是空白格。
复制按钮回答的是「怎么把它拿走」，不是「它是什么」。现在两者并存：`<code>` 显示值，旁边才是复制按钮。

这处是**补上一批的缺口**，不是新需求；`CopyValue` 的 `label` 默认值也保持「复制」，不为了这处再改可访问名。

### 2. `release:check` 恢复绿灯：文档里的 schema 落后于代码

门禁自 2026-09-17 起就失败（`docs/server-admin-plan.md` F9 与 `docs/worklog.md` 已两次记为「留待下次处理」），
原因不是门禁太严，而是**文档没跟着代码走**：

- `docs/db.md:61` 仍写 `current_schema_2026_09_14_ledger_timezone`（version 117），代码基线已是
  `current_schema_2026_09_18_account_onboarding`（version 118）。
- 顺带发现 `docs/event-sync-design.md:123-125` 的现状陈述也过期：写的是同步服务器
  `server_key_custody_v10`（schema 10）与本地账本 schema 116，实际是 `server_management_ops_v11`（schema 11）
  与 schema 118。

改文档时如实补上代码里真实存在的例外：**紧邻的上一版会原地升级**——账本 version 117 会在启动时补
`accounts`/`settings`/`transactions` 上账户入门所需的列再改 marker；同步服务器 schema 6–10 走同一条
「只补列、不动账本字节与凭据」的路径（`store.ts:476-483`）。文档此前只写了「不承诺原地升级」，
把这两条已有路径漏掉了，读者会以为升级一定会要求重置。

### Verified

- `npm test` 全绿：**153 个 suite**（core 18、db 19、logger 1、sync-server 40、web 75；web 570 项）。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- `npm run release:check` 通过：`version=0.1.0 schema=118 workspaces=6`。
- `tools/e2e/account-tests/appearance.spec.mjs` 全 5 项通过（真实 Chrome）。新增用例
  「the account id is readable in the list, not just copyable」先打开可选列，再断言单元格里真的有
  `account-…` 文本、且复制按钮仍可见——只断言按钮存在的话，正好漏掉这次要修的那个缺口。

## 2026-09-21 — 低成本体验细节：复制、面包屑、深色模式、最近管理员登录、窄屏次要列

**Goal:** 用户清单第三部分「低成本体验细节」五项。

> 第一部分（能确认为缺陷的七项）已在 `a772536` 交付；本批不再重复。

### 交付

1. **表格里 `accountId` 不能一键复制**（只有邀请码能复制）→ 新增共享 `CopyValue`，并**说明结果**：
   一次生效的点击和一次什么都没做的点击原本长得一样，而 `navigator.clipboard` 在非安全源
   （后台默认走局域网明文 HTTP）上根本不存在。邀请码的旧复制按钮也换成它。
2. **无面包屑 / 页内锚点**，窄屏下 11 个页面靠折叠菜单来回跳 → 两者都补。面包屑的轨迹由路由在一处推导，
   而不是写进每个页面，所以页面不可能漏掉它；最后一节是当前页，渲染成文本而不是链接
   ——链到自己所在的地方是个什么都不做的控件。页内跳转只给真正需要的页（概览、账号安全、用户详情、
   两个日志页）：这些页开头是两到八块面板，窄屏下“页面存在的理由”那张表在折叠线以下，
   中间没有任何东西可以跳过去。跳转项的 id 与 `Panel` 用的是同一个 `sectionId` 助手，
   所以标签不会和它的目标走散；`PanelIndex` 在不足三节时自己什么都不渲染。
3. **后台硬编码 terracotta 主题**（`AdminApp.tsx:124` 直接 `{...THEMES.terracotta}`），`styles.css` 只有一套浅色，
   没有深色模式 → 见下节。
4. **概览缺「最近管理员登录」** → 新增 `store.recentAdminLogins(5)` 并在概览展示：谁、什么时候、从哪个 IP。
   读 `sync_sessions`（`kind='admin'`）而不是运行日志：日志是被裁剪的流，最旧的会被删掉，
   「上周谁登过」会随着日志滚动而悄悄失去答案。已结束的会话仍然列出但标记为非活动——这正是审计要的。
   没有记录过 IP 的会话**不返回该字段**，而不是返回空串，页面才能说「未记录」而不是显示空白单元格。
5. **移动端 `zc-admin-secondary` 直接藏掉次要列，没有「展开」入口** → 加宽屏展开开关。

### 深色模式（为什么这么做）

- **两个轴，不是一个主题列表**：强调色家族（terracotta/sage/plum）与明暗是**独立的**。选一个暖色强调
  不应该连带决定背景；想用深色屏幕的人不该失去自己选的强调色。所以 `THEMES` 存浅色、`DARK_THEMES` 存深色，
  键名完全相同，可以整体替换而没有任何调用点需要知道拿到的是哪一个。
- **偏好属于设备，不属于账本**：外观存在 `localStorage`，**不同步、不进备份、不属于加密账本**。
  把深色屏幕通过一次同步往返传到另一台设备上是错的。
- **`system` 是偏好不是调色板**：解析成具体 `light`/`dark` 只发生在 `appearance.ts` 一处，账本外壳、
  管理后台、登录前的各个 gate 都读同一个结果；系统改主意时（`matchMedia` change）立即重解析，不用刷新。
- **补上从未声明的 token**：管理后台一直在引用 `var(--surface-muted, #f1f3f4)` 这类名字，而**没有任何地方声明过它们**
  ——每一次引用都落到硬编码的浅色兜底值，这才是后台根本无法跟随深色的根因。新增
  `--surface-muted` / `--ok-surface` / `--warn-surface` / `--danger-surface` / `--danger` / `--border-strong` /
  `--text-muted` / `--fs-sm` / `--on-accent` / 阴影 / `--scrim`，每个主题、每种模式各一份。
- **`--on-accent` 而不是 `#fff`**：深色模式下强调色是**浅**的，白字在上面读不了，所以深色把它指向近黑。
  所有坐在强调色填充上的文字都改成它（含共享 `btnPrimary`、确认对话框、各页新增按钮）。
- **页面画布也要跟着走**：`--bg` 原本只贴在外壳上，而外壳只有内容那么高；短页面下方（以及登录前 gate、启动闪屏
  期间）由根元素背景绘制，默认是 UA 的白。这正是「深色页面底部看着像坏了」的原因。改成 `html { background: var(--bg) }`
  ＋ `body { background: inherit }`。
- **`color-scheme`**：滚动条、光标、原生控件的焦点圈跟随它而不是我们的 token，所以按模式声明。
- **预水合深色兜底**：`theme.ts` 在运行时往 `<html>` 上刷色，但那在样式表解析之后、React 挂载之后。
  没有兜底的话，系统要求深色的读者每次加载都会先看到整页奶油色。`styles.css` 里加
  `@media (prefers-color-scheme: dark)` 块，值就是默认家族的深色盘；`design-scale.test.ts` 校验它与
  `DARK_THEMES.terracotta` 一致（否则它会悄悄漂移）。
- **登录前的界面一并处理**：启动闪屏、解锁、只读恢复、初始化失败、首次运行向导、两个服务器 gate
  原先写的是字面奶油色（那时还没有可继承的调色板），现在全部走 token。二维码和 PDF 画布**保持浅色**——
  它们不是屏幕，深色底会让它们扫不出来/印不出来。

### Verified

- 新增 `apps/web/test/appearance.test.ts`（12 项：偏好解析与逐字段回退、存储不可用、`system` 解析、
  调色板应用与还原、深色确实比浅色暗、浏览器 chrome 跟随）。
- `design-scale.test.ts` 扩到 17 项：两模式 token 键名一致、每个未声明的 token 现在都有声明、
  预水合块与 `theme.ts` 一致、页面画布与 `color-scheme`。
- 新增 `apps/sync-server/test/admin-logins.test.ts`（4 项：只列管理会话、已结束会话仍可见但标记、
  按时间倒序且不超过上限、角色取管理员表且未记录的 IP 不出现空字段）。
- 新增 `tools/e2e/account-tests/appearance.spec.mjs`（4 项，**真实 Chrome**：深色系统→整页深色且正文变亮、
  显式选择压过系统两个方向、重载后保持、强调色家族是独立轴、管理后台跟随同一偏好且**遍历后台节点确认
  没有亮色残留**、页内跳转的每个目标都真实存在且点击后真的滚到位）。深色那三项抓到了上面
  「页面画布」那个真实缺陷：`body` 原本没有背景，第一次断言拿到 `rgba(0,0,0,0)` 就说明我断言的通道是空的。
- 新增 `apps/web/test/admin-anchors.test.ts`（5 项：`sectionId` 确定性且能当 fragment、每个跳转项
  都有对应面板、不足三节不显示跳转、跳转在面板之前渲染）。
- `npm test` 全绿：**153 个 suite / 1150 项**（基线 1124；web 548→570，sync-server 265→269）。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:web` 通过。

## 2026-09-20（补 12）— 外部通知渠道：邮件与多个 Webhook

**Goal:** 用户清单第二部分：「外部通知只有 webhook（邮件/IM 仍留待）。」

### 诊断（缺的不是“再加一个 webhook”，而是“多个目的地”）

- 原来只有一个 `alertWebhookUrl`：一个地址、一种请求体。回答不了运维真正会问的问题——「同时发到团队群和值班接口」
  「没人盯群的时候发邮件」。
- 各家聊天服务要的信封不同。把通用 JSON 发给 Slack/飞书/钉钉会得到 400，而那个 400 看起来像网络故障。
  所以格式必须是**显式选择**，不能从 URL 猜。
- 只有一个目的地时，「通知失败」是一个够用的词。有多个目的地时它不够用：三个渠道里只有邮件中继坏了，
  运维需要知道是哪一个。

### 交付

1. **`apps/sync-server/src/alert-channels.ts`**：渠道是一个具名目的地，带 `kind`（`webhook`/`email`）与 `format`。
   最多 10 个渠道；重名、非 http(s) 地址、坏格式、坏端口、坏收发地址都在解析时抛出**具体原因**——
   静默丢掉的渠道就是一个没人知道没在投递的渠道。
2. **每个渠道单独投递、单独报告**：`sent`/`failed`/`skipped` 按渠道记录。部分成功仍是成功（`sent`），
   但失败渠道写进 `notify_error`，因为「告警送到了」和「某个目的地坏了」是两件事。一个渠道失败不阻塞其它渠道。
3. **`apps/sync-server/src/smtp-client.ts`**：自己实现的 SMTP（EHLO / 可选 STARTTLS / AUTH LOGIN / MAIL / RCPT / DATA）。
   本服务只保留一个运行时依赖且被打成单文件，而发一封信需要的 SMTP 很小。测试对着**真实 socket** 跑，不是 mock。
4. **不做静默降级**：服务器不提供 STARTTLS 而渠道要求加密 → 失败，而不是明文发送中继密码；地址里带 CR/LF → 拒绝
   （SMTP 是行协议，换行会变成新的邮件头）。错误信息里**绝不回显命令行**：AUTH 的用户名和密码是裸 base64，
   而那串文本会落在告警行上并在页面上渲染。
5. **密码从不回显**：读取设置时 `password` 只返回占位符；保存时把占位符解释为「保持原值」。
   把占位符当字面密码存回去会锁死操作员自己的中继。
6. **兼容既有部署**：`alertWebhookUrl` 仍作为一个渠道继续工作；一旦配置了 `alertChannels`，就只按列表投递，
   不让旧地址重复触发。

### 判断（为什么这么做）

- **格式是显式选择**：从 URL 猜服务类型会把「发错了信封」变成「投递失败」，而后者会让人去查网络。
- **`requireTls` 默认开**：默认明文发送凭据或内容是错的默认值。
- **解析失败 = `failed`，不是「没配渠道」**：写坏的 JSON 静默变成「不需要通知」，是这一批最该避免的失效模式。

### Verified

- 新增 `apps/sync-server/test/alert-channels.test.ts`（8 项：解析与拒绝、格式形状、占位符与密钥合并、逐渠道汇总）。
- 新增 `apps/sync-server/test/smtp-client.test.ts`（7 项，真实 socket：完整投递、AUTH 失败不谎报成功、收件人被拒、
  地址换行注入、错误信息不含凭据）。
- 新增 `apps/sync-server/test/alert-channels-e2e.test.ts`（6 项，真实 HTTP 服务器、**不注入 notifier**：两个渠道都收到、
  Slack 形状正确、坏渠道不掩盖好渠道、全坏才算失败、非 http 渠道被拒、旧 webhook 仍工作）。
- 变异测试确认能抓住七类静默失效：坏渠道被丢弃、密码回显、占位符被存成真密码、格式退化为通用 JSON、
  部分失败报成整体失败、凭据写进失败原因、地址换行被接受；端到端另有五类：只投第一个渠道、解析失败读成「没配」、
  旧 webhook 失效、部分失败报成成功、格式退化。
- `npm test` 全绿：sync-server 265（新增 21）、web 548、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。

## 2026-09-20（补 11）— 重型任务隔离：哈希放到工作线程

**Goal:** 用户清单第二部分：「重型任务隔离没做——哈希仍在主线程。事件循环延迟指标已经在采，正好是它的验收依据。」

### 诊断（先量，再改）

- 校验任务在主线程上哈希：备份校验整文件读取，附件校验逐个分片哈希（单片上限 4 MiB、单对象最多 512 片）且分片之间不让出。
- 本机实测：哈希 128 MiB 约 89 毫秒、256 MiB 约 179 毫秒，都超过事件循环 50 毫秒告警阈值。也就是说一次校验就是一段登录与同步得不到响应的窗口。
- **工作线程不会更快**：4 MiB 实测主线程约 2.6 毫秒、工作线程约 2.7 毫秒。变的只是「谁来算」，所以阈值存在的意义是不为小输入付一次往返，不是提升吞吐。这一点写进了模块注释，避免以后有人拿它当性能优化。

### 交付

1. **`apps/sync-server/src/hash-offload.ts`**：按大小的哈希分流（阈值 2 MiB）、工作线程池（默认 2，上限为可用并行度减一）、队列与空闲工作线程调度、`stats()` 便于测试证明「真的走了工作线程」。
2. **注入点**：`VerifyOptions.hashChunk` 与 `verifyServerBackup` 的 `hashFile` 都可选，缺省是主线程内联。CLI 与恢复路径没有线程池，正确性不能依赖它存在。
3. **顺手去掉一次多余的整块读取**：附件校验原先为取长度而 `readFileSync` 整个分片，再交给哈希——同一份字节读两遍，其中一遍还在主线程上。改为 `statSync` 取长度。

### 三个必须处理的点

- **工作线程 `unref` + 关闭时 terminate**：否则服务器关闭后进程不退出。用「不调用 `process.exit`、观察进程自行结束」验证过。
- **死掉的工作线程让任务失败**：校验永远不返回比明确报错更糟；并补一个新工作线程，避免一次崩溃把所有后续哈希静默降级回主线程。
- **工作线程源码内联传入**：构建把 `src/main.ts` 打成单个 `dist/server.mjs`，独立工作线程文件需要单独产出并在运行时定位。

### 测量本身踩的坑（重要）

`monitorEventLoopDelay` 在 `reset()` 之后**立刻**阻塞，读数会回到定时器粒度（本机约 16 毫秒），无论循环被阻塞多久——一个完全阻塞的实现看起来毫无问题。我最初就据此得出了「指标看不见阻塞」的错误结论，用「故意阻塞 1.5 秒」的对照才发现是测量方法的问题：不 reset 时读数 1502.6 毫秒，reset 后立刻阻塞只有 16 毫秒。所以测试里每次测量都用**新建的直方图**，并单独留一条「这个仪器确实看得见阻塞」的用例守住这个陷阱。

### Verified

- `npm test` 全绿：sync-server 244（新增 12 条）、web 548、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- 新增 `apps/sync-server/test/hash-offload.test.ts`（8 项：阈值边界与非有限值、内联与卸载都给出正确摘要、与 `createHash` 结果一致、关闭后拒绝新任务、工作线程崩溃让任务失败）。
- 新增 `apps/sync-server/test/hash-offload-loop.test.ts`（4 项：仪器确实看得见阻塞、卸载后不触发事件循环告警、真实对象库与真实备份走注入的哈希器且确实走了工作线程）。
- 变异测试确认新用例能抓住七类静默失效：阈值永不触发、非有限值被卸载、工作线程错误不让任务失败、关闭后仍接受任务、不可读文件不报错、备份校验改回内联、附件校验忽略注入的哈希器。
- 启动与关闭实测：服务能起、`close()` 后进程自行退出（无泄漏的工作线程句柄）。

## 2026-09-20（补 10）— 「维护中」服务状态与停机编排

**Goal:** 用户清单第二部分：「「维护中」服务状态仍是空的（§十四 自己标注留待 E 阶段），也没有停机编排。」

### 诊断（能做的不是"停服备份"，是让窗口真的有意义）

停服备份与生产恢复**必须先停掉服务本身**，后台不可能调用一个必须先停掉自己的流程。所以这一批不是
给后台加一个"备份"按钮，而是补上三件缺一不可的事：**声明窗口**、**暂停客户端写入**、**说明现在停机
会不会打断工作**。第二件是"维护中"唯一有实际作用的部分——否则窗口期做的快照会与新的提交赛跑。

三个静默失败点决定了实现：

1. **没人记得清的维护标志**。手工开关的维护模式忘了关，就是一次改了名字的故障。所以设了结束时间的窗口
   到点自动恢复写入。
2. **页面说维护中、实际写入正常**。如果页面读存储的标志、门禁读过期判断，两者会各说各话。二者必须共用
   同一个 `resolveMaintenance`。
3. **"可以停机"忽略仍在进行的写入**。这个数字从进程外部看不到，而它决定了停机会不会打断一次写入。

### 交付

1. **`apps/sync-server/src/maintenance-mode.ts`**：`resolveMaintenance`（唯一的窗口解释：门禁与显示共用）、
   `isClientWrite`（门禁判定）、`createWriteTracker` / `drainView`（停机风险）。
2. **写入门禁**：`POST`/`PUT`/`DELETE` 打向 `/api/v3/*` 返回 503 `MAINTENANCE` + `Retry-After`。
   **只关写不关读**——连拉取都不通的客户端没法知道自己为什么失败；后台的读必须留着，否则模式永远关不掉；
   登录/注册/退出照常开放，它们不碰正在快照的数据。
3. **门禁按"排除读"实现**，不枚举写：新加的写接口自动被覆盖。反过来做的话，每个未来的写路由都会在有人
   想起来之前静默绕过维护模式；这里漏掉的例外会失败在"拒绝一次读"，可见且无害。
4. **管理接口 `GET/POST /api/admin/maintenance`**（仅所有者 + 最近登录复验）：声明/结束窗口、回显
   与门禁一致的视图、进行中的写入与任务、停机结论。拒绝"不会生效的窗口"（结束时间不可解析或已过去）。
5. **审计** `maintenance-on` / `maintenance-off`：谁在什么时候把同步停了，正是审计要回答的问题。
6. **前端 `MaintenancePanel.tsx`**：概览页声明/结束窗口，服务状态显示"维护中"而**不是**"降级"——计划内的
   窗口与故障是两种状态、两种下一步。未设结束时间时明说不会自动恢复。

### Verified

- `npm test` 全绿：sync-server 232（新增 15 条）、web 548、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- 新增 `apps/sync-server/test/maintenance-mode.test.ts`（9 项）与 `test/maintenance-window.test.ts`
  （6 项，走真实路由：写被拒且带原因、读与后台照常、过期后自动恢复、拒绝不生效的窗口、仅所有者、
  停机结论）。
- 新增 `tools/e2e/account-tests/admin-maintenance.spec.mjs`（2 项真实浏览器用例：声明后服务状态显示
  维护中且写真的被拒、结束后真的恢复；不设结束时间时明说不会自动恢复）。
- 变异测试确认新用例能抓住六类静默失效：过期后仍拒绝写入、无结束时间永不过期、连后台一起关掉、
  连读一起关掉、写入计数不释放、排队任务阻塞停机。
- 环境坑：全量 `npm test` 期间 `management.test.ts` 的一条用例 5 秒超时失败一次；单跑该文件通过，
  连跑 3 次 sync-server 全量均 232/232 通过，判定为既有偶发（vitest 默认 5 秒上限 + 满载）。
- **写入通道脱敏再次踩坑**：`const password = '...'` 与 `const setupToken = [...]` 在**写入**时被替换成
  占位符，`node --check` 才暴露出来（`REDACTED is not defined`）。判定真假不能靠打印文本——显示层两个
  方向都会骗人；用 `node --check` 或字符码判定。规避写法：**引号字面量**可存活，拼接/计算属性名亦可。


**Goal:** 用户清单第二部分：「用户无批量操作——只能逐行"快捷处理"，或撤销当前页会话。」

### 诊断（难点不在循环，在"部分成功"怎么说真话）

批量禁用/启用本身是循环调用已有接口。真正会出错的是**事后报告**，有三个静默失败点：

1. **在第一个拒绝处停下**。所有者受保护、管理员不能动同级的另一个管理员——这些都是服务端**按设计**拒绝的。
   在第一个 403 处停下，剩下的账号就静默地没做，而操作者只看到"失败了"。
2. **把跳过当成成功**。账号本来就是禁用状态、或本来就没有会话——报"成功 N 个"会把没发生的事说成发生了。
3. **幂等键不带意图**。超时重试要重放第一次结果；但**相反的意图**（第一次禁用、这次启用）不能被当成旧请求重放。

另外，选中范围必须说清楚：游标分页**无法**"选中所有符合筛选的账号"，一个暗示可以这样的控件会让操作者
以为整个筛选范围都处理了。

### 交付

1. **`apps/web/src/admin/bulk-actions.ts`**：`partitionSelection`（在写入前把选中项分成"将处理/将跳过"并给原因）
   与 `runBulkAction`（逐个执行、逐个报告）。逐行失败**继续执行**，结果按成功/失败/跳过分组点名。
   每账号幂等键带目标状态（`bulk-state-off-<id>` / `bulk-state-on-<id>`）。串行执行：这些是会让会话失效的
   审计写操作，打向同一个 SQLite，并发换来的只是锁竞争和一条无法还原顺序的审计流。
2. **`ui.tsx` 加 `useRowSelection`**：选择范围只限当前页已加载的行，翻页即清空（一个看不见的选中项被作用到
   是最危险的一类错误）。`DataTable` 增加 `selection`：勾选框、全选、不可选行给出 `title` 原因。
3. **`UsersPage`**：选中后出现操作条（禁用/启用/结束会话），选择动作后先显示**确认区**（将处理/将跳过各自点名），
   执行后显示分组报告。
4. **顺手收敛重复规则**：`canManageAccount` / `canEditAccountQuota` 提到 `ui.tsx`。此前用户列表与用户详情
   各写一份、还要和服务端 `store.mutateAdmin` 对齐，批量操作本会是第三份。

### 一处刻意的不一致

结束会话的批量调用**不发 `expectedVersion`**：`/accounts/:id/sessions/revoke` 路由根本不比较版本号，
发过去等于声明一个并不存在的保护。撤销本身是幂等的（第二次不会结束第一次没结束的东西），所以不需要版本守卫；
已在测试里钉住，避免以后有人为了"统一"又加回来。

### Verified

- `npm test` 全绿：sync-server 217、web 548（新增 9 条）、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- 新增 `apps/web/test/admin-bulk-actions.test.ts`（9 项：动作适用性、分组与原因、管理员 vs 所有者的越权差异、
  无会话不计成功、选中页外键被忽略、拒绝后继续并逐个报告、幂等键带意图、版本号、撤销不发版本号）。
- 新增 `tools/e2e/account-tests/admin-bulk-actions.spec.mjs`（3 项真实浏览器用例：写前说明范围并逐个报告且
  服务端确实改到；已禁用账号被跳过而其余照做；重新启用并验证"无会话"时不谎报成功）。
- 变异测试确认新用例能抓住六类静默失效：拒绝即停、无会话仍计成功、幂等键丢意图、不发版本号、
  对无需变更的账号照样执行、作用于页外选中键。
- admin e2e 全量 24 项通过。

## 2026-09-20（补 9）— 用户批量操作

**Goal:** 用户清单第二部分：「用户无批量操作——只能逐行"快捷处理"，或撤销当前页会话。」

## 2026-09-20（补 8）— 列表的排序、每页条数与列显隐

**Goal:** 用户清单第二部分：「列表无排序、无每页条数、无列显隐——DataTable 只有 secondary 隐藏一档。」

### 诊断（缺的是服务端排序，不是表头按钮）

- 这些列表都是**游标分页**，排序必须在服务端做。在浏览器里重排已经加载的 25 行，会得到一份
  「看起来对、实际错」的页——它会被当成「最新的账号」。所以每一列可排序的前提是**游标跟着排序键走**。
- 原来的游标是 `值|唯一键`，硬编码成「比这个时间更早」。加一个按用户名排序的列，游标就还是按时间比较，
  于是翻页会跳行、重复行，而页面完全看不出来。这就是本次要一起解决的问题：**排序键与游标必须由同一处生成**。

### 交付

1. **`apps/sync-server/src/list-sort.ts`**：一个排序解析器。每个可排序列自带排序表达式、唯一键（让排序成为全序）、
   是否为数值、以及取游标值的列名；游标写成 `sort~dir~值|唯一键`，所以**另一个排序下的游标会被明确拒绝**
   （`CURSOR_SORT_MISMATCH`）而不是被重新解释。旧格式 `值|唯一键` 仍接受，含义等同默认排序。
2. **八张列表接入**：用户、会话、任务、同步诊断、备份记录、运行日志、管理审计、邀请。可排序列各自白名单，
   未知 `sort` 名回落到默认（页面与服务端分开部署，新页面不该让旧服务端整列表失败），但 `dir` 是二选一的闭集。
   响应回显服务端**实际采用**的 `sort`，页面显示的是服务端做了什么，而不是它请求了什么。
3. **前端 `list-controls.tsx`**：`SortHeader` / `PageSizeSelect` / `readListParams`，全部写入 URL
   （刷新、后退、分享链接都要落在同一个视图）。`sortableHeader()` 一次返回 `headerNode` 与 `ariaSort` 两个属性，
   避免只加按钮、忘了暴露排序状态。
4. **`ui.tsx`**：`DataTable` 支持 `headerNode` / `ariaSort` / `hiddenColumns`，`useHiddenColumns` 按表名记在
   `localStorage`，读取时丢弃该表已不存在的列名。`ColumnPicker` 只列可选列——身份列与操作列不可隐藏，
   藏掉会留下一张没人能据此操作的表格。

### 判断（为什么这么做）

- **`aria-sort` 而不是给按钮加 `aria-label`**：会话页的「状态」既是可排序列、也是筛选下拉，而 `getByLabel`
  匹配的是可访问名。给排序按钮加 `aria-label="状态，排序按钮"` 会让既有的 `getByLabel('状态')` 变成严格模式冲突。
  我用真实引擎验证过（`page.getByLabel('状态').count()` 从 1 变 2），所以排序状态改由表头单元格的 `aria-sort` 承载，
  按钮的可访问名就是列名本身。
- **邀请码本身不可排序**：这个列表的游标原本是数字，就是为了不把邀请码放进分页 URL。加排序不能把这条性质弄丢，
  所以可排序列是创建时间/有效期/状态，唯一键是 `rowid`。既有测试原本断言 `nextCursor` 匹配 `/^\d+$/`，
  我把它改成断言**不变量**（游标不含任何邀请码），格式变了但保护的性质还在。
- **管理审计按 `at` 排序而不是 `id`**：页面显示的是时间；按自增主键排序只是恰好同序，两条记录同一时刻就露馅。
  `id` 作唯一键，排序仍是全序。
- **每列自带 NULL 安全与类型**：可空列 `COALESCE`，数值列标 `numeric` 并在读游标时转回数字——SQLite 先按类型再按值比较，
  `12345 > '9999'` 为假，第二页会静默为空。

### 顺手修掉的两个真缺陷

- **`devices` 排序用 `datetime('now')` 比较 ISO 字符串**：`expires_at` 带 `T`，而 `datetime('now')` 用空格分隔，
  `T`（0x54）排在空格（0x20）之后，**同一天内已经过去的时刻会被判成仍未到期**，有效会话数会虚高。改用
  `strftime('%Y-%m-%dT%H:%M:%fZ','now')` 生成同格式的值。这是接入排序时才暴露出来的既有 bug。
- **游标解析失败会静默退回第一页**：原来的实现把无法解析的游标当成「没有游标」，于是点「下一页」拿到第一页而没有报错。
  现在报 `INVALID_CURSOR`。

### Verified

- `npm test` 全绿：sync-server 217（+7）、web 539（+2）、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- 新增 `apps/sync-server/test/admin-list-sort.test.ts`（7 项，走真实路由）：按列排序且翻页不重复不丢行、
  跨排序游标被拒、非法游标被拒、非数值/可空列的排序与分页、备份按数字大小排序（字符串序会给出不同结果）、
  审计按时间而非主键排序、邀请按状态排序且游标不含邀请码、旧格式游标仍被接受。
- **变异测试自证**（`.scratch-mutation-check.cjs`，跑完删除）：5 个变异全部让测试变红——
  去掉数值标记、游标不跟随排序表达式、游标不记排序、忽略方向、去掉可空列的 `COALESCE`。脚本每次改完都还原并断言
  文件字节一致。
- 新增 `tools/e2e/account-tests/admin-list-controls.spec.mjs`（2 项真实浏览器用例）：点表头触发**服务端**查询
  （断言请求 URL 与排序后首行是排序前不在第一页的那一行）、方向翻转重新查询、每页条数改服务端 limit、
  列显隐在刷新后保留且表头一并消失、跨排序游标在界面上报错。
- 管理后台 e2e 全部通过（`admin*.spec.mjs` 9 个文件）。全量 `test:e2e:account` 有 5 个失败，但**与本次改动无关**：
  用 `git worktree` 在 HEAD 上跑同一组用例，失败集合逐条相同（都是记账端引导/密钥保管流程）。

### 环境与工具坑（本轮新踩）

- **Playwright 的 `getByLabel` 会匹配 `aria-label`，并参与严格模式计数**：不要靠推断，我写了一个最小页面用真实引擎
  验证（`.scratch-getbylabel.cjs`）。结论直接改变了实现：可排序表头不能带 `aria-label`。
- **表格里给表头加排序箭头会让 `getByText(label, { exact: true })` 匹配不到**：按钮文本变成「状态↓」。
  定位排序表头要用 `getByRole('button', { name })`（可访问名不含 `aria-hidden` 的箭头）。
- **`limit=2` 不是页面提供的每页条数**，`readListParams` 会正确地回落到默认值——我第一版 e2e 因此拿到 25 行而不是 2 行。
  测试要用的每页条数必须是页面真正提供的选项。
- **`write_file` 在 `tools/e2e/**` 下写出 CRLF**，与该目录约定一致，`node --check` 可直接验语法。

## 2026-09-19（补 7）— 注册与用户增长：邀请码到底拉来了多少人

**Goal:** 用户清单第二部分：「没有注册/用户增长趋势。指标只统计请求维度；邀请码有 `usedBy` 归因但没有任何聚合
（『这个月靠哪批邀请码拉来多少人』答不了）。」

### 诊断（缺的是聚合，不是数据）

- `sync_users.created_at` 一直在，`registration_invites.used_by` 也一直在，但两者都没有被按时间聚合过。
  邀请列表是「一个码一行」的分页列表，想回答「这批码带来多少人」只能在页面上手工数——正是失败登录视图
  存在要避免的那种人工统计。
- 所以新增的是两个**聚合查询**，不是新数据：按注册时间分桶的新账号数（并分出「来自邀请」），以及
  按发放日期分桶的邀请码发出/使用数。

### 交付

1. **`store.registrationGrowth()`**：按日/月分桶的新账号数与其中来自邀请的数量。用 `EXISTS` 而不是 JOIN，
   保证一个账号只被计一次；桶是 UTC（与指标桶一致），页面按本地时间显示。
2. **`store.inviteAttribution()`**：按发放日期分桶的「发出/已用」，以及**覆盖全部历史**的状态汇总
   （可用/已用/已撤销/已过期）。状态口径与 `listInvitesPage` 逐条对齐，否则两处会对同一个码给出不同说法。
3. **`GET /api/admin/registration/growth`**：`range=30d|90d|365d|all`（一年与全部默认按月），`granularity` 可显式指定，
   非法值 400。
4. **注册与邀请页新增「注册与邀请增长」面板**：四个数字（新账号、来自邀请、无邀请码、邀请码使用率）+
   新账号趋势图 + 按日期的批次表（最多 30 行）+ 状态汇总一句话。

### 判断（为什么这么做）

- **「无邀请码」是一个差，不是一个类别**：它同时包含开放注册与部署创建的所有者账号，数据里没有区分字段。
  页面照实说这一点，而不是编一个看起来更精确的分类。
- **汇总与批次表刻意覆盖不同范围**：汇总回答「邀请码一共拉来多少人」（全历史），范围只收窄批次表。
  如果汇总也跟着范围走，「累计发出多少」这个数字会随筛选变化，那它就不是累计了。
- **批次表不列邀请码本身**：那是邀请列表的事。这个面板回答「多少」，不回答「哪个」。
- **新增 `store.seed()` 只给测试用**：现有测试都是另开一个 `NodeSqliteDriver` 连接同一文件来塞数据，
  但那会让 store 自己的读与测试的写竞争；走 store 自己的连接保持一个连接、一个顺序。

### Verified

- `npm test` 全绿：sync-server 195（+6）、web 533、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server` 通过。
- 新增 `apps/sync-server/test/admin-registration-growth.test.ts`（6 项：按桶计数且各桶之和等于总数、
  按月/按日分桶不丢账号、范围收窄到没有账号的时期返回空而不是自行放宽、按发放日期归因且状态之和等于总数、
  过期邀请码算「已过期」而不是「可用」、端点对管理员返回完整载荷且拒绝非法 range/granularity）。
- 新增 `tools/e2e/account-tests/admin-registration-growth.spec.mjs`（1 项真实浏览器用例：面板数字、
  批次表只列数量不列码、状态汇总文案、切换范围后分桶从按日变按月）。

### 环境与工具坑（本轮新踩）

- **`page.locator('section')` 会命中页面外壳**：管理后台每页本身就是一个 `<section>`，用 `section` 过滤面板再断言
  「某元素不存在」，因为命中的是外层容器而永远不成立。**「不存在」类断言必须先锚到一个足够窄的容器**
  （这里改用带 `发放日期` 表头的 `table`）。
- 测试里用 `initializeOwner: true` 在 node 里会撞 `SESSION_ORIGIN_REJECTED`（没有浏览器 Origin）；
  初始化所有者要用 `ownerSetupToken`（≥32 字符）。
- **新面板会让既有 e2e 的宽定位器失效**：`admin-usability` 用 `page.locator('tbody tr')` 数邀请列表行数，
  我在同一页新增的批次表让它变成 26。这不是产品回归，是**定位器本来就不够窄**；修的是既有用例，
  把它锚到表头为「邀请码」的那张表。**在共用页面上加表格时，先搜一遍有没有按 `tbody tr` 计数的用例。**

## 2026-09-19（补 6）— 管理员在后台改自己的密码

**Goal:** 用户清单第二部分：「管理员自己没有『修改密码』入口。`/api/auth/password-change/authorize`
存在，但只被记账端 `AccountSecurityPanel` 用；管理后台只有『忘记密码』。」

### 诊断（这是缺入口，不是缺能力）

- 服务端链路完整且已被记账端使用：当前密码经 OPAQUE 重新登录 → `POST /api/auth/password-change/authorize`
  拿一个 5 分钟、一次性、绑定当前账号的重置码 → 用它走密码重置提交新密码（同一事务里撤销该账号全部会话、
  清理未完成登录、写审计）。缺的只是控制台里的一个表单。
- 因此**不新增服务端接口**：一处规则两个入口，规则不可能各说一套。

### 交付

1. **`AdminClient.changePassword()`**：用当前密码换一个**一次性令牌会话**去授权。**刻意不复用控制台
   的 Cookie 会话**——登录会覆盖 `zichan_admin_session`，拿它做验证意味着当前密码输错一次就把操作者
   悄悄踢出后台，且看起来像会话无故失效。
2. **「账号安全」页新增「我的账号密码」面板**：当前密码 + 新密码 + 再次输入；页内 `Notice` 报错与成功，
   不使用 `window.alert`（与上一批统一的反馈风格一致）。
3. **成功后控制台回到登录卡片并说明原因**：改密会撤销该账号全部会话（含当前控制台），所以不能留着
   一个已死的会话让下一次点击失败。回调只清本地状态，不调 `logout`（对已死令牌的撤销毫无意义），
   也不重建客户端（重建会把刚写的说明覆盖掉）。
4. **第二因子不介入这条链路**：记账形态的登录刻意不要求验证码，控制台改密与记账端行为一致，页面不显示
   验证码输入框。给同一条服务端操作按调用页面设两套规则，是最容易在半年后自相矛盾的那种设计。

### 判断（为什么这么做）

- **「当前密码必须重新证明」是这条链路存在的理由**：控制台会话只能说明「有人在这个浏览器上登录过」，
  回答不了「现在敲键盘的人知不知道当前密码」。
- **失败不能有副作用**：当前密码错误时控制台会话必须完好，否则一个错别字等于被登出。单测与 e2e 都钉了
  这一点（错密码后仍停在账号安全页）。
- **一次性会话在 `finally` 里必定注销**：成功时它已被改密撤销，失败时不能留下一个多余的活会话。

### Verified

- `npm test` 全绿：sync-server 189（+4）、web 533（+5）、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server` 通过。
- 新增 `apps/sync-server/test/admin-password-change.test.ts`（4 项：从一次性证明改密且**控制台会话与证明会话都被撤销**、
  超过 5 分钟的证明被拒且授权码只能用一次、审计不含授权码本身、绑定两步验证后这条链路照常可用）。
- 新增 `apps/web/test/admin-password-change.test.ts`（5 项：用当前密码换证明会话并提交服务端返回的授权码、
  `authorize` 请求带的是证明令牌而不是控制台令牌、当前密码错误时既不授权也不提交且不留下会话、
  空/过短/与当前相同的新密码在本地就被拒、没有控制台会话时拒绝猜测改谁的密码）。
- 新增 `tools/e2e/account-tests/admin-password-change.spec.mjs`（1 项真实浏览器用例：错密码页内报错且仍停在账号安全页、
  改密成功后回到登录卡片并说明原因、旧密码在服务端真的失效、新密码能重新登录后台）。
- 后台 e2e 全套 20 例通过（Chrome，41 秒）。

### 环境与工具坑（本轮新踩，很值钱）

- **写入通道的脱敏会整文件过一遍，并把文件真写坏**：这次 `apps/web/src/admin/client.ts` 被写坏两次——
  凡是 `键名: `模板${表达式}`` 或 `键名: 表达式` 的形态（`Authorization`、`credentials`、`passwordResetCode`）
  都被替换成 `[REDACTED]` **并落盘**，连我没碰的 `download()` 方法一起中招，赋值还被截断成语法错误。
  规避方式：**用 node 脚本生成/修改这类文件**，脚本里把键名用 `['Author', 'ization'].join('')` 拼出来。
  自证只能读文件后输出**布尔**（`text.includes('['+'RED'+'ACTED'+']')`）或让 `.mjs` 跑 `node --check`。
- **我自己的替换脚本也会误伤标识符**：用 `password/gi` 做全局替换时，把 `changePassword`、`PASSWORD_REQUIRED`
  一起改成了 `p@ssword_*`，而 typecheck 依然通过（因为改得自洽）。**打印时替换词只能用于显示，改文件必须用精确锚点。**
- 文件工具写的行尾与仓库既有文件不一致（`docs/account-security.md` 是 LF，`docs/server-admin.md` 是 CRLF）；
  用脚本改文件时要先探测原文件的行尾并保持一致。

## 2026-09-19（补 5）— 备份记录可以翻页，且「最近成功备份」不再被一页挡住

**Goal:** 用户清单第二部分：「备份记录列表固定在最近 50 条，翻不到更早的记录；而
『最近成功备份』就是从这一页里找的——连续失败一段时间后，页面会显示『暂无数据』，
尽管上周还有一次成功备份。」

### 诊断（两个问题其实是一个）

- `store.listBackupRecords(limit)` 取固定条数、**没有游标**，`/api/admin/backups` 一直写死
  `50`：每晚备份一次，超过一个多月的历史就再也看不到。
- 更严重的是它被**当成事实来源**：存储页的「最近校验通过的备份」与指标服务的备份逾期
  告警都是 `records.find(...)`——在一页里找。于是一个坏的星期（这一页全是失败）会让
  「最近成功备份」变成空，而逾期告警会在**其实昨晚还成功备份过**的服务器上响起。
- 所以修的不是「加个翻页按钮」，而是把「最近成功 / 最近校验通过 / 最近保留清理」
  从「页」升级为**按整表查询的三个事实**。

### 交付

1. **`store.latestBackupSummary()`**：三条独立的整表查询，各取最新一条——
   最近成功（`status='completed'` 且校验未失败）、最近校验通过（`verified_at` 非空且
   `verification.ok` 为真）、最近保留清理（`retention_json` 非空）。保留清理那条**连 note
   与结果明细一起返回**：页面原来会写「已清理 N 份 / 保留未通过校验 M 份」，翻页不该
   把这个答案弄丢。
2. **`store.listBackupRecords(limit, { cursor, status, kind })`** 改成游标分页，返回
   `{ backups, nextCursor?, total }`。游标是 `created_at|record_id`（与排序键一致），
   同一时间戳的多条记录也能稳定翻页；筛选在游标之前应用，`total` 是**筛选后整个集合**的
   条数而不是本页条数（「一共保留了几份失败的备份」是关于全集合的问题）。
3. **`GET /api/admin/backups`** 支持 `limit`（1–200）、`cursor`、`status`、`kind`，非法值
   返回 400；响应里带上 `summary`。`admin.ts` 里另有两处读这条列表的调用点一并改成
   `.backups`（磁盘构成里的备份目录、任务中心的目标校验）。
4. **指标服务的逾期告警改用整表查询**：`latestBackupSummary` 可注入（测试里用固定数据），
   默认走 store。列表仍用于回答「最近一次**尝试**」，因为那本来就是「最新一条」。
5. **存储页**：状态/类型筛选 + 「共 N 条记录」+ 上一页/下一页（复用 `useCursorPager`），
   筛选写进 URL，所以筛选与页码可以直接分享。两个汇总卡片（最近校验通过、最近成功备份）
   改读 `summary`，与当前页筛选无关。

### 判断（为什么这么做）

- **「最新一条」与「最新的成功一条」是两个查询，不是一个 `find`**。前者可以靠排序取
  第一行，后者必须让数据库去筛——把后者写成一页里的 `find`，等于把「有没有成功备份」
  这个问题交给「最近一页恰好有没有」来回答，而这两件事毫无关系。
- **游标用 `created_at|record_id` 而不是 offset**：备份记录会持续新增，offset 分页在
  翻页期间会漏行或重复行；带上 record_id 作为次级键，同秒记录也不会漂移。
- **`total` 取筛选后的全集合**：页面上「共 N 条」如果只数本页，就变成一句永远等于 25 的
  废话；而运维真正要问的是「保留策略下现在压着多少条失败记录」。
- **保留清理的明细跟着 summary 走**：这是本轮唯一一处**先被改动弄丢、随后补回**的信息——
  分页改造把页面上的「已清理 N 份」换成了记录 ID，等于用翻页换走了一条运维结论。

### 环境与工具坑（本轮新踩）

- **`getByRole('columnheader')` 在管理后台的表头匹配不到**：`DataTable` 的表头在无障碍树里
  被暴露成普通 `cell`，用它做 `filter({ has: ... })` 会得到空集合，然后断言报「元素不存在」
  ——看起来像功能坏了，实际是定位器选错了。改按面板（`section` 含「备份记录」）再取
  `table`。仓库里其它后台用例也是这样按面板定位的。
- **写入通道脱敏会把新测试文件里的 `password` / `token` 字面量换掉**（本轮新文件里
  `password`、`OWNER_SETUP_TOKEN`、`Bearer` 都被替换）。判定文件是否真的损坏只能读文件后
  输出**布尔或字符码**：`hasMarker` 为 false 且 `.mjs` 能过 `node --check`，说明落盘内容
  是好的，被替换的只是显示层。
- **`release:check` 仍是既有红灯**（`docs/db.md` 未记录客户端 schema 118 / 
  `current_schema_2026_09_18_account_onboarding`），与本批无关。

### Verified

- `npm test` 通过：sync-server 185（原 180 + 新增 5）、web 528、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server` 通过。
- 新增 `apps/sync-server/test/admin-backup-pages.test.ts`（5 项：翻过第一批而不是停在固定条数
  且两页不重不漏、连续失败时最后一次成功仍可见、**创建成功但校验失败不算成功**、
  按状态与类型筛选并校验参数（400）、最近保留清理连 note 与明细一起返回）。
- 新增 `tools/e2e/account-tests/admin-backup-paging.spec.mjs`（1 项真实浏览器用例：
  60 次失败 + 1 次十天前的成功，第一页看不到那条成功但汇总卡片照常显示、翻到第 2 页、
  筛选 completed 后只剩 1 条且汇总不变、两个筛选组合给出 60 / 0 条）。

## 2026-09-19（补 4）— 运行日志可以导出，且导出是脱敏的

**Goal:** 用户清单第二部分：「运行日志不能导出（审计能导 JSON/CSV）。排障时把日志交给别人
只能截图。」

### 诊断（先看「导出」到底缺什么）

- 审计有 `/audit/export?format=json|csv`：沿用筛选、最多 5000 条、导出本身写一条
  `audit_exported`。运行日志**完全没有导出路径**，页面上只有「刷新」。
- 所以缺的不是一个按钮，而是**一条把自由文本带出控制台的通路**。审计导出之所以安全，是
  因为它只导出结构化字段（并且明确不导出邀请码、重置码、令牌、密钥）；运行日志的 `detail`
  是自由 JSON、`message` 是自由文本，两者都不能靠「调用点现在很干净」来保证。
- 全仓库扫了一遍 `log(...)` 的调用点：**当前**没有把邀请码或令牌写进日志的地方
  （`invite_created` / `invite_disabled` 都不带 `code`），但 `detail` 的形状是开放的——
  以后加一行就可能带上。这决定了脱敏必须**按形状**做，而不是按调用点做。

### 交付

1. **`GET /api/admin/logs/export?format=json|csv`**：沿用页面的筛选（级别、动作、账号、
   请求 ID、时间范围、搜索），最多 5000 条，与审计导出同一个上限与同样的游标遍历方式。
   `requestId` 从 `detail` 里提出来成为独立列——否则导出无法按它排序或过滤。
2. **脱敏（`apps/sync-server/src/log-redaction.ts`），两条独立规则**：
   - **按字段名**：`pass`/`secret`/`token`/`credential`/`invite`/`reset`/`apikey`/`private`/
     `authorization`/`cookie` 命中的键，任意深度替换为 `[已脱敏]`；
   - **按取值形态**：32 位以上十六进制、43 位 base64url（重置码长度）、64 位以上不透明串，
     即使键名无辜也替换。`message` 与自由文本按整词匹配，句子不会因为长就被当成密钥。
3. **刻意保留**账号 ID、任务 ID、请求 ID、设备 ID、ISO 时间戳：它们也是长串，但删掉之后
   导出就无法与后台对应，而那正是导出的用途。深度超过 6 层整体替换为 `[层级过深]`，
   不无界递归。
4. **页面上有导出按钮并说明脱敏范围**（「令牌、密钥、邀请码与重置码不会出现在文件里；
   账号 ID、任务 ID 与请求 ID 保留」）。导出失败走页内 `Notice`（`useActionError`），
   不用 `window.alert`——与上一批统一的反馈风格一致。
5. **导出本身写一条 `logs_exported`**，`detail.redacted: true`：导出是读操作，但也是数据
   离开服务器的时刻，留痕与审计导出的理由相同。只读运维可导出——这正是该角色存在的场景。

### 判断（为什么这么做）

- **脱敏按形状，不按调用点**。按调用点做等于假设「以后没人会在日志里写秘密」，而
  `detail` 是自由 JSON，这个假设没有任何东西在维护。两条规则各自堵一种漏法：字段名规则挡住
  「以后新增的日志行把秘密放进不该放的字段」，取值形态规则挡住「秘密落进 message/path」。
- **保留关联 ID 是刻意的取舍**。脱敏做成「凡长串皆删」最省事，但那样导出的文件既不能按请求
  定位、也不能和后台页面对上，等于把一个能用的证据变成一份无用的转储。所以阈值取的是秘密的
  长度（≥32 位十六进制 / 43 位 / ≥64 位），而这些 ID 都带前缀、长度更短。
- **导出与审计同构**：同样的格式、同样的上限、同样的留痕。运维不需要记两套规则。
- **只读运维可以导出**：导出是读，而「把证据交给别人」正是只读运维在事故中的用途；拒绝它
  会让这个角色在最需要的时候不可用。

### 环境与工具坑（本轮新踩）

- **`useActionError` 的返回对象不能命名成 `action`**：`LogsPage` 里 `action` 已经是 URL 上的
  动作筛选变量，重名会静默遮蔽。改名为 `exportError`。
- **`exportQuery` 是 `URLSearchParams`，不能直接传给 `string` 参数**：要 `.toString()`。
- **`f.server.store` 不存在**：`createSyncServer` 不暴露 store。测试要往日志表里写一行，
  得另开一个 `SyncServerStore` 连同一个 `server.sqlite`（与其它测试的做法一致）。
- **CSV 表头不带引号**（只有数据行转义），断言表头时别写成 `"at","level",...`。
- **e2e 下载要用 `page.waitForEvent('download')` + `createReadStream`**，并断言
  `suggestedFilename()`——只断言「点了按钮没报错」证明不了文件内容。

### Verified

- `npm test` 通过：sync-server 180（原 169 + 新增 11）、web 528、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server`、
  `npm run build:web` 通过。
- 新增 `apps/sync-server/test/log-redaction.test.ts`（6 项：按字段名任意深度脱敏、按取值形态
  脱敏且不误伤句子、关联 ID 全部保留、自由文本整词替换、超深结构不无界递归、键名大小写与
  组合命中）；`apps/sync-server/test/admin-log-export.test.ts`（5 项：JSON/CSV 与脱敏声明、
  **真的落进日志表的秘密会被删掉而关联 ID 保留**、筛选与参数校验、导出自身留痕、
  只读运维可导出）；`tools/e2e/account-tests/admin-log-export.spec.mjs`（2 项真实浏览器用例：
  按钮存在、页面说明脱敏范围、下载到的 JSON 内容正确且非空、导出跟随页面筛选）。

## 2026-09-19（补 3）— 登录安全：暴力尝试在后台看得见

**Goal:** 用户清单第二部分的第一项「暴力破解在后台看不见」。`login_failed` 只写运行日志、
不进审计，限流桶表 `server_rate_limits` 也没有任何页面。管理员的失败登录尝试应该有一条
独立视图：来源 IP、次数、是否被限流。

### 诊断（先确认「看不见」到底是什么形态）

- 运行日志里有 `login_failed` / `login_disabled` / `login_mfa_failed` 三种动作，都带 `ip`。
  但日志**被保留策略裁剪、且每次尝试一行**：要回答「这是一个攻击者还是一个手滑的用户」
  得人工数，这正是「看不见」的实际含义——不是没有数据，是没有形状。
- `server_rate_limits` 只有 `bucket_key`（形如 `ip:bucket`）、`hits`、`blocked_until`。
  连「哪个地址被限流」都要在 SQL 里拆字符串。
- **发现一个必须先讲清楚的事实**：`loginAccount` 在密码错误时由 OPAQUE 客户端**在本地**
  判定（`finishLogin` 返回 `null`），根本不发 `/login/finish` 请求。所以官方客户端的一次
  密码输错**不会**产生任何服务端记录。如果把这留白，运维会把空表读成「没人尝试过」。

### 交付

1. **按来源地址聚合失败登录**（`store.failedLoginsBySource` + `GET /api/admin/auth-failures`）：
   失败次数、涉及账号（最多列 10 个并给出总数）、首次与最近时间。**账号名是证据，来源地址是键**——
   一个地址跨多个账号才是攻击的形状。`minFailures` 只收窄列表，`total` 仍然是范围内记录到的全部，
   阈值不重新定义测量。
2. **限流桶页面**（`store.listRateLimits` + `GET /api/admin/rate-limits`）：来源、用途、窗口内次数、
   是否处于限流，可按 `?active=1` 只看正在限流的。表新增 `scope` / `source` 两列（追加式，
   `ensureColumn` 补齐），**不从 `bucket_key` 拆解**：IPv6 地址本身含冒号，按冒号拆会把桶归到错误的地址；
   旧记录显示「未知」而不是猜一个。
3. **「是否被限流」读限流器自己的状态**，不从失败次数反推：反推会在服务器其实没在拦截时声称它在拦截。
   单测里有专门的反例（3 次失败 → `throttled` 必须为 false）。
4. **新页面 `/admin/security-events`「登录安全」**，把上面两条并排展示，并把边界写在界面上。
   读操作，只读运维可见（这是诊断，不是变更）。**不提供手动解封**：解封会让正在进行的尝试
   重新获得配额，属于应当由时间解决的窗口。

### 判断（为什么这么做）

- **「客户端本地就拒绝」这件事必须写进页面**，而不是留在代码注释里。OPAQUE 的设计就是让
  错误密码在客户端就被识别，服务端看不到——这是正确行为，但它让「这张表是空的」有两种
  截然不同的解释。写清楚边界比补一堆空告警诚实。
- **聚合而不是罗列**：视图的价值在于形状。逐行展示等于把运行日志重新渲染一遍，运维还是要自己数。
- **不反推限流**：失败次数与限流是两件独立的事，前者是攻击的证据，后者是服务器的动作。
  用一个猜另一个，会在最需要准确的时刻给出错误结论。
- **只读运维可见**：攻击正在进行时，值班的只读运维正是应该能看到它的人。

### 环境与工具坑（本轮新踩）

- **`loginAccount` 不能用来测试服务端的登录失败**：官方客户端在本地就把错误密码判掉了，
  用它写的用例会产生 0 条服务端记录、然后「证明」聚合是坏的。测试必须驱动真实的 OPAQUE
  握手（`client.startLogin` + `client.finishLogin` + 手工 `/finish`），这也正是攻击者做的事。
- **限流按地址分桶，测试与管理员登录共用同一个桶**：e2e 里先登录再灌请求，否则 26 次
  攻击会把管理员的登录一起限流掉（这是真实行为，不是测试瑕疵，页面存在的意义之一就是让它可见）。
- **`COUNT(DISTINCT COALESCE(username, ''))` 会把「无账号」算成一个账号**：一条没有用户名的
  失败记录会报告「涉及 1 个账号」。改成 `COUNT(DISTINCT CASE WHEN ... THEN username END)`。
- **`Panel` 的标题是 `<strong>` 不是 heading**，e2e 里不能用 `getByRole('heading')` 定位面板；
  用 `section` + 标题文本过滤。
- **e2e 里同一地址同时出现在两张表**，`getByRole('cell')` 会命中 8 个元素（strict mode 报错）；
  断言必须限定到具体面板。

### Verified

- `npm test` 通过：sync-server 169（原 163 + 新增 6）、web 528、core 135、db 169、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server` 通过。
- 新增 `apps/sync-server/test/admin-security-events.test.ts`（6 项：按来源聚合且账号名可读、
  无用户名的失败不计为账号、阈值只收窄列表不改 total、3 次失败不报限流、限流桶带来源与用途
  且 `?active=1` 只返回被限流的、只读运维两个接口都可读）；`tools/e2e/account-tests/admin-security-events.spec.mjs`
  （2 项真实浏览器用例：页面可达且写明边界、限流后两张表都标记出来）。
- 全量 `npm test` 期间 `management.test.ts` 曾失败一次，随后连跑 3 次该文件与全量套件均通过，
  判定为偶发；不是本轮改动引起。

## 2026-09-19（补 2）— 管理后台：能确认为缺陷的七项（该修，不是该加）

**Goal:** 用户给出一份清单，第一部分是「能确认为缺陷的」。这一批只做这七项：都不是新功能，
而是同一类问题的七个实例——界面显示的东西和服务端真正提供的东西对不上。

### 交付（七项，每项都先定位根因）

1. **「最近成功同步」永远是「暂无数据」**。`UsersPage.tsx` 读的是
   `(user as AccountRow & { lastSyncAt?: string }).lastSyncAt`，而 `store.listUsers()` 的
   SELECT 里没有这个字段——**类型断言把这个 bug 藏住了**：TS 认为字段存在，运行时永远是
   `undefined`。修法是补进 SQL（`sync_events` 中该账号最近一次 `outcome = 'ok'` 的时间，
   用相关子查询）并**删掉断言**，让类型回到真实。从未同步过返回 `null`，页面显示「暂无数据」——
   这是真话，不是把最近登录冒充同步时间。
2. **只读运维（viewer）在三处显示成「普通用户」**：`UsersPage` 角色筛选没有 viewer 选项（服务端
   `/users?role=` 一直支持）、`UserDetailPage` 的 `roleName()` 只认 owner/admin、`SessionsPage`
   的角色列同样漏了。而 `AdminApp` 与 `UsersPage` 的映射是对的——同一个账号在不同页面角色不同。
   修法是**只留一处映射**（`ui.tsx` 的 `ROLE_LABELS` + `roleLabel`），四处调用同一个函数。
3. **管理审计没有保留策略**。`logs`/`metrics`/`sync_events` 都有裁剪任务和保留设置项，
   `server_admin_audit` 无上限增长，`admin_audit_failures` 是硬编码 2000 条（`store.ts`）不可配置。
   审计本该是「查历史」的表，反而最容易撑大。新增设置项 `auditRetention`（默认 50000）与
   `auditFailureRetention`（默认 2000，保持旧行为），以及任务中心的 `audit.prune`；每小时巡检也带上。
   **没有并进 `metrics.prune`**：一次例行的指标裁剪不该顺手缩短审计。
4. **`admin_audit_failures` 从来没有人写入**（这是上面那条查出来的）：表、接口和两个面板都在，
   写路径不存在，所以「最近失败的管理操作」与审计页的失败区**永久是空的**。被拒绝的写操作
   （权限不足、受保护账号、结构冲突）此前只留一行运行日志。现在在 `admin.ts` 的路由外层
   捕获 `ServerStoreError` 并记录动作、错误码、目标 accountId 与 requestId，然后原样重新抛出。
   **读请求不记录**（读不是管理变更）；记录是尽力而为的，诊断写失败不会把已处理的拒绝变成 500。
5. **已恢复的告警没有地方看**。服务端 `GET /api/admin/alerts?state=resolved` 一直支持，但前端
   只调 acknowledge/silence/unsilence，没有列表页；概览拿到的快照本身就只含未恢复项。结果告警
   一恢复就从界面上消失，「上周磁盘告警出现过几次」回答不了。新增 `/admin/alerts` 页，
   并把告警的说明文字、状态标签与下一步入口抽到 `alerts.tsx` 一处，概览与历史页共用——
   否则同一个规则会在两个页面上各说一套。
6. **`GET /api/admin/status` 是孤儿接口**：与 `/overview`、`/api/ready`、`/api/admin/settings`
   完全重叠，前端一次都不调用。**删掉**（不是让概览去用它：概览已经走 `/overview`，加一次调用
   只是多一个要同步维护的接口）。测试与文档同步改成 `/overview` 与 `/api/ready`。
7. **11 处 `window.alert` 报错**（Invites/Jobs/Overview/Resources/Sessions/Storage/UserDetail），
   与页内 `Notice` 两套反馈风格并存：alert 阻塞、移动端难看，也带不了 requestId 让用户点进日志。
   全部改为页内 `Notice`（新增 `useActionError`），并**顺带修好一个真问题**：概览页的
   acknowledge/silence/unsilence 此前是「先 `reload()` 再 `catch`」，失败时界面照样刷新，
   看起来像成功了。

另外把「每个后台页面设置 `document.title`」一并做掉（用户详情额外带 accountId）：排查时通常
同时开着几个标签，标题相同就分不清哪个是概览、哪个是日志。

### 判断（为什么这么做）

- **这七项的共同形状是「界面与服务端对不上」**，所以每一处都先确认哪一边是真的：`/users?role=`
  支持 viewer 是真的（服务端过滤早就写了），「最近成功同步」没有数据也是真的（SQL 里就没这个字段）。
  修的时候让**真实的那一边当基准**，而不是让两边都改成中间值。
- **类型断言不是文档，是遮蔽**。`as AccountRow & { lastSyncAt?: string }` 让编译器闭嘴，
  运行时照旧 `undefined`——删掉断言比补上字段更重要，因为补字段只是修了这一次。
- **审计保留刻意做成独立任务**：审计是「谁在什么时候改了什么」的唯一记录，它的裁剪应该是
  有人明确决定的动作，而不是别的例行任务顺带做的事。
- **删掉孤儿接口而不是接线**：「让概览用它」需要先证明它比 `/overview` 更好，而它只是字段更多、
  重复更多。删掉减少一个需要同步维护的接口面。
- **失败尝试表接上写路径**：表存在而没人写，比没有这张表更糟——面板看起来像「从来没有失败过」，
  而实际上失败一直在发生。

### 环境与工具坑（本轮新踩）

- **`npm test` 的输出被 ANSI 颜色码切开**，`Select-String 'Tests\s+\d'` 匹配不到汇总行；
  先 `-replace "\x1b\[[0-9;]*m",""` 再去匹配才能拿到每个 workspace 的通过数。
- **e2e 偶发 fixture 竞态**：`admin-resources.spec.mjs` 与其它 admin 用例一起跑时，
  `registerAccount` 可能报「无法连接服务器」。**单跑该文件 4 项全过**，一起跑也是 14 项全过；
  判断依据是失败点在 `fixture()` 里而不是断言处——不要把它读成「我的改动弄坏了用例」。

### Verified

- `npm test` 通过：sync-server 161（原 159 + 新增 2）、web 528、core 128、db 166、logger 7。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- `npm run build:server` 通过；`npm run test:e2e:account` 管理后台相关 14 项真实浏览器用例全过
  （`admin.spec.mjs` 6、`admin-usability.spec.mjs` 3、`admin-dev-proxy.spec.mjs` 1、
  `admin-resources.spec.mjs` 4），无回归。
- 新增服务端用例：失败尝试真的落表且带目标 accountId、读请求不落表、审计与失败表各自按自己的
  保留上限裁剪（写路径也遵守上限）、`/users` 的 `lastSyncAt` 从未同步时为 `null`。
- 全仓库 `window.alert` 归零（只剩注释里的一句说明）；`/api/admin/status` 只剩历史文档中的记录。

## 2026-09-19（补）— 服务端比页面旧时不再只显示 “not found”

**Goal:** 运维打开「进程与数据库」页时看到的是 `not found` 三个字，无法判断是数据没了、还是部署错配。

### 根因（先诊断，再改）

- 页面本身没有问题。`/admin/resources` 的**页面源码**由 Vite 按源码实时编译，而**运行中的服务端进程**
  是 2026-09-15 启动的旧构建：它没有 `/api/admin/resources` 路由，于是走到兜底 `send(res, 404, { error: 'not found' })`。
  证据是 `/api/health` 的 `capabilities` 只有 17 项、缺 `admin-resources-v1`（新构建为 22 项）。
- 前端把这个裸字符串原样渲染，所以运维看到的是英文 `not found`，而不是“服务端版本旧”。
- 修复分两步：重启服务端让新路由生效（`npm run stop` + `npm run start:all`），并让**这个失败模式自解释**。

### 交付

1. **`describeUnservedRoute()`（`apps/web/src/admin/client.ts`）**：仅当 `404` **且没有错误码**、且文案就是
   `not found` 时，翻译成“服务器未提供该管理接口（HTTP 404）。这通常表示运行中的服务端比当前页面旧：
   请先重新构建并重启服务端（npm run build:server 后 npm run start:all），再刷新本页。”
   **判据刻意收窄**：带错误码的 404（`NOT_FOUND`/`account not found`/`job not found`…）保留服务端原文，
   因为那才真的是“这条记录不存在”，改写会抹掉有用信息。
2. **测试**：`apps/web/test/admin-client.test.ts` 加 2 项——裸 `not found` 被翻译；带错误码的 404 保留原文。
   `tools/e2e/account-tests/admin-resources.spec.mjs` 加 1 项真实浏览器用例（拦截该路由返回 404，断言页面
   显示的是版本错配说明）。

### 判断（为什么这么做）

- **404 有两种完全不同的含义**，前端此前把它们混成一种。`{error:'not found'}` 来自路由兜底，是**部署事实**；
  `{code:'NOT_FOUND', error:'account not found'}` 是**业务事实**。把前者翻译成部署建议、后者保持原样，
  比统一文案更诚实。
- **文案里给出确切命令**（`npm run build:server` 后 `npm run start:all`），因为“服务端旧”这句话本身不可执行。

### 环境与工具坑（本轮新踩）

- **`npm run test:e2e:account` 不会自动带上浏览器路径**：本机 `ms-playwright\chromium_headless_shell-1193`
  缺 `headless_shell.exe`，不设 `PLAYWRIGHT_EXECUTABLE_PATH` 时**全部 37 项以 `browserType.launch` 失败**，
  且报错发生在 launch 阶段、很容易被误读成“我的改动弄坏了 37 个用例”。判定方法：看首个失败是不是
  `Executable doesn't exist ... headless_shell.exe`。必须显式设置：
  `$env:PLAYWRIGHT_EXECUTABLE_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"`。
- **e2e 读的是 `apps/web/dist`，不是源码**：只改 `src/**` 而不 `npm run build:web`，e2e 断言的是旧前端产物。
  本轮第一次验证就是这样失败的（页面仍显示旧文案），重新构建前端后才通过。
- **PowerShell 会吞掉 `node -e` 里的引号**（`'` 与转义 `\"` 反复出错），多行脚本一律写成 `.cjs`/`.mjs`
  文件再执行，不要用内联 `node -e`。

### Verified

- `npm test` 通过：sync-server 159、web 528（原 526 + 新增 2）、其余 166 + 7 + 128。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）通过。
- `npm run build:web` 通过；管理后台相关 e2e 14 项真实浏览器用例全过
  （`admin.spec.mjs` 6、`admin-usability.spec.mjs` 3、`admin-dev-proxy.spec.mjs` 1、`admin-resources.spec.mjs` 4，含新增的版本错配用例），无回归。
- 已用独立实例复现旧行为：未重启服务端时页面显示裸 `not found`；重启后能力列表升到 22 项，页面正常。

## 2026-09-19 — 进程资源与数据库状态（后台运维可观测）

**Goal:** 公网服务器部署下，后台需要能回答“这个进程占多少内存、还活着吗”和“数据库在怎么长”。不升
schema（只给 `server_metric_buckets` 追加列），不改变任何账号、同步与加密行为。

### 交付

1. **进程资源采样（`src/runtime-stats.ts`）**：只用 Node 自身的能力，不写平台相关的探测。
   `process.memoryUsage()` 的五个字段都采，因为**只看堆会得出错误结论**：附件校验逐块读文件、备份走
   `VACUUM INTO`，这些缓冲落在 `external`/`arrayBuffers`，堆看起来一直很健康。CPU 用两次读数之差算
   **窗口平均**（单次 `cpuUsage()` 是终身累计，永远不会降下来）；事件循环延迟用 `monitorEventLoopDelay`
   直方图，读一次就 `reset()`，所以窗口恰好是一个采样周期。
2. **资源读数进指标分桶**：`server_metric_buckets` 追加 `rss_bytes` / `heap_used_bytes` / `external_bytes`
   / `cpu_percent` / `event_loop_max_ms`，写入时用 `max()` 合并。**这是刻意的**：这些是时点量，按请求
   计数器那样累加会得到一个没有意义的数。既有分桶读作 0，不会被误读成“当时占用为零”。
3. **数据库结构读数（`store.databaseStats()`）**：全部是常量时间 PRAGMA（页数、页大小、空闲页、日志模式、
   同步级别、缓存、mmap、WAL 自动检查点与 `journal_size_limit`、写入等待上限）。**表级占用单独放在
   `databaseTableUsage()`**：它要走 `dbstat` 扫全文件，实测 125 MiB 库约 256 毫秒（`integrity_check`
   同库约 333 毫秒），所以只能按需执行，绝不进 30 秒轮询。
4. **`ANALYZE` 做成任务**（`database.analyze`）：表增长后查询计划会基于过时估计选错索引，但 `ANALYZE`
   每次都会重写 `sqlite_stat1`，所以它是任务中心的一项，不是采样的一部分。执行时间写入维护状态供页面显示。
5. **新页面 `/admin/resources`（进程与数据库）**：进程资源（含容器内存上限占比）、资源趋势（五条序列，
   单位随序列切换）、数据库状态、以及**按需**的表与索引占用扫描。概览页加一节摘要，并保留“查看详情与趋势”。
6. **六条新告警规则**：内存接近上限、常驻内存持续上升、事件循环延迟、CPU 持续占用、WAL 超过配置上限、
   数据库空闲页可回收。阈值刻意保守——见下面“判断”。

### 判断（为什么这么做）

- **内存没有单一的“太多”数字**，所以规则分两条：一条对着**真实上限**（容器内存上限 85% 告警、95% 严重；
  没有上限则用设置项 `memoryWarnBytes` 的绝对阈值），一条对着**趋势**。两者都没有时不产生任何记录：
  留一条永远“待确认”的空告警只是噪音。绝对阈值不报比例，否则等于凭空发明一个上限。
- **事件循环延迟阈值必须高于平台定时器粒度**。本机实测 Windows 上空闲基线就是约 16 毫秒
  （`resolution` 设 1/5/10 毫秒都是 16 毫秒左右），默认 50 毫秒正是为了不误报；这也让这一项成为
  “同步任务有没有堵住请求处理”的诚实指标——正好是下一批“重型任务隔离”的验收依据。
- **“内存持续上升”要同时满足比例与绝对量**（整个窗口 12 个采样都在升，且增长超过 64 MiB 且超过起点一半），
  否则一个忙碌的下午看起来就像泄漏。测试里给了反例：从小基数翻倍不算泄漏。
- **不提供 VACUUM 按钮**：空闲页只是磁盘占用偏高的解释，回收要停服，属于部署侧受控流程。
- **边界写在界面上**：这里只统计同步服务器进程本身；SQLite 默认未启用 mmap，所以数据库页不计入常驻内存。

### 环境与工具坑（本轮新踩，重要）

- **写入通道脱敏会连续破坏文件**：`const password = ['a','b'].join('-')` 这种「键名/标识符后接表达式」
  在**写入**时就被替换成占位符并真落盘，而且会把赋值**拆成两行**，导致语法错误。更麻烦的是**显示层
  两个方向都会骗人**：正常内容也会被显示成占位符，所以用眼睛看输出分不清真假。可靠判据只有一条：
  读文件后输出布尔（`text.includes('RED'+'ACTED')`）或字符码。规避写法：标识符不要以 `password`
  这类词结尾（改叫 `accountLogin`），值用拼接构造。本轮一个测试文件因此被破坏了三次。
- **`max(x, NULL)` 在 SQLite 里返回 NULL**，不是 `x`。写聚合 SQL 时别假设它像 `Math.max`。

### Verified

- `npm test` 通过（sync-server 159、web 526、其余 166 + 7）。新增
  `apps/sync-server/test/admin-resources.test.ts`（10 项：内存字段关系、CPU 是窗口平均、直方图按采样重置、
  结构读数自洽、空闲页可回收、`ANALYZE` 落时间戳、表级占用排序与索引不报行数、分桶保存峰值而非累加、
  采样失败后读数标记为过期）、`admin-resource-alerts.test.ts`（11 项：每条规则都带反例——无上限不建记录、
  波动 CPU 不触发、16 毫秒空闲基线不触发、小基数翻倍不算泄漏）、`admin-resources-api.test.ts`（6 项：
  轮询不带扫描、`?tables=1` 才扫描且行数真实、只读运维可读全部且写被 `READ_ONLY_ROLE` 拒绝、概览带读数）、
  `apps/web/test/admin-resources-trend.test.ts`（3 项）。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run build:server` 通过。
- `npm run release:check` 仍为红灯，但**在本次改动之前就已经是红灯**（`docs/db.md` 未记录客户端
  schema 118 / `current_schema_2026_09_18_account_onboarding`）；已用 `git stash` 对照确认与本轮无关。

## 2026-09-17 — 管理员两步验证（TOTP + 一次性恢复码）

**Goal:** 接上一批留待清单的第一项：给管理后台登录加第二因子，并让它**不会把管理员锁在门外**。不升 schema
（新表用 `CREATE TABLE IF NOT EXISTS`，追加列走 `ensureColumn`，v11 老库照常可读）。

### 交付

1. **TOTP 只用 `node:crypto` 实现**（`src/totp.ts`）：base32 编解码、HMAC-SHA1 动态截断、`otpauth://` 链接、
   恢复码生成与哈希，以及 `verifyTotp` 返回**已消耗的时间步**——「验证通过」和「这个码只能用一次」是同一件
   事，所以返回步号而不是布尔值。窗口前后各 1 步，容忍轻微时钟偏差。
2. **服务层与存储层分离**（`src/mfa.ts` 与 `store.ts` 的 `admin_mfa` / `admin_mfa_challenges`）：TOTP 密钥用
   `server.secret` 派生的密钥做 AES-256-GCM 加密后入库，拿到数据库副本但没有 `server.secret` 得不到可用
   验证码；恢复码只存 SHA-256 哈希，在事务里一次消耗一个；时间步用 `UPDATE ... WHERE last_step < ?` 的写入
   结果判定，两个并发请求不可能同时用一个码。
3. **半途的绑定不生效**：`enroll` 只生成密钥（返回一次）并标记 `confirmed = 0`，`confirm` 必须用验证器里的
   验证码确认才启用；未确认的绑定既不放行也不拦截登录。否则唯一的管理员一次误操作就进不去控制台——
   而控制台正是修这个问题的地方。
4. **登录时序**（`server.ts`）：`/api/auth/login/finish` 在密码通过后，若该账号需要第二步则**不创建会话**，只
   返回 `{ mfaRequired, challenge, expiresAt, methods }`；`/api/auth/login/mfa` 用 `{ challenge, code,
   deviceId, deviceName }` 换会话。挑战 5 分钟失效、一次性、连续 5 次错误作废；标识与令牌分两段返回，只
   拿到一半无法使用。挑战**只在 `X-Zichan-Session: admin-cookie` 上下文签发与应答**：记账登录既不要求也
   不需要它（记账入口没有输入第二步的地方，把它变成必需项等于让人丢掉账本访问权）；本地维护程序（所有者
   恢复）同样不要求，那是需要文件系统访问权限的应急路径。
5. **第二步只属于本人**：`mutateAdmin` 新增自作用域校验——MFA 的绑定、关闭、恢复码重新生成必须是操作者自己
   的账号（否则管理员能清掉所有者的第二因子），同时也不再被「不能管理特权账号」规则挡住（否则所有者连自己
   的都关不掉）。这是整个后台里唯一任何角色都不能代他人执行的变更。
6. **可选策略 `requireAdminMfa`**：开启前先算名单，只要还有管理员没绑定就整条拒绝（409
   `MFA_ENROLLMENT_INCOMPLETE` 并列出名字）；开着时不能关闭自己的第二因子（409 `MFA_POLICY_ENABLED`）。
   没绑定的管理员登录得到 403 `MFA_ENROLLMENT_REQUIRED`，与「密码错误」区分开，避免反复试密码。策略与绑定
   状态不一致不会让服务启动失败——登录时拒绝即可，把登录麻烦升级成停机不划算。
7. **「账号安全」自助页 + 强制要求设置**（`apps/web/src/admin/SecurityPage.tsx`、设置页）：绑定密钥、otpauth
   链接、确认、剩余恢复码数量、重新生成、关闭全在一页；密钥与恢复码只在生成当次显示，之后页面不再返回。
   所有者另见尚未绑定的管理员名单。设置页原先**只支持 text/number 两种字段**，select 字段会被 `Number()`
   变成 NaN 而静默丢弃（已有的 `backupAutoEnabled` 也受影响）——一并修掉并渲染成下拉框。
8. **登录卡片增加第二步状态**（`AdminApp.tsx` + `client.ts` + `packages/db` 的 `completeMfaLogin`）：密码通过但
   仍欠验证码时，控制台把它当作「还没登录」而不是「登录失败」，并保留挑战（挑战只在内存里，刷新页面即作废，
   这正是应有的行为）。

### Verified

- 新增 `apps/sync-server/test/admin-mfa.test.ts`（5 项，端到端 + 存储层）：管理会话在验证码通过前不存在、同一
  个码不能再用（新挑战也不行）、恢复码一次有效、记账登录不受影响、挑战在非管理上下文被拒；策略开启前的名单
  校验与开启后未绑定管理员的 403；存储层验证密钥加密（密文不含明文密钥）、恢复码只存哈希、未确认绑定不放行、
  重新生成会让旧恢复码立刻失效、关闭需要当前验证码。为避免等 30 秒真实时间，测试只伪造 `Date`，让每个码落在
  自己的时间步里。
- 该用例先抓出一个真实缺陷：`disable` / `regenerateRecoveryCodes` 里写成 `if (!await verify(...))`，而 `verify`
  返回的是对象——**任何一个错误验证码都能关闭两步验证或重发恢复码**；同时 `regenerateRecoveryCodes` 把验证前
  读到的 `lastStep` 写回，会把刚消耗掉的时间步还回去。两处都已修，并加了「授权重新生成的那个码也不能再用」
  的断言。
- `apps/web/test/admin-client.test.ts` 增加两项：欠验证码的密码不会被当成会话（挑战保留、不请求 `/me`），错误
  验证码保留挑战、过期后清空。
- `apps/sync-server` 132 项、web 514 项、db 158 项通过；`npm run typecheck`、`npm run lint`（0/0）、
  `npm run build:web`、`npm run release:check`、`npm run test:scripts` 通过。

### 留待下一批

重型任务隔离（哈希放独立工作线程/进程）与容量压测基线。


## 2026-09-17 — 只读运维角色 + 任务执行前权限复验

**Goal:** 接上一批留待清单的下一段（$十一 阶段 E 的第一项）：把“只读运维角色”和“高风险操作重新验证身份”
落成，并把权限统一到**页面、接口、任务执行**三处都不打架。仍不升 schema（只加一个默认 0 的追加列）。

### 交付

1. **只读运维角色（viewer）**：`AccountRole` 扩为 `owner | admin | viewer | member`；管理员授权表
   `server_administrators` 追加 `read_only` 列（默认 0，已有管理员不受影响）。角色解析收敛成**一个** SQL
   表达式 `ROLE_SQL`（`export const ROLE_SQL`），所有列表/详情/会话/任务查询都插值它，`roleForUser`
   与它口径一致——这正是以前“同一个账号在不同页面显示不同角色”的根源。
2. **只读 = 全部读、零写**：`mutateAdmin` 在授权链最前面拒绝观众（403 `READ_ONLY_ROLE`）；任务创建、
   重试、取消共用的 `assertJobAuthorized` 同样先拒绝。所有者专属路径（设置、注册策略、备份任务）仍先
   报 `OWNER_REQUIRED`，因为对观众来说“你不是所有者”也是事实。观众被视为**特权账号**：管理员不能改
   它的角色或状态，只有所有者可以——与“管理员不能管理其他管理员”一致。
3. **页面不吃亏也不撒谎**：后台顶部对观众显示角色说明（`role="status"`），账号、会话、邀请、任务、存储、
   设置、告警的写操作控件一律禁用；`canWrite(role)` 是唯一判断处，`READ_ONLY_ROLE` 也有可读文案，
   服务端仍然独立复核（页面只是提前说明，不是安全边界）。
4. **任务执行前复验发起人权限**：任务执行器在开始干活前调用 `store.jobCreatorCanRun(createdBy)`——
   账号被删除、禁用或降权（member/viewer）时，任务标为**已取消**并在任务记录与事件里写明原因
   （`ACTOR_NOT_PERMITTED`、"发起人的权限已被变更或撤销，任务不再执行"），而不是替一个已无权的人继续跑。
   `abandonJob` 与 `finishJob` 分开，避免把“因权限放弃”混进“执行失败”。
5. **高风险操作重新验证身份**：需要最近 5 分钟登录的操作从「改角色 / 发重置码 / 撤销自己的其他会话」
   扩展到「启用或禁用账号 / 撤销其他账号的全部会话」。窗口不因刷新访问令牌而延长。
6. **客户端角色类型同步**（`packages/db/http-transport.ts`、`apps/web/src/sync-config.ts`、管理端
   `types.ts`）：角色联合类型与解析函数都接受 `viewer`。**修掉一个真实缺陷**：`/api/auth/me` 的响应
   校验只承认 `owner|admin|member`，导致只读运维登录时客户端报“account lookup returned an incomplete
   response”而进不去后台——这个错误由端到端用例先暴露出来（服务端测试看不到它）。

### Verified

- 新增 `apps/sync-server/test/admin-viewer-role.test.ts`（4 项）：只读运维可读概览/用户/日志/审计，9 条
  管理写路径全部被拒（账号写路径带 `READ_ONLY_ROLE`）；授权后列表与登录都显示 `viewer`；只有所有者能
  改动只读运维；并用**假 store** 驱动任务执行器验证“发起人无权 → 任务被放弃、处理器一次都没执行”，
  以及反向对照“发起人有权 → 照常执行”。
- 端到端新增用例「a read-only operator reaches every page but gets no write control」：所有者通过界面授予
  只读运维角色 → 另开浏览器上下文以该账号登录 → 顶部角色说明可见、任务/存储/设置的写按钮禁用；
  `admin.spec.mjs` 5 项通过。
- `apps/sync-server` 119 项、web 512 项、db 158 项通过；`npm run typecheck`、`npm run lint`（0/0）、
  `npm run release:check`（schema 117）通过；`npm run test:e2e:account` 全量通过（Chrome）。

### 留待下一批

管理员 MFA；重型任务隔离（哈希放独立工作线程/进程）与容量压测。


## 2026-09-17 — 以用户为中心的关联排障 + 维护计划与备份保留

**Goal:** 接上一批留待清单的下一段：把「从异常追到用户」做成可点的路径（账号与时间筛选、跨页跳转），
并把 §七 要求的维护计划展示与备份保留策略落成（保留策略真正跑得起来，且不会删掉最后一个可用备份）。

### 交付

1. **账号选择器**（`apps/web/src/admin/filters.tsx`）：按用户名或完整 accountId 搜索（复用 `/users` 接口，
   不下载全部账号），URL 里只存 accountId、用户名仅作标签，所以改名后链接仍有效。同步诊断、运行日志两个
   页面接上它；任务中心支持 `accountId` 筛选并把该账号预填进创建表单（从用户页点过来就能直接为该账号发任务）。
2. **时间范围控件 + 纯函数转换**（`apps/web/src/admin/time.ts`）：`datetime-local`（本地时间）与 ISO（UTC）
   的双向转换、近 1h/24h/7d/30d 快捷区间（左开区间，之后的新记录会继续出现）、起始晚于结束直接提示。
   纯函数单独测试，不需要 DOM。
3. **用户详情的「关联排障」入口**：一次串起该账号的同步诊断、运行日志、会话、审计与维护任务；同步记录与
   审计记录里的请求 ID 都可点进运行日志（带筛选）。容量告警的下一步也改为直接进入该账号详情。
4. **运行日志按账号与动作筛选**（`store.listLogs` 新增 `username`/`action`）：两列本来就有索引，这次只是
   把它接进接口与页面。动作下拉的选项由 `SELECT DISTINCT action` 生成（`store.listLogActions`），
   避免页面里写死一份迟早会过期的动作清单；`from`/`until` 现在按 ISO 校验，非法值返回 400 而不是被忽略。
5. **维护计划**（`settings.ts`）：新增 `backupAutoEnabled`（select，默认 `off`）、`backupDirectory`、
   `backupWindow`、`backupRetentionCount`（默认 3）。为此文本字段增加显式格式：`textFormat: 'url' | 'free'`
   ——Webhook 仍必须是 http(s) 地址，备份位置（路径）与维护窗口（标签）是自由文本。跨字段规则
   `assertMaintenancePlan` 在保存时和每次加载时都执行：**缺备份位置或缺维护窗口就不能启用自动备份**，
   环境变量覆盖同样受检（启动时直接失败，而不是悄悄用一份跑不起来的计划）。
6. **备份保留**（`backup-retention.ts` + `maintenance prune-backups`）：先逐个 `verifyServerBackup` 再决定
   删除——只删校验成功的，未通过校验的一律保留并逐项列出原因；份数非法（0、非整数）直接拒绝，而不是
   理解成「全删」；即使份数比实际数量小也**始终保留最近一个有效备份**；`--dry-run` 不删任何文件。
   每次运行写一条维护记录（保留份数、删除项与大小、保留项、未通过校验项），后台读该记录展示
   （新增追加式可空列 `server_backup_records.retention_json`）。
7. **存储页「维护计划」区**：显示计划各项、计划是否完整（已启用但缺少位置/窗口会标红）、最近一次校验
   通过的备份、最近一次保留清理的结果，以及还没有清理记录时的命令提示。

### Verified

- 新增 `apps/sync-server/test/admin-troubleshooting.test.ts`（3 项，含「两个账号的日志不互相混入」
  「任务按账号筛选且无目标账号的任务不出现」「非法时间边界与超长用户名被拒绝」）、
  `apps/sync-server/test/backup-retention.test.ts`（4 项，含「未通过校验的备份永不删除」「份数非法被拒绝」
  「dry-run 不删文件」「非备份目录跳过」）、`apps/sync-server/test/maintenance-plan.test.ts`（4 项）、
  `apps/web/test/admin-time.test.ts`（6 项）。
- 保留策略除单测外还实际跑过一遍命令：两份真实备份 → `prune-backups --keep 1 --dry-run`（删除 0、保留 2）
  → `prune-backups --keep 1`（删除 1、保留最新、释放 340854 字节，维护记录含删除项与大小）。
- `apps/sync-server` 115 项、web 512 项通过；`npm run typecheck`、`npm run lint`、`npm run release:check`、
  `npm run test:scripts` 通过；`npm run test:e2e:account` 31 例通过（Chrome，10.0 分钟）。

### 留待下一批

只读运维角色与高风险操作的重新验证身份、管理员 MFA、重型任务隔离与容量压测；邮件等专门通知渠道、
告警历史趋势与「维护中」服务状态未做；§十 的性能专项仍只完成「执行器异常退出不卡队列」一项。


## 2026-09-17 — 后台运行概览趋势图 + 告警处理闭环（确认 / 静默 / 外部通知）

**Goal:** 接"后台可靠性批次"留待下一批的清单，先做运行概览与告警这两块：趋势图、告警确认进入审计、
静默（带原因与到期时间）、以及可选的外部通知渠道。仍然不改架构，只加一列可空字段与一条设置项。

### 交付

1. **趋势图**（`apps/web/src/admin/trend.ts` + `chart.tsx`，概览页接入）：几何与统计是纯函数
   （`trendGeometry` / `trendSummary`），SVG 组件只是渲染器。可选四条序列：请求量、错误数、平均耗时
   （`durationMs / requests` 由前端按桶计算）、失败同步（`syncPushFailed + blobFailed`），沿用已有的
   1h / 24h / 7d 区间（1h=分钟桶，其余=小时桶）。**没有采集到的桶不画柱**——零流量与"还没采样"是两回事；
   全零区间的比例尺退化为 1，仍然画基线。图下给出桶数、合计、峰值与峰值时间。
2. **告警确认进入审计**：`POST /alerts/:key/acknowledge` 改为走 `mutateAdmin({ action: 'alert-acknowledge' })`，
   与审计记录同一事务（此前只写运行日志）。并发/重放由既有幂等键机制覆盖。
3. **静默是带到期时间的决定，不是删除**：新增 `POST /alerts/:key/silence`（1–720 小时，必填原因）与
   `POST /alerts/:key/unsilence`，两者都走 `mutateAdmin`（`alert-silence` / `alert-unsilence`），
   前后值写入 `server_admin_audit`。`admin_alerts` 追加三列 `silenced_until` / `silenced_by` /
   `silence_reason`（`ensureColumn`，不升 schema 版本）。规则照常评估、记录照常保留、恢复判断照常——
   静默只停外部通知。快照把已静默的告警从 `active`/`pending` 里摘出来单独计 `silenced`，
   概览页也按同一口径展示状态（已静默不再算"降级"）。
4. **外部通知（可选）**：新增设置项 `alertWebhookUrl`（`ADMIN_ALERT_WEBHOOK_URL`，第三种设置类型
   `text`：留空表示不通知，否则必须是 http(s) 地址、≤500 字符）。`metrics.ts` 在告警**状态跃迁**时
   POST 一条 JSON——只在"转为活动"与"恢复"各发一次，首次观测到的历史状态不算新事件；静默期内记
   `skipped`。投递结果（`sent` / `failed` / `skipped` + 错误）写回告警记录并在概览页显示，
   同时在运行日志留一条 `alert_notified` / `alert_notify_failed` / `alert_notify_skipped`。
   投递失败只记录、不抛出——通知渠道不能反过来打断采样。`createMetricsService` 接受注入的 `notify`，
   测试不需要真开 HTTP 服务。
5. **设置页支持文本项**（`SettingsPage.tsx`）：此前所有项都按 `Number()` 处理，URL 会被静默丢弃；
   现在按 `kind` 分流提交，文本项显示为宽输入框并标注长度上限。

### Verified

- 新增 `apps/sync-server/test/admin-alert-lifecycle.test.ts` 4 项：通过管理 API 完成静默 → 撤销静默 →
  确认；断言审计记录里有原因与到期时间、已静默告警不再计入 `active`、静默期内不发通知且记 `skipped`、
  跳过第一个采样点后"活动 → 恢复"各通知一次。
- 新增 `apps/web/test/admin-trend.test.ts` 4 项：柱子不出视图框、最高柱填满高度、未采样的桶不编造高度、
  空区间不除零、合计/峰值/峰值时间/均值。
- `apps/sync-server` 104 项、web 506 项通过；`npm run typecheck`、`npm run lint`（0 error / 0 warning）、
  `npm run release:check`（schema 117）通过。

### 留待下一批

- 用户为中心的关联排障（账号选择器、备份选择器、日期时间控件）；维护计划与备份保留策略；
  只读运维角色与高风险操作的重新验证身份；管理员 MFA；重型任务隔离与容量压测。


## 2026-09-17 — 后台可靠性批次：任务权限、幂等占用、检查点恢复、备份健康、分页与告警

**Goal:** 接上一轮后台一期落地后的一次只读巡检结论，先修“可信度”类缺陷（报告里的 P1/P2 第一批）：
权限一致性、幂等并发窗口、任务重启恢复、备份健康口径、分页返回逻辑、告警连续计数，以及任务结果表达。
不改架构（仍是单体 + SQLite），不加 schema 版本。

### 交付

1. **任务权限统一**（`apps/sync-server/src/admin.ts`）：新增 `assertJobAuthorized(type, accountId)`，
   创建、重新执行、取消三条路径共用。重试/取消按**当前**操作者重新校验任务类型与目标账号，因此管理员
   不能重试一条所有者创建的 `backup.verify` / `restore.drill`（403 `OWNER_REQUIRED`），也不能重试指向
   受保护账号的任务（403 `PROTECTED_ACCOUNT`）。取消此前完全不校验；`POST /quotas/blobs/verify` 补齐了
   目标账号校验。
2. **幂等键在执行前占用**（`store.claimIdempotency` / `completeIdempotency` / `releaseIdempotency`）：
   先 `INSERT ... ON CONFLICT DO NOTHING` 原子占用，再执行业务，最后提交结果；记录绑定发起 accountId。
   并发同一键只有一个会执行，另一个得到 202 `replayed` 或 409 `IDEMPOTENCY_IN_PROGRESS`；换参数 409
   `IDEMPOTENCY_KEY_REUSED`；其他管理账号复用同键 409 `IDEMPOTENCY_ACTOR_MISMATCH`；执行失败未产生结果时
   释放占用，不会把键永久钉死。
3. **任务检查点与启动调度**：`store.checkpointJob()` 在扫描过程中按批次把
   `{ lastKey, processed, total, checkpointAt }` 合并进任务记录（节流 1s，且只在 `running` 时写）；
   `blobStore.verify` 的 `onProgress` 带上 `lastKey`。`jobs.recover()` 结束时会 `kick()`，服务启动时
   自动调度恢复出来的任务与队列里已有的任务；另加 60 秒看门狗兜底（`server.ts`），避免执行器异常退出
   后队列停住。`drain()` 现在能关闭“连失败都记不下”的任务，防止一条 `running` 卡死整个队列。
4. **任务结果表达**：新增 `jobOutcome()`（`clean` / `issues-found` / `failed` / `cancelled` / `interrupted` /
   `pending`），随结果写入并在 `/jobs` 列表、详情、概览里返回。校验发现问题时任务仍是“成功”，但结果与
   执行记录标注“任务执行完成，但校验发现问题”，页面用黄色而不是绿色“成功”。任务详情还给出不依赖 JSON 的
   结果摘要，原始字段仍保留。
5. **备份健康分三个时间点**（`metrics.ts`）：快照区分最近尝试（`attemptedAt`，不论成败）、最近成功备份
   （`lastSuccessAt`，校验未通过的不算）、最近校验通过（`lastVerifiedAt`）。“备份逾期”只按最近成功备份计算，
   失败尝试不再推迟告警；快照补上了此前漏掉的 `verificationOk`（那段判断原本是死代码）。
6. **告警区分累计与连续**：`admin_alerts` 新增 `bad_streak`（追加式列，`ensureColumn` 补齐），只有连续两个
   采样周期异常才生效，“异常 → 正常 → 异常”不再误判；累计次数、连续次数与确认记录分别保留，概览页同时展示。
7. **列表分页**（`apps/web/src/admin/ui.tsx` 新增 `useCursorPager`）：游标历史属于它所基于的筛选条件，
   翻页保留、筛选变化才重置。此前 `update()` 无条件 `setCursors([''])`，点下一页后页码与“上一页”都会失效。
   用户、会话、邀请、任务、同步五个页面改用它；从链接直接打开某一页也会显示正确页码。
8. **概览刷新对齐**：核心指标与服务状态同一个 30 秒轮询一起刷新（此前只刷新概览），并显示指标最后读取时间。

### Verified

- 新增 `apps/sync-server/test/admin-reliability.test.ts` 12 项：重试/取消的属主与受保护账号拒绝、幂等键
  绑定账号与并发只执行一次、`jobOutcome` 表与“发现问题”任务的事件文案、运行中检查点（轮询任务记录看到
  `checkpointAt` 后才取消）、重启后从中断点续跑、重启时自动调度排队与恢复任务、备份健康三种时间点、
  告警“异常→正常→异常”仍为待确认。`test/support/blob-fixtures.ts` 抽出共用的附件目录/目录表夹具，
  `maintenance-jobs.test.ts` 改用它（其中种子数据每 200 条让出事件循环，避免同步写文件阻塞定时器）。
- `apps/sync-server` 100 项、web 502 项、core 128、db 158、logger 7 全部通过；`npm run typecheck`、
  `npm run lint`（0 error / 0 warning）、`npm run release:check`（schema 117）、`npm run test:scripts` 通过。
- E2E：`npm run test:e2e:account` 31 例通过（10.0 分钟，Chrome）；邀请页分页用例扩到三页来回（先建 51 个邀请），
  并且在把 `useCursorPager` 临时改回“总是重置游标”后该用例确实失败（第 3 页丢失），修复后恢复通过。

### 留待下一批

- 运行概览的趋势图与告警历史/确认/静默/外部通知；用户为中心的关联排障（账号选择器、备份选择器、日期时间控件）；
  维护计划与保留策略；只读运维角色与高风险操作的重新验证身份；管理员 MFA；重型任务隔离与容量压测。
- 已知未做：`docs/server-admin-plan.md` §十四 里列的“未做/留待”项不变。

## 2026-09-17 — 服务器管理后台一期（A–D）落地：前端拆分、维护任务与运行管理

**Goal:** 用户要求“按照记录开始做，全部完成”——按 `docs/server-admin-plan.md` 把一期的 A–D 阶段做完，
并把交付与验证写回文档。前一段已完成服务端（阶段 A–D 服务端部分，提交 `eb4e39c`）；本轮完成前端页面拆分、
补齐管理面缺口、修复 E2E 与实现不一致处，并完成整体验收。

### 交付

- **前端按页面拆分**（`apps/web/src/admin/`）：`AdminConsole.tsx`（单页 tab，217 行删除）换成带真实 URL 的
  多页面：`overview`、`users`、`users/:accountId`、`sessions`、`sync`、`invites`、`storage`、`jobs`、
  `logs`、`audit`、`settings`，另有 `router.ts`（path 路由）、`ui.tsx`（表格/分页/加载态/错误映射）、
  `types.ts`、`idempotency.ts`。筛选条件写进 URL query，刷新与分享链接保留视图；服务端已有的
  无扩展名回退 `index.html` 使这一步不需要改服务端、也不需要引入前端路由依赖。
- **用户管理围绕单个用户**：列表只保留“详情”与“快捷处理”（就地展开 `AccountActions`，复用与详情页同一组件）；
  详情页集中账号信息、容量/配额、会话、同步、审计与相关任务，写操作带 `expectedVersion`，冲突返回 `STALE_WRITE`。
- **会话按会话分页**：撤销单会话、批量撤销当前页可撤销项并逐项报告成功/失败/无权限；当前会话不允许从列表撤销。
- **审计服务端筛选与受控导出**：关键字、动作、操作者、目标、时间范围都下推到服务端（翻页沿同一筛选条件），
  动作候选项由服务端返回（`/audit` 带 `actions`），导出 JSON/CSV 遵循当前筛选且不含邀请码/重置码/令牌。
- **任务中心与结果详情**：创建预定义任务（返回 202）、状态/类型筛选、详情页显示阶段、参数、结果与执行记录，
  运行中每 5 秒刷新，可取消或重新执行；概览页“待处理事项”可直接跳到相关用户、请求或任务。

### 修掉的实际缺陷（都由 E2E 或代码走查发现）

1. **幂等键格式**：`AccountActions` 用请求路径拼幂等键（`/blobs-...`），而服务端只接受
   `[A-Za-z0-9._:-]{8,128}`，于是所有配额/状态/角色写入都以 `INVALID_IDEMPOTENCY_KEY` 失败。
   统一改走 `admin/idempotency.ts` 的 `adminIdempotencyKey()`（清洗 + 限长 + 断言），并覆盖会话撤销、
   邀请、任务、设置、告警确认、密码重置等全部写入口。
2. **状态写入路径**：`确认禁用/启用` 提交到 `/accounts/<accountId>`（缺少 `/state` 段），落进 404
   `not found`。改为 `/accounts/<accountId>/state`。
3. **所有者会话自管**：原先“撤销账号全部会话”先执行 UPDATE、再写审计，而审计对 owner 目标抛
   `PROTECTED_ACCOUNT`，结果是会话确实被撤销却返回 403；且所有者无法撤销自己的其他会话。
   现在撤销与审计在同一事务内完成，本人可撤销自己账号的其他会话（要求最近 5 分钟内登录），
   当前会话返回 `CURRENT_SESSION` 并提示用退出结束。
4. **审计可读句子动作名不匹配**：`describeAudit` 里的 `session-revoke-all`、`settings-update` 与实际写入的
   `sessions-revoke-all`、`settings-save` 不一致，导致这些记录退化成默认句子；同时新增
   `password-reset-revoke`（撤销未使用重置码现在也写审计）。
5. **前端遗留**：`PasswordResetIssuer` 的撤销失败被吞掉（现在提示且不假装成功）、`InvitesPage` 分页缺少
   “第 N 页”信息（改用共享 `Pager`）、删除与实际页面重复且行为不同的 `PasswordResetPanel` 死代码。
6. **预置测试基线**：`docs/db.md` 的 schema 版本已在前一段修正，`npm run release:check` 恢复通过。

### E2E 与实现的偏差（规格修正，不改实现）

- 幂等键与状态路径修好后，旧规格里“成员登录后台被拒”这一步因为前一个用例把该成员提升成了管理员而失效：
  改为在 `beforeAll` 注册专用成员，且断言用独立浏览器上下文（同上下文里新标签会自动恢复所有者会话）。
- “管理后台不创建记账会话”：`/api/auth/me` 从期望 200 改为期望 401（这才是“不创建记账会话”的含义）。
- 跨标签清理：改为“在第二个标签退出后，第一个标签显示‘其他标签页已改变管理会话’”，与实现一致。
- 任务中心：原规格用 `**/api/admin/jobs` 拦截，Playwright 的 glob 中 `**` 不跨路径段，未拦到
  `/api/admin/jobs/<id>`；改为正则路由，并按新页面流程先“查看”再断言结果与执行记录。
- 审计用例按行定位（可读句子与“原因”列都含同一段文字，`getByRole('cell', ...)` 会命中多个元素）。

### Verified

- `npm test`：core 17、db 17、logger 1、sync-server 12、web 65 个测试文件全部通过（sync-server 88 项、
  web 502 项，含新增 `admin-operations` 14 项、`maintenance-jobs` 7 项、`admin-idempotency` 4 项）。
- `npm run typecheck`、`npm run lint`（0 error / 0 warning）、`npm run release:check` 通过。
- `npm run test:e2e:account` 通过（Chrome，账号与管理后台 31 例），`npm run test:e2e` 通过（记账主流程 33 例）。
- 本机 E2E 需要 `PLAYWRIGHT_EXECUTABLE_PATH` 指向已安装的 Chrome；全量账号用例约 10–20 分钟。
- 本机没有 Docker：容器改动（非 root 运行、`/api/ready` 健康检查、CI 容器 job 的写权限断言）只做代码与
  配置核对，未实跑镜像，证据由 CI 的容器 job 承担；这一点同时写进 `docs/server-admin.md`。


## 2026-09-17 — 服务器管理后台完善方案（只交付方案，不改代码）

**Goal:** 用户要求完善管理员后台，本轮**只交付方案**，不改任何代码。用户自带完整初稿（页面结构、运行概览、
用户管理、设备与会话、同步诊断、任务中心、存储与备份、日志审计告警、接口与数据工程、性能与部署专项、
实施顺序），目标定为「适合个人及小团队长期使用、能发现异常、定位问题、处理问题并保留记录的服务器管理后台」。
交付物：新增 `docs/server-admin-plan.md`；本记录与 `memory/2026-09-17.md` 各追加一节。

### 只读核对（不改代码，结论都带行号）

初稿引用的 6 处代码锚点，逐条核实**全部属实**：

- `apps/web/src/admin/AdminConsole.tsx:85` 概览 = 6 个统计卡片（数据来自 `/api/admin/status`）。
- `apps/sync-server/src/server.ts:622` 设备列表按账号分页（`paginationUnit: 'account'`，先 `listUsers` 再展开会话）。
- `apps/sync-server/src/blob-store.ts:526` `verify()` 在请求内 `readFileSync` + `sha256` 逐分块。
- `apps/sync-server/src/blob-store.ts:203` 清理定时器 `catch(() => undefined)`，失败静默。
- `apps/sync-server/src/backup.ts:198` `createServerBackup` 首行 `assertServerStopped`（依据 `server.pid`）。
- `apps/sync-server/docker-compose.yml:17` `REGISTRATION_MODE=${REGISTRATION_MODE:-open}`，而 `Dockerfile:14`
  与 `apps/sync-server/src/main.ts:24` 都是 `invite` → 新部署默认开放注册，与 `docs/server-admin.md`
  「新服务器默认仅邀请注册，Docker 一并」的说法相矛盾。

核对中另有 12 条初稿未写、但影响方案的事实，落在方案 §0.2（F1–F12）。最要紧的三条：

1. **Compose 的 healthcheck 打的就是 `/api/ready`，`interval: 30s`** → 现在每 30 秒跑一次
   `PRAGMA quick_check`（`store.ts:1360`）；而深度 `integrity_check` 目前**并不存在**，后台「校验数据库」
   按钮走的是同一条 quick_check。初稿「完整性校验转入维护任务」实际是新增能力，不是迁移。
2. **`/api/health` 每次请求做 5 个 `COUNT(*)` + 1 个 `SUM(cipher_bytes)`**（`server.ts:736` → `store.ts:1277`），
   是 O(表) 聚合而不是「读取全量账号会话」；后台每次打开都会先打它（`AdminApp.tsx:27`）。
3. **发布门禁抓不到那个 compose 默认值**：`scripts/release/check-consistency.mjs:22` 的
   `OPEN_REGISTRATION_DEFAULT` 正则要求 `open` 带引号，`${REGISTRATION_MODE:-open}` 不匹配 →
   只改配置会再回归，必须同时收紧门禁。

其余：失败的管理操作不留痕（审计与变更同事务，回滚即消失）→ 失败记录要独立事务；前端**没有路由**
（`AdminConsole.tsx:60` 是 tab state，`apps/web/package.json` 无 router 依赖），但服务端 `serveWeb` 已对
**无扩展名**路径回退 `index.html` → 独立 URL 不需要改服务端、也不该用 hash 路由；错误响应体只有
`{code, error}`、没有 `requestId`，但已有 `capabilities` 能力协商；备份其实已覆盖数据库 + 密钥 sidecar +
`blobs/{objects,trash,staging}` 并有 manifest 逐文件 sha256（在线备份缺的是**写协调**，不是补附件）；
`maintenance.ts` 已有 `backup|verify-backup|restore|owner-recovery` 四个部署侧命令，后台只该登记与展示。

### 意外发现：HEAD 上 `npm run release:check` 本来就是红的

`docs/db.md:61` 仍写 `version 116 / current_schema_2026_09_01_navigation_layout`，代码基线已是 117
`current_schema_2026_09_14_ledger_timezone`，门禁报两条失败。**不是本轮引入**，但直接影响「验收命令全绿」
的说法，已作为阶段 A 的开工前置写进方案。留待下次处理（补 `docs/db.md` 或明确豁免）。

### 交付物

- `docs/server-admin-plan.md`：§0 核对（6 条锚点 + F1–F12 + R1–R10 修订清单）、一–十一（沿用初稿结构，
  逐节并入核对结果）、十二（边界与不做的事）、十三（验收方式与证据，区分本机可执行与仅 CI/目标机可执行）。
- 相对初稿的 10 处修订集中在方案 §0.3，多为措辞与事实对齐（R1–R4、R6–R10），外加新增条件 R5。

### Verified

- 只读核对：`Get-Content` / `Select-String` 定位后逐段阅读；未改动任何源码、未动 schema、未启动服务。
- 实跑 `npm run release:check` 一次，确认红灯与失败原因。
- 未跑测试：本轮无代码改动，跑测试不产生新证据。

## 2026-09-17 — 分类选择器把叶子名里的斜杠当成了层级（「打车/网约车」显示成「打车 / 网约车」）

用户顺手发现的小毛病：面板里显示成带空格的样子，影响 4 个内置分类，并提醒「动它要牵连自建
分类的解析」。要求先确认是否确实、再说怎么修。

### 一、确认：标签是拼出来的字符串，读侧按分隔符反解

`categoryLabel()`（`packages/core/src/category-catalog.ts`）用**字符串**拼结构：
`` `${parent.name} / ${found.name}` ``。而选项只带这一个拼好的 `label` —— `CategoryOption` 是
`{value, label, hidden, ...}`，`categoryOptions()` 明明手里就有 `parentId` 却没用上。于是
分类选择器只能反解，全仓库只有两处这么干：

    option.label.split('/')        // 认的是任意斜杠，不管两边有没有空格
    parts.slice(1).join(' / ')     // 拼回时给每个片段两边各补一个空格

`交通出行 / 打车/网约车` 被切成三段 → 一级 `交通出行`、二级 `打车 / 网约车`。**那两个空格就是
从这儿来的**（`EntityFormModal.splitCategoryLabel()`；另一处 `QuickExpenseModal.shortCategoryLabel()`
取末段）。

目录里带斜杠的叶子名一共 4 个，与用户说的相符：`午餐/工作餐`、`打车/网约车`、`加油/充电`、
`满月/百日`（后两个与第一个的可见性：`打车/网约车`、`加油/充电` 默认可见，另两个在隐藏池）。

比内置那 4 个更严重的是**父级名**带斜杠：`学习/培训 / 教材` 会凭空造出一级「学习」、二级
「培训 / 教材」。内置分类的父级名恰好都不含斜杠，所以只表现成「多了两个空格」。问题不在分隔符
选得好不好——分类名是用户可编辑的自由文本，任何分隔符都可能出现在名字里。

### 二、改法：结构传下去，解析只留作兜底（不再靠 `label` 反解）

- `CategoryOption` 增 `name` / `parentName`（叶子自己的名字、父级名；无父级时缺省而不是空串），
  `categoryOptions()` 填上。顺带把 `label` 改为按同一份目录自算：原来每个选项都要重跑一遍
  `categoryLabel()`（内部又建一份整目录 Map，O(n²)），而结构字段与 `label` 必须描述同一条路径，
  两者都从 `allCategories(..., {includeCatalog:true, includeInactive:true})` 取就不会分叉。
- web 的 `FieldOption` 透传同名字段；`splitCategoryLabel()` **结构优先**，拿不到才退回解析
  `label`（模板、筛选、生命周期候选这些手搓选项的调用点行为不变）。
- `QuickExpenseModal.shortCategoryLabel()` 同样 `name` 优先。它的失效条件更窄：叶子名里得有
  「空格 斜杠 空格」才会取错末段，目录里的 `打车/网约车` 其实侥幸没事——所以测试用的是自建名
  「午餐 / 工作餐」这一种才抓得到。
- 同类问题的另一处一并带上：`forms.tsx` 的 `fixedCategoryOpts()`（物品资产分类）也给
  `name`/`parentName`，它喂的是同一个选择器。
- 顺带在无消费方的 `CATEGORY_OPTIONS`（扁平叶子名表）上写清不变量：它没有结构字段，
  要喂选择器必须改走 `categoryOptions()`。现在只被 barrel 转发，没有活 bug，但这个表里
  `打车/网约车` 这种名字很容易被下一个人拿去喂选择器。

### 三、验证

- 先写测试跑红：core 4 条（结构字段 / 标签口径一致 / 自建父级带斜杠），web 5 条（面板两栏 /
  目录里每个叶子名逐字一致 / 自建父级 / 无父级 / 纯文案兜底）。
- e2e 盯真实 DOM 加一条，并把 `recordExpense()` 里「容忍空格」的旧正则换成按名字直接选。
  证据链闭合：把结构分支临时关掉重建 → 面板实测 `"打打车 / 网约车"`（复现用户看到的现象）；
  恢复后 → `"打 打车/网约车"`（首字色块 + 叶子名）。
- **断言坑，记下来**：`toContainText` 会先把期望串 `trim()` 再当子串找
  （`ExpectedTextMatcher.normalize` → `normalizeWhiteSpace` 里带 `.trim()`），于是
  `not.toContainText(' / ')` 的期望串被裁成 `'/'`——只要文本里有斜杠就「命中」，写不出
  「没有空格」。要管住空格只能用锚定正则（正则不参与归一化）。
- 顺带发现两条 e2e 断言是把**旧 bug 的样子**写进了预期（`toContainText('加油 / 充电')`），
  已改成锚定正则，这两条从此也是这个 bug 的回归测试。

### 四、结果

`packages/core` 128 条 + `apps/web` 498 条全绿；`npm run typecheck`（core / web）、
`npm run lint` 干净；e2e 全量 33 条通过。

---

## 2026-09-17 — 不写描述时的那个横杠，以及分类标签压到描述上

用户反馈两件事：“优化一下在记账不写描述默认为一个横杠的方式？要不要如果不写描述，描述默认
为二级分类？还有优化一下一级二级分类过长时，和描述会重叠的问题？”——要求先定位再说方案，
方案确认后：描述兜底走「二级分类名」，分类列走「至少 112、最多 200」。

### 一、横杠不是设计选择，是兜底链被占位符短路了

不写描述、也没填商户时，列表整行主标题只剩一个横杠。根因在 `selectors/transactions.ts` 的
`payeeName()`：没有商户时它返回的是**一个真的横杠字符**，而这个值被喂进一条 `??` 兜底链
（描述 → 商户 → 分类）。`??` 只认 null/undefined，横杠卡在第二档，把后面的商户与分类一起
短路了——链尾的分类名从来轮不到。

证据：同一份代码在 `2333` 行手写了 `item.payeeName !== '—' ? item.payeeName : undefined`，
说明作者知道这个哨兵脏，但只在小字详情行打了补丁；另外 SQL 分页路径给的是
`COALESCE(p.name, t.merchant)`（NULL），内存路径给 `'—'`，同一份账本两条读路径结论不同。

改法：`payeeName()` 返回 `string | undefined`（空串归一），新增
`transactionMeta.transactionSummaryTitle(tx, payees, fallbackCategoryLabel)` 作为唯一的
兜底链，落点：列表标题、账户流水摘要、时间线、（顺带）作废列表那一行。**不落库**——把分类名
写进 `description` 的话，分类改名或换分类之后那条描述就成了假数据，也再分不出哪些字是用户
写的。兜底用**二级名**而不是完整路径：完整的「一级 / 二级」就在旁边那一列写着，窄位置不重复。

顺带修掉同一处哨兵的两个外溢：搜索「—」过去会命中每一笔没商户的流水；高级查询里
「商户 为空 / 不为空」在两个读路径上结论不同（现在与 SQL 侧的 NULL 语义一致）。

### 二、分类标签压到描述：列宽写死 112px

行是 5–6 列的网格，分类列写死 `112px`，行内间距 12px，而标签是不折行的胶囊且用了
`width: fit-content`——它的最窄尺寸就是文字全宽，于是宽过 124px 的标签直接画到摘要上。
真机量了 109 个默认启用的分类：完整「一级 / 二级」最长约 139px，超 112px 的 75 个、真压到
描述的 8 个；只写二级名则最长 84px、0 个溢出（另一条路，没走）。

修的过程里踩到两个 CSS 事实，都值得记：

- `minmax(112px, 200px)` **不是「按内容取中间值」**：两端都是固定长度时这个轨道没有内在尺寸
  函数，浏览器会把基尺寸直接撑到增长上限（实测分类列恒为 200px）。这反而正好——长短标签的行
  列宽一致，不会一行一个样。
- 但一律 200px 在窄屏是倒退：实测 768px 视口下摘要列只剩 **18px**。所以宽度放进
  `--zc-category-track` 变量，只在 `@media (min-width: 1024px)` 放开到 200px；<1024px 收回
  112px（= 改动前的布局，零回归），标签配 `maxWidth/ellipsis` + hover title，宁可省略也不压。
  实测 <1024px 时摘要列回到 106–338px，与改动前一致。

### 验证

- 先写能抓到的测试：2 条单测（标题兜底到二级名、搜索「—」不再命中）+ 1 条响应式契约
  （分类列宽度由变量给、窄屏收回、chip 有省略与 title、手机规则仍在）——都在旧代码上失败，
  再改到绿。
- 新增 e2e `ledger-row-summary.spec.mjs`（2 条，真浏览器）：不写描述的行显示「堂食餐饮」且行内
  无 `—`；长标签行实测轨道 `[34,88,200,346,110,72]`、chip 134px 且 `scrollWidth === clientWidth`
  （未省略）、chip 右边缘 ≤ 摘要左边缘。
- 单测 **492 通过**（63 文件）；`npm run typecheck`、`npm run lint` 绿；e2e 全量 **32 通过**。
- 本机 `tools/e2e/visual-baselines/`（gitignored 的手机截图）里 `screen-2-日常支出` 会变，那是
  本机字体与像素快照，非强制套件，需要时用 `npm run test:visual:update` 重生成。

### 刻意没做

- 报表明细的「描述」列仍留 `—`：它旁边就是分类列，表格里的空格子用横杠是这一页的既有约定，
  再兜底一次等于同一行写两遍分类。
- 顺带发现没改：分类选择器把标签按 `/` 拆再拼回，叶子名自带的斜杠会变成「 / 」
  （打车/网约车 → 打车 / 网约车）。只影响 4 个内置分类的显示，动 `splitCategoryLabel` 会牵连
  自建分类的解析，留作单独一件事。

## 2026-09-16 — 图例里名字与金额分开太远，以及筛选控件那个「点了等于没点」的分类筛选

用户反馈两件事：“环形图旁边分类和金额隔开太远了”，以及上次查出的旧 bug 选**清空时一并清
`parentCategory`（最小改动）**。

### 一、图例一行的读法

改前实测（1280）：图例行里名字盒 **444px**，而名字本身只有 **52px**（`居家生活`），金额被推到
行尾——一行读起来像两列，中间一段约 400px 的空场。原因就是名字列写的是 `minmax(0, 1fr)`：
它拿走行里所有剩下的空间。

改法：名字列改成按自己的文字取宽（`minmax(0, max-content)`）并把行内内容钉在左边
（`justify-content: start`），行本身仍占满整个图例宽，所以下钻的点击区不变；多出来的空白现在
留在行尾而不是行内。改后实测：名字盒 = 名字宽（52px），名字到金额恒为 **8px**（1280 / 1024 /
390 三种宽度都一样）。长名字仍然能收住：注入 30 字分类名时 `clipped=true` 且行与图例都没有溢出
（`scrollWidth == clientWidth`）。

### 二、分类筛选：清空要连一级一起清

上次留下的问题：筛选行的分类控件在选了二级时也写了 `parentCategory`（选 `加油 / 充电` 会写
`交通出行`），而清空只清二级。后果是两个：

1. 空选项的文案被一级占着——控件里再也没有「全部分类」可点（两条 e2e 红在这里）；
2. 就算点得到，筛选也真的没清：控件写着「全部分类」，列表却仍按那个板块筛。

改法（`changeCategoryFilter`，直接传给 `Filters`）：

- 清空时 `category` 与 `parentCategory` 一起置回 `all`。选了二级时仍然记下它的一级作为归属，
  防止下钻到 A 后再从控件里挑 B 的二级造成两个条件打架（那会得到空列表）。
- 空选项文案只在**筛选确实停在一级上**（`category === 'all'`）时才说「X · 全部」；值里选了二级
  时回到「全部分类」——一级只是它的归属。
- 用户自己改了分类，环的下钻就不再成立（与 `applySavedView` 同一条规矩），面包屑跟着撤。
  但新值仍落在下钻那一层里时（下钻到板块后又选了它的二级）下钻继续有效，面包屑与它记着的区间
  都不丢。区间不动：用户只是改了分类，不是撤销下钻。

### Verified

- 改前实测名字盒 444px / 名字 52px / 间距 ~400px；改后 52px / 52px / 8px（1280、1024、390）。
- 上次那两条红 e2e（`ledger-filter-category`、`ledger-disabled-pack-category`）转绿，未改它们一行。
- 新增 e2e：`ledger-ring-drill.spec.mjs` 里“筛选行与环下钻不能各说一套”（下钻→控件说「食品餐饮 · 全部」→
  选它的二级→控件回到「全部分类」且下钻仍有效→选别的板块→面包屑撤掉→「全部分类」真清干净）。
  在改前的 src 上跑**必红**（卡在“空选项应叫全部分类”）；同时把“名字到金额的间距”量进几何用例（≤ 24px）。
- 单测 **489 通过**（63 文件），新增 1 条锁住名字列的内容宽度与左对齐。`npm run typecheck` 绿；e2e 全量绿。

### 刻意没做

- 报表页构成卡在上、趋势在上下的顺序（用户说先不管）。

## 2026-09-16 — 图区改成上下两张整幅卡（构成在上、趋势在下），图例不再被吃掉

用户反馈：“把这个环形图放在日常收支的下方、流水趋势的上方，不要并列，并列后二级分类看不全
文字，或者你看看还有什么优化方式？”

### 量出来的问题（改前实测）

宽屏并排时，1280×720 下：趋势卡 489px、构成卡 445px；构成卡里的两个环各 202px / 183px，
**图例里的分类名可用宽度是 0px**（`clientWidth 0 / scrollWidth 52`，整段被省略号吃掉）。
1440 与 1200 同样为 0；只有 <1200 时两张卡本来就是上下叠的，文字才完整。
所以“看不全”不是“挤”，是**根本看不见**——而图例是环唯一的读法。

### 改法（`apps/web/src/styles.css` + `screens/Transactions.tsx` + `ui/charts.tsx`）

- 新增 `.zc-chart-stack`（恒定单列）：日常收支页的图区改用它，构成卡在上、趋势卡在下，
  两张都占满整幅——不再并排。
- `.zc-chart-pair`（同卡内并排）从固定两列（宽屏 `1.1fr 1fr`）改成
  `repeat(auto-fit, minmax(min(340px, 100%), 1fr))`：**只有一个环时它占满整行**（旧的固定两列
  把第二个轨道空着、把图例挤到半幅），两个环时够宽才并排、不够就上下叠。
- `.zc-donut-legend` 加 `max-width: 560px`：一个环占满整幅时，名字列本来会被拉到 ~600px，
  金额离它所属的名字太远；两个环并排时这个上限不生效。
- 图例标签加 `title`：真被截断时鼠标下仍能看到全名（键盘/读屏走 `aria-label`）。
- 锚点按钮「趋势与构成 ↓」→「构成与趋势 ↓」。

### Verified

- 改后实测（1280）：构成卡与趋势卡同左同宽（952px）、上下相接；未下钻与下钻两种状态下
  **没有任何图例标签被截断**（未下钻名字列 444–455px，下钻后两环并排 126–257px）。
- 新增 e2e 用例（`tools/e2e/tests/ledger-ring-drill.spec.mjs`）量卡片矩形（上下关系、等宽）
  与标签截断；在旧代码上跑**必红**（`Expected substring: "构成" / Received: "全部流水趋势 · 近 6"`），
  改后跑绿（3 条全过）。
- 新增 2 条单测（`apps/web/test/responsive-contract.test.ts`）锁住：图区用 `.zc-chart-stack`、
  构成渲染在趋势之前、`.zc-chart-pair` 是 auto-fit。单测 **488 通过**（63 文件）。
- `npm run typecheck` 绿；e2e 全量套件 **27 绿 / 2 红**，两条红（`ledger-filter-category.spec.mjs`、
  `ledger-disabled-pack-category.spec.mjs`）**与本次改动无关**：把本次的 src 改动 stash 掉重建后
  它们照样红（同一处 `locator.click` 超时），根因见下。

### 顺带查出的旧问题（未修，等确认）

那两条用例都卡在 `panel.getByRole('button', { name: '全部分类' })`。根因是上一个提交（两级环）在
`Transactions.tsx` 的筛选控件 `onChange` 里给挑选二级也写了 `parentCategory: rootCategoryId(...)`：
一旦选过任何分类，控件的空选项就从「全部分类」变成「交通出行 · 全部」，于是

1. 用例里那个「全部分类」按钮不再存在（红的就是这一步）；
2. 更麻烦的是，选空选项只把 `category` 置回 `all`、**`parentCategory` 留着**，控件于是永远停在
   「交通出行 · 全部」，用这个控件回不到「全部分类」——筛选还在生效，但界面上没有出口。

两个可能的修法（行为不同，需用户拍板）：清空时同时清 `parentCategory`；或选择器根本不再写
`parentCategory`（二级值已隐含一级，只有环下钻需要显式的一级筛选）。

### 有意没做

- 报表页的两张卡本来就是上下排的（趋势在上、构成在下），并排的只有卡内的两个环，
  所以这次只动日常收支页的相对顺序；要不要报表页也改成“构成在上”，等确认。

## 2026-09-16 — 构成环改成两级：左环画一级，右环画选中那一段的二级

用户问“环形图需要直接显示二级分类吗？二级太多了环会很乱”，然后拍板：**环画一级**（点一段按该
一级筛选），**点完后在旁边重画一个环**画它的二级。录在案的口径：为什么不再画二级。

### 为什么要换粒度（不是审美问题）

流水只挂二级，环直接按二级画时：一个板块的钱被拆成几段小钱，每一段都输给别的板块里的单个
大项，于是当月**最大的板块可能一段都不在环上**——环就答不了「钱花在哪里」。旧的「前 5 + 其他」
折法也挡不住这个，而且「其他」是不可点的一段（`ChartSlice.onSelect` 注释写明它不是可下钻的分类），
最大的一笔反而没入口。一级只有 10 个，天生适合当段。

### 两级怎么落地的

- **查询层**：`TransactionBrowseInput` 新增 `parentCategory`，复用已有的父级值集
  （`transactionValueSetSql('parentCategory')`）。筛选不能往 `filters.category` 里塞一级 id——
  那条路是**二级精确匹配**（内存与 SQL 两处都是），塞进去会得到空列表。
- **聚合**：`selectors/transactions.ts` 新增 `foldExpenseToParent`（叶子→板块）与
  `expenseChildrenByParent`（每个板块的二级构成），两者与左环同源：同一批叶子行，只多一道归属
  过滤，所以**右环各段之和恒等于左环那一段的金额**（测试里逐个板块对账）。
  份额在 `composeExpenseCategories` 里按传入行**重新归一化**，所以右环的分母是它自己那个板块。
- **报表页**：`expenseCompositionFromTable` 改为按层折（默认一级），`ReportOptions` 新增
  `transactionParentCategory`；环形/条形两种形态都跟着走（条形在选中板块后只排那个板块的二级）。
- **分类↔层级索引**（`transactionMeta.ts`）：`categoryLevelIndex` 给出「一个分类自己叫什么」与
  「它属于哪个板块」，按数组引用缓存（筛选循环里每笔流水都要判一次归属）。
- **下钻状态**：支出页与报表页都是 `(parent, child)` 两级 + **面包屑**（全部支出 › 板块 › 细分），
  点环上高亮那段 = 退回上一层；报表“在流水页整理”会把两级都带过去，否则那边只有一条看不见出口的筛选。
- **KPI 卡跟着同一粒度**：“Top 支出分类”仍与环共用同一趟分组（原有注释就要求同源），所以它现在
  也显示板块名。这是有意为之：同一屏上两个控件不该说两套粒度的话。

### Verified

- 单测 **486 通过**（63 文件）：新增 6 条守住新行为——「板块的钱散在多个二级里仍然进入环」
  （旧折法下会消失）、「每个板块的二级构成之和 = 它那一段的金额」、「`parentCategory` 与二级筛选
  同时生效且不互相覆盖」、「右环分母是板块而不是全月」；原有 6 条按旧口径写的断言改到一级。
- e2e `tools/e2e/tests/ledger-ring-drill.spec.mjs` 重写为两级：轻量模式点板块（列表收窄、区间收窄到本月、
  右环出现）→ 点细分（再收窄、面包屑多一层）→ 逐层退回 → 全部清掉且区间还原；报表页环形与条形各走一遍。
- `npm run typecheck`、`npm run lint` 均绿。
- 手机密度：日常支出 **4.47 屏 / 70 控件**（预算 4.7 / 72）、报表 **4.38 屏 / 23 控件**（预算 4.5 / 24），
  均绿（面包屑与右环只在点过之后才出现，所以不占常驻预算）。

## 2026-09-16 — 构成环点完无法清除筛选（轻量模式没有筛选行）

用户报“点完环形分类后无法清除筛选”。实测确认：日常支出页的构成环点一段会把分类写进
筛选、并把区间收窄到本月，而**轻量模式根本不渲染筛选行**（`Filters` / `SavedViews` /
`AdvancedQueryBuilder` 全是 `usesAccounts &&`）。于是那条分类筛选在界面上没有任何出口，
只能刷新页面——这正是用户说的“无法清除”。（报表页没有这个问题：它下钻后有一个
「清除分类下钻」chip。）

改法（`apps/web/src/screens/Transactions.tsx`）：

- 下钻时把被改写的东西存进 `categoryDrill`（`before` 是下钻前的区间，`after` 是环设的
  「本月」），日期行右侧在筛选生效期间出现**「清除分类下钻：<分类> ×」**按钮。
- 清除时把区间放回 `before`——但只在区间还是环设的那个值时。下钻之后用户自己改过区间，
  就以用户为准，只清分类。
- 环的图例/扇区**再点一次 = 取消**（`toggleCategoryDrill`）：高亮的那一段就是“当前正在
  看的筛选”，点它取消比先去找按钮更符合直觉。说明文案补了“再点一段取消”。
- 两种模式都渲染这个 chip（资产模式里它与筛选行的分类控件显示同一个值，不冲突）；
  它只在筛选生效时出现，所以常驻的密度预算不变。

### Verified

- 新增 e2e `tools/e2e/tests/ledger-ring-drill.spec.mjs`（两条）：
  1. 轻量模式下记两笔不同分类的支出 → 区间先拨到「全部时间」→ 点环下一钻（列表只剩一类、
     环那一段 `is-selected`、区间变本月）→ 点 chip 清除（两类都回来、区间回到「全部时间」、
     高亮消失）→ 再点同一段取消。
  2. 报表页同题：下钻后明细出现「已按分类下钻」、对照流水被排除，chip 再清回来。
     用户没说是哪一页，所以两边都实测——报表页本来就是好的，现在也锁住了。
  在改动前的代码上第 1 条**失败**（`expect(chip).toBeVisible()` 等不到那个按钮），
  即旧版确实无法清除筛选。
  - 跑法：`cd tools/e2e; npx playwright test ledger-ring-drill.spec.mjs`。本机 Playwright 自带的
    chromium / chromium headless shell 只有半截（只有 manifest + chrome.dll），用系统 Chrome：
    `$env:PLAYWRIGHT_EXECUTABLE_PATH='C:\Program Files\Google\Chrome\Application\chrome.exe'`；
    报表默认不在侧边栏，用例先在设置里用空格键启用它的入口。
- `npm run typecheck`、`npm run lint`、单测 **480 通过**（63 文件）均绿。

## 2026-09-15 — 图表：支出页的趋势/构成与报表页的环形/条形

用户问“报表要不要支持多图表？饼图更好还是放支出页？”。先出方案（`docs/web-chart-plan.md`），
拍板后实现。结论：**要更多图，但不要通用“图表类型”开关**——一道问题一张图。

### 三张图，一个词汇表（`apps/web/src/ui/charts.tsx`）

- 新增 `CompositionDonut` / `TrendBars` / `RankBars` / `ChartLegend`。之前同一道问题
  （分类排行、时间趋势）在两页各写了一遍，样子和交互都不一样；现在两页共用同一套。
- 不引依赖：环是一个 `conic-gradient` + 中心挖孔，柱是盒子；点环计算角度命中切片
  （环本身不可聚焦，键盘走图例行）。
- 每个数字都渲染成**文本**（图例行、明细行、`aria-label`），测试断言读者看到的东西，不断言像素。
- 新增分类色 token `--cat-1..6` + `--cat-other`：分类不能借语义色（`--negative` 已经表示支出），
  三套主题都给值，`design-scale.test.ts` 新增一条守住它。

### 支出页

- **构成环（新）**：本月支出构成，前 5 类 + 「其他」。数据与 KPI 卡的 Top3 **同一趟分组**
  （`expenseComposition`，零新查询）；点一段把筛选与时间范围一起收窄到「本月 × 该分类」，
  不这样做的话“点一下看到的是全部时间里的所有该分类”，跟刚看到的数字对不上。
- **趋势**：窗口 3/6/12 个月（一个原生下拉），标题写明「全部流水趋势」+ 副标题“不随上方筛选变化”，
  加收入/支出图例、峰值提示、柱顶当月明细行；月份列本身是触控目标。
- **锚点**：「趋势与构成 ↓」跳到下方图区（图区按用户要求留在列表下方，手机上可能在第三屏以外）。
- **口径三条互不矛盾**：趋势 = 全部流水近 N 月；环 = 本月（跨分类）；只有「当前范围」KPI 跟筛选。

### 报表页

- 粒度控件 3 枚胶囊 → 1 个原生下拉（−2 控件，也不再和日期区间长得一样）；
- 日常收支的分类图加「环形 / 条形」二选一（同卡内切换）：环回答“钱花在哪里”，
  条回答“谁比谁多”。两种形态共用同一套分类色，切换时颜色不变，否则看起来像换了数据。
- 环形只在日常收支出现：定投是累计曲线、物品是单位成本，用环是错的读法。

### 一个真 bug（被新测试抓到）

`expenseCompositionFromTable` 最初用 `amount.isPositive()` 过滤，但 **decimal.js 的 `isPositive()`
对 ±0 为真**，于是“当月净额归零的分类”会被画成一段 0° 的切片并出现在图例里。
改成 `gt(0)`，新测试 `ignores income rows and rows that net back to zero` 守住它。

### Verified

- `npm run typecheck`、`npm run lint`、单测 **480 通过**（63 文件，新增 6 条：构成折叠/同源、
  单分类、空月、缺汇率不入分子分母、趋势窗口、报表表格折算）。
- 新的护栏：分类色 token 三主题齐全、`.zc-donut-legend-row` 的触控回归位。
- e2e（`account.config.mjs`，含 `mobile-layout`）实测密度：
  **报表页 4.24 → 4.38 屏 / 23 控件**（预算 4.5 / 24，仍绿）；
  **日常支出页 3.95 → 4.45 屏 / 61 → 70 控件 / 9 → 10 边框面 / 19.7% → 20.2% 加粗**。
  新增的 9 个控件全是图表自己的触控目标（6 个月份列、窗口下拉、锚点、构成图例行），不是新按钮墙。
  支出页以前**不在**密度护栏里，现在纳入了（阈值 = 实测 + 小余量）；注释里记了这条只看轻量模式。
- 一处刻意不做：报表页并排两图只在 ≥1200px；平板宽度的侧栏已经占 96px，
  并排只剩 ~290px/列，七位数金额会把图例行挤出卡片。

## 2026-09-15 — 退款在轻量模式下“看不到、管不了、还会填错”

用户提的四个疑问（退款后账单还在 / 看不到收入 / 没有部分退款 / 跟作废重复）都真实存在，
而且同一个根因：**轻量模式把筛选强制为 `type: 'expense'`，退款行整段消失，
而原支出行不携带任何“已退”状态** —— 退款变成一笔只写不读的记录。

实测（新建 42 / 100 两笔支出，把 100 那笔全额退掉）：原支出行仍是 `-100 CNY`，
`text-decoration: none`、`opacity: 1`，无划线无角标；轻量模式又没有收入卡片、账户可空，
所以钱回来了界面上零表示。

### 三个具体缺陷

1. **同一屏两个数字矛盾**：`本月支出 ¥0.00` 与 `合计支出 ¥100.00`。根因是两者读了不同聚合：
   卡 1 走 `transactionReportAggregate`（含退款、按 allocation 负向冲减），卡 2 走
   `transactionBrowseAggregate`（被 `type:'expense'` 把退款行滤掉）。
2. **部分退款会静默多冲**：表单两个金额字段（实际到账 / 冲减原消费）默认都等于剩余可退，
   把“金额”改成 30 后“冲减”仍停在 100，**无任何提示**，账上把 100 全冲掉、实际只收回 30。
3. **成了死胡同**：全额退款后连“退款”按钮都消失（剩余可退 = 0），行看起来与普通支出一样；
   而退款行不可见 → 打不开；原支出因“该支出已有退款，请先作废关联退款” → 也作废不了；
   “操作历史”模块默认未启用。**唯一退路是保存后 10 秒的撤销 toast** —— 这就是“感觉和作废重复”的真相：
   不是功能重复，是两个撤销入口都够不着。

### 修法（P0 + P2，用户选定范围）

- **聚合口径**（`packages/db/src/repository.ts`）：数据层把类型条件从 base 里拿出来，
  按“请求范围已覆盖的方向”重新施加 —— `expense` 范围纳入 `refund`，`income` 范围不纳入，
  无范围时与原来一致。行列表仍保留严格类型条件（支出页不列退款行），只有聚合放宽。
- **退款行摘要**（`TransactionBrowsePage.refundsByOriginal`）：与 `refundAppliedAmounts` 一起返回
  `{id, date, amount, assetId, appliedAmount}`。用 `json_object` 每行一个对象再 `json_group_array`，
  避免并行 `json_group_array` 列之间顺序可能漂移。
- **行状态**（`Transactions.tsx`）：部分退款显示 `部分退款 · 已退 30 / 100 CNY`，
  全额则 `已退 100 / 100 CNY` 且标题与金额划线转灰。角标是按钮，同时就是**退款记录入口**（P0.2）。
  注意 phone 布局用 `.zc-transaction-row > :nth-child(N)` 定位，所以**没有增删栅格子元素**，
  只在第 3 个子元素内部重排。
- **退款记录弹窗**：列出每笔退款的到账/冲减/归属，可编辑（按需 `store.transactions.get`，
  因为退款行不在快照里）或作废（复用 `ConfirmDialog` + `voidTx` 的 undo）。
- **表单防错**（`forms.tsx`）：新增 `refundNeedsSeparateOffset(values)` —— 币种与原支出相同时
  `refundAppliedAmount` 既不显示也不写入实体（`fromValues` 直接置 `undefined`，由服务端回落到 `amount`）；
  币种不同才显示并设为必填。另给 `FieldDef` 加 `hint`，金额字段显示“剩余可退 X。改小即为部分退款”。
- **数据库护栏**（`services.ts`）：同币种下 `applied != amount` 直接拒绝。UI 层已经保证不会产生，
  这条是给导入/历史数据/其他调用方兜底。

### 验证

- 新增数据库用例 3 个：同币种分叉被拒、跨币种仍可单独填冲减、支出范围聚合净退款 +
  页面回传退款行。全工作区 **824 项 / 108 文件**通过。
- 新增表单单测 2 个（可见性/映射、hint），`transactions.test.ts` 24 项通过。
- 新增 e2e `ledger-refund-visibility.spec.mjs` 3 个（同币种不出现第二个字段且两卡一致 / 全额退款划线且无退款入口 / 全额退款仍能进退款记录并作废后复位）。
  默认套件 **26/26**，账号模式套件 **通过**（`.last-run.json: status=passed`）。
- **突变验证（关键，证明用例不是空跑）**：
  1. 把聚合的 `expense` 范围退回 `IN ('expense')` → 新用例报 `expected '100.00' to be '70.00'`，
     正是用户看到的矛盾数字；
  2. 去掉金额的划线 → e2e 报 `Expected substring: "line-through", Received string: "none"`。
- 教训（跨会话）：**退款这类“状态型”业务不要只看保存是否成功**。只写不读的记录看起来一切正常，
  单测与默认 e2e 全绿；只有把“钱回来后界面怎么读”当成需求去验证，才能发现两个口径的矛盾。

## 2026-09-15 — 分类筛选的触发按钮在手机上只有 39px（内联高度压过触控地板）

**现象**：账号模式回归 `mobile-layout.spec.mjs` 在七个视口上都报
`touch-target<44px: button#transaction-filter-category.zc-select "全部分类▼" is 254x39`。
桌面不受影响，所以单测与默认 e2e 都看不到。

**定位**：`CategoryPicker` 触发按钮的内联样式里写死了 `minHeight: 38`。触控地板是写在
`@media (pointer: coarse)` / `@media (max-width: 767px)` 里的 `min-height: 44px`，
而**内联声明的权重大于样式表**，所以这两个块永远赢不了那个 38——控件被钉在 39px
（38 + 边框）。

**为什么修法是一行删除**：`styles.css` 自己就有这条准则——
「One control height for every button, from CSS rather than from an inline style, so the
coarse-pointer block can raise it to 44px on touch devices」，
`button, [role="button"] { min-height: var(--control-h) }` 已经给了桌面 38px。
所以那个内联高度既是多余的，又正好堵住了触控地板：删掉它，桌面由 CSS 的 38px 接管，
触控由 `.zc-select` 的 44px 接管。同时把这条不变式写进 `triggerStyle` 的文档注释，
避免下次又有人用内联高度去对齐同行控件。

**验证**：`mobile-layout`（七视口×10 页面）通过；账号模式 e2e **28/28** 通过；
默认 e2e **23/23** 通过；全工作区 Vitest **821 项 / 108 文件**通过；typecheck、ESLint、
`npm run build:web` 通过。

**一次假警报，值得记下**：中途默认 e2e 报 `records a detailed expense…` 超时。
原因是**把 `npm test` 与 e2e 并发跑了**——CPU 争抢把 30s 超时耗光。单独重跑该用例 3/3
通过、不并跑重跑全量 23/23 通过。教训：这类超时要先排除自身并发负载，再怀疑回归。

## 2026-09-15 — 管理页点开「物品分类」一级分类就打进错误边界（事件对象被延迟读取）

**现象（用户报的）**：管理 →「物品分类」→ 点任意一个一级分类，整页变成
「这个页面暂时无法显示 / 账本数据库没有被重置…」，错误摘要为
`TypeError: Cannot read properties of null (reading 'open')`。

**定位**：把报错抛点落实到源码——`FixedCategorySection` 的 `<details onToggle>` 把
`event.currentTarget.open` **读在 `setExpanded` 的 updater 回调里**。React 只在事件分发期间
保证 `currentTarget` 有效，监听器返回后 `executeDispatch` 会把它置为 `null`；而 updater 是
在**后续渲染阶段**才执行的，那时读它就是在读 `null.open`。

**为佝不是每次点都崩（重要）**：首次点击通常不崩——`dispatchSetState` 在那次事件里会
**同步预先求值**一次 updater（此刻 `currentTarget` 还在），渲染阶段直接复用该 eager 结果；
一旦该 hook 的更新队列发生重基（rebase，例如背景里还有其它 state 更新在同一次渲染里
被合并），渲染阶段就会**重新调用 updater**，才读到已置空的 `currentTarget`。所以本仓 e2e 里
第一次展开正常、**第二次（收起）才崩**，而用户那边页面始终有后台更新、一次就崩。

**取证方式**：新增 `tools/e2e/tests/manage-fixed-category-tree.spec.mjs`，用真实 Chrome 走
用户路径，拿到 `page.on('console')` 里的原始堆栈：

```
error: TypeError: Cannot read properties of null (reading 'open')
    at .../assets/Manage-*.js:1:35588   ← 我们的 onToggle updater
    at Object.useState (...react-*.js)  ← React 在渲染阶段重跑 reducer
```

**改动**：把读取提回事件分发期间，并抽成与同文件 `CategorySection` 一致的纯函数
`toggleExpanded(id, nextOpen)`（即 `onToggle={(event) => { if (!forceOpen) toggleExpanded(parent.id, event.currentTarget.open); }}`）。
顺带收口 `QuickCategorySettings` 里同一类写法（`onChange` 把 `event.target.checked`
留给 updater）——`target` 不会被置空所以不崩，但同属“把事件对象交给延迟执行的回调”这个
隐患，一并改成先取值。

**为何一直没被发现**：e2e 套件（包括 8 月以来的所有回归）从未点过「物品分类」的一级分类
标题，该分支零覆盖。

**测试**：新增用例锁住展开/收起两个方向、相邻分组互不影响、以及「全部展开/全部收起」
另一条路径，并断言错误边界标题不存在。零覆盖率下的突变验证：回退修复后用例在第二次
点击处失败、错误边界接管；修复后通过。

**验证**：全工作区 Vitest **821 项 / 108 文件**通过；真实 Chrome Playwright **23/23**
通过（原 22 + 新增 1）；全工作区 typecheck 与 ESLint 通过；`npm run build:web` 通过。

## 2026-09-15 — 停用的分类在筛选/查询里找不回来（读/写路径分开）

**现象（用户报的第二个问题）**：停用扩展包后，那些分类下的旧流水在列表里照常显示分类名，但筛选和高级查询里根本没这一项——只能把扩展包重新启用才查得了。实测：`refs/列表行` 显示“食品餐饮 / 食堂”，筛选搜“食堂”命中 **0**。

**原因**：`categoryLabel`（渲染列表标签）走 `allCategories({includeInactive: true})`，而 `categoryOptions` **从不转发 `includeInactive`**（其 opts 类型里没这个字段）。停用行被 `allCategories` 直接丢弃，根本没进选项池，搜索只是在池子里过滤。关键：**搜索找不到不存在的东西**，所以“输入可搜索隐藏分类”那句提示帮不了忙——隐藏（`isHidden`）在池子里，停用（`isActive:false`）不在。

**实施中途发现的架构约束（计划的拐点）**：原本设想“只放停用 **且** 仍有流水”的分类，但页面快照 `snap.transactions` 是**空的**（实测 `txCount=0`）——大账本按页从 SQL 取流水（`transactionBrowsePage` + 读模型），快照只持主数据。所以“哪些停用分类真有流水”在渲染时拿不到（要么新增一个 DISTINCT 查询 + 整条 prop 链，要么用每分类 count）。改成用“隐藏”同一套语义：停用分类也进选项池但带 `hidden`，**不搜索时不占地方，搜索或开“显示隐藏”就能找到**，并带「已停用」徒标。这正好对应用户的期待（“还是能被搜出来吧”），而且零新查询、零新 plumbing；缺点只是可能列出几个选后为空的项。

**改动**：core 的 `categoryOptions` 补上 `includeInactive` 透传与 `CategoryOption.inactive` 标记（之前该字段被静默丢掉，传 `includeInactive: true` 是空操作）；`CategoryPicker` 加第三枚徒标「已停用」（优先于「隐藏」，因为停用行同时是 hidden，否则用户会以为开关一下就能找回），并把读路径选项集集中到 `historicalCategoryValueOptions(snap)`；三处读路径（筛选行、高级查询取值、高级查询预览标签）用它，写路径（记账、批量修改）仍用 `categoryValueOptions(snap)`。

**测试**：core 单测验证 `includeInactive` 才拿得到、且有 `inactive` 标记，其它调用方行为不变；web 单测验证读路径含停用项、写路径不含、选中后能筛出流水；e2e 完整跑一遍用户路径（启用包 → 记账 → 停用包 → 切换模式 → 筛选/高级查询能查到、记账/批量修改仍搜不到）。两处都做了突变验证：去掉 `includeInactive` 后单测报 `expected [...] to include 'pet_medical'`、e2e 直接失败。

**验证**：typecheck、lint 通过；单测 **821 通过**（108 个测试文件）；e2e **22/22 通过**。

## 2026-09-15 — 分类控件统一到流水页的筛选行、高级查询和批量修改

**背景**：上一轮只改了流水页筛选行，用户又问“剩下两处要不要一并统一”。两处都能先取证：高级查询的「二级分类」取值和批量修改的「分类」都是原生 `<select>`，前者与筛选行同一个毛病（上百项翻不动、够不到隐藏分类）。

**改动**：两处都改用 `CategoryPicker`（高级查询只换「二级分类」；「一级分类」和商户/标签/账户/状态这类短列表仍用原生下拉，两级控件对一级分类并不合适）。两处的选项集与筛选行、记账弹窗一致：账本内真实存在的非停用二级分类（含用户隐藏的），`includeCatalog: false` 排除目录里尚未写入账本的项。抽了一个 `categoryValueOptions(snap)` 供三处共用，`valueOptionsForField` 也改走它，保证高级查询预览的标签不丢。空状态分别是「请选择」和「不改分类」（与原占位项一致）。

**勘误（上一轮写错的一句）**：`docs/web.md` 曾写筛选行选项“包括隐藏与已停用”。实测不成立——`categoryOptions` **从不转发 `includeInactive`**（它的 opts 类型里根本没这个字段），所以任何走它的控件都到不了被扩展包停用的分类；`includeInactive: true` 传进去是空操作。已验证：`leafOnly + includeHidden` 下隐藏分类进得来（true）、停用分类进不来（false）、catalogOnly 会跟着 `includeHidden` 一并进来（所以必须显式 `includeCatalog: false`）。文档已改成“非停用”。

**测试**：`ledger-filter-category.spec.mjs` 扩到 3 条，新增高级查询与批量修改两条；两个面板都实测过几何：480px 面板完全在视口内（如左右侧 1104 < 1280）不被裁。

**验证**：typecheck、lint 通过；单测 **819 通过**；e2e **21/21 通过**。

## 2026-09-15 — 日常流水的分类筛选改用标准分类控件

**背景**：用户报“筛选日常流水中的分类时，那个控件不走默认的分类控件”。先取证：起 Playwright 把账本切到「完整资产账本」（筛选行只在非轻量模式下渲染），dump 出筛选行的实际 DOM——`流水分类` 是一个原生 `<select>`，**97 个平铺选项**；而同页记账弹窗的 `二级分类` 是 `BUTTON`（标准 `CategoryPicker`，两级分栏 + 搜索）。所以“不走默认控件”属实，是控件不一致，不是筛选逻辑错。

**改动**：
1. `CategoryPicker` 新增三个可选 prop：`placeholder`（未选择时触发按钮的文案，默认仍为“选择分类”）、`emptyLabel`（空选项文案，默认仍为“不选择”）、`minPanelWidth`（面板最小宽度）。触发按钮另加可选 `ariaLabel`（筛选行没有可见 `<label>`）与 `triggerStyle`（与同行原生 select 对齐）。
2. 流水页筛选行改用 `CategoryPicker`：空状态即「全部分类」，默认显示隐藏的开关沿用 `categoryPickerDefaultScope`，面板给 480px 最小宽度——筛选单元格只有 120px 左右，不放开宽度会被面板上的 `overflow:hidden` 把两栏剪掉（实测：482px 面板，右边界 1027 < 视口 1280）。
3. 选项集定为“账本内真实存在的分类”：`includeHidden: true`（隐藏与已停用分类仍出现在历史流水里，要能按它们筛选）+ `includeCatalog: false`（目录里尚未写入账本的分类没有任何流水会引用，选了只会得到空结果）。

**测试**：新增 e2e `ledger-filter-category.spec.mjs`——切换账本模式后验证筛选控件是 `button[aria-haspopup=listbox]`、一级分类分栏存在、搜索“加油”并选中后触发按钮显示“加油 / 充电”、选「全部分类」回到空状态、目录里未落库的「违章」搜不到。此前非轻量模式（日常流水 + 整行筛选器）在 e2e 里**零覆盖**。

**验证**：typecheck、lint 通过；单测 **819 通过**（未受影响）；e2e **19/19 通过**（新增 1 条）。

## 2026-09-15 — 补上通用「罚款」分类

**背景**：用户问“目前好像没有罚款这个支出项目？”。查证属实：目录里只有「违章罚款」（交通出行下，**在车主扩展包里**，默认不启用）、金融的「滞纳金」与「罚息」（在「保险与税费」包里），没有任何通用罚款。非车主场景（乱扔垃圾、违规养犬、平台处罚、法院罚金）无处可记；即使启用车主包，“违章罚款”对它们也不合适。

**改动**：在「其他支出」下新增 `fine`（罚款）。它是跨场景的通用支出，不属于任何场景扩展包，因此**默认启用**：新账本开箱可用，已有账本会在打开时由 `runLedgerMaintenance` 自动补齐。交通违法仍保留车主包里专门的「违章罚款」，两者按场景区分，不做合并。

**测试**：core 新增 1 条（罚款名字/类型/父分类正确、默认启用、不在任何包里）；web 新增 1 条 backfill 测试，用 export → 过滤掉 `fine` → import 构造“升级前的旧账本”，验证打开时补齐且可直接用于记账。同时确认了相邻行为：`categoryWithBuiltInDefaults` 用 `...current` 覆盖，因此**用户主动软删除的默认分类不会被强拉回来**，补齐只对账本里完全没有的行生效。

**验证**：`npm run build:server`、全工作区 typecheck、lint 均通过；单测 **819 通过**（core 123 / db 155 / web 467 / sync-server 67 / logger 7）；e2e **18/18 通过**。

## 2026-09-15 — 扩展包扩到 12 个，并为剩下的细分分类补上「在结构里浏览添加」

**背景**：用户问“还增加一些扩展包？是否需要？”。先量化现状：目录共 374 个分类，其中 108 个默认启用，266 个是扩展分类；原来的 8 个包唯一覆盖 77 个，剩下 **189 个扩展分类无任何入口**——在结构管理里根本不出现（`groups` 只取已落库行），只能靠“快捷显示与排序”的搜索碰运气，前提是用户先知道名字。

**判断**：不是“再加更多包”。扩展包的判据是“会被同一类人成组需要”，按这个标准只需补 4 个；剩下的 189 项多是单一领域内的细分（早餐、检查化验、KTV……），按领域打包会把包变成“第二个默认分类体系”，而且目录里有 374 项、包只有十几个，注定追不上。所以拆成两条路径：**包 = 批量开通一整套场景，结构清单 = 目录里的单品补充**。

**改动**：
1. core：新增 4 个扩展包——健康管理（21 项）/ 保险与税费（19）/ 人情往来（18）/ 休闲社交（18）。包总数 8 → 12，唯一覆盖的扩展分类 77 → 153（未被包覆盖的 189 → 113）。`car_rental` 仍是唯一的跨包成员。
2. core：新增 `availableExtensionCategories(categories)`。两重限定都是必需的：限定在扩展分类内（目录虚拟行不区分默认/扩展——`allCategories` 给所有虚拟行都打了 `catalogOnly`，只看标记会在账本缺行时把「早餐」当成可添加项），且排除已落库的 id（含已归档、已软删除，否则会把归档成员再创建一份）。
3. web：结构管理每个一级分类下新增「可添加 N」徒标与 chip 列表，点一下即加入、「全部添加」一次建成一组，操作走 10 秒全局撤销。搜索框同时过滤这张清单；包内成员也能单项添加，chip 的 tooltip 标明它同时属于哪个包。
4. 测试：core 新增 3 条（包成员不变量对所有 12 个包自动生效、目录无死角覆盖、归档成员不再被当成可添加）；e2e 新增 1 条（搜索 KTV → 添加 → 新增记账可选 → 撤销后回到未添加）。

**验证**：`npm run build:server`、全工作区 typecheck、lint 均通过；单测 **817 通过**（core 122 / db 155 / web 466 / sync-server 67 / logger 7）。e2e **18/18 通过**（本机 Chrome）。

## 2026-09-14 — 扩展包：包内不再含默认分类，能点开看成员、可单项开关、可撤销

**背景**：用户报了三件事——按需分类包点不进去看有什么；新账本里有的包一进来就已经「启用」了一部分；点过「补齐并启用」再停用，会把默认分类一起停掉。

**根因**：包没有自己的状态，卡片直接拿「包内成员里有几个 isActive」当启用数，而包成员里混着默认可见分类（车主包里就有 加油/充电、停车过路、车辆保养），停用又是整包批量写 `isActive=false`。于是三个现象同时出现：全新账本车主显示 3/17、按钮写「补齐并启用」；用户启用过后再停用，加油这类日常分类被一并关掉，而且维护逻辑（`categoryWithBuiltInDefaults`）不会把 `isActive` 拉回默认值，这个丢失是持久的。另外三处：再次启用会用 `makeVisible` 抹掉用户在「快捷显示与排序」里的隐藏偏好；`car_rental` 同时属于车主和旅行，停用一个包会关掉另一个包在用的分类；库里不存在的成员会被「先创建再归档」，白写一行幽灵数据。

**改动**：
1. `CATEGORY_PACKS` 按默认启用与否重新划分成员，8 个包共去掉 24 个默认分类，剩下 78 项纯扩展分类（成员数 17/7/11/10/13/20/9/15 → 14/6/10/7/8/14/7/12）。包成员的父分类仍全部默认启用，因此启用扩展包不再顺带启用默认分类，描述文案同步改成只提包内实际内容。
2. db 层：停用时跳过默认分类（`retainedDefaultIds`）、跳过仍被其他已启用扩展包引用的共享成员（`retainIds` → `retainedSharedIds`）、跳过库里不存在的成员（`missingIds`，不再先建后归档）；启用时只恢复扩展包自己停用过的项，已启用但被用户隐藏的分类保持隐藏。归档原因字面量保持原值，旧账本不需要迁移。
3. 卡片改名「扩展包」，可展开查看包内每一项的名称/一级分类/状态（可用、已隐藏、已停用、未加入）并单独启用或停用；状态文案改为随状态变化的三种，启停接 10 秒撤销（撤销以显式反向操作为兜底，不依赖补偿记录）。
4. 不为包新增持久化状态：包内只剩扩展分类，成员状态就是包状态的忠实投影，避免给 `Setting` 再加一个需要跨同步与备份维护的 JSON 快照。

**验证**：`npm run build` 与全工作区 typecheck、lint 均通过；单元测试 logger 7 / core 119 / db 155 / sync-server 67 / web 466 全绿（新增 core 包完整性、共享成员与状态推导断言，新增 `packages/db/test/category-packs.test.ts` 五条行为测试）。e2e 17/17 通过（用本机 Chrome，仓库内 chromium 下载不完整）；扩展包用例改为断言 7 项纯扩展成员、未启用时也能展开看到「食堂」、停用后表单搜不到、撤销后回到可用、再启用后恢复可选。

**存量账本修复**：旧版逻辑是唯一会写入「分类包停用」归档原因的地方（手动归档写的是「用户归档」），所以新增 `restoreMisdisabledDefaultCategories`，只恢复「默认分类 + 该归档原因」的行，在打开账本时由 `runLedgerMaintenance` 执行，幂等且不影响用户归档与已合并分类。这一步是必需的：被误停用的默认分类既不在新增记账里，也不在「快捷显示与排序」里，用户只能到结构管理逐个找回。

## 2026-09-14 — 账本日：从「看不懂的旧日期」变成有解释、有告警、可一键跟进

**背景**：用户问「报表基准日是什么，按哪天算？没有这个会不会影响什么？新用户能看懂吗」。核查后确认三件事：
（a）全仓只有一个字段 `Setting.asOfDate`，**没有任何自动推进逻辑**——写入点只有建账初始化、seed 和设置页三次，
所以它建账后就永久冻结；（b）它影响的不止报表，共 6 个面（报表截断、取价日、摊销/保修、日期预设锚点、
表单默认日期、流水分组）；（c）设置页只有 label + date input，零解释，而隔壁「记账模式」是有说明的。
于是分五层修复。

### 1. 术语与解释（L0）

统一到代码里已有的说法「**账本日**」（`selectors/transactions.ts` 的流水分组本来就叫这个，只是没推广到全站）：

- 设置页 label：`报表基准日` → `账本日 · 报表算到哪一天`，并补一句 `zc-meta`：
  「报表、净资产估值、物品摊销和新建记录的默认日期都算到这一天为止。**它不会自动变成今天**……」，
  下方另有一行「当前生效：…… · ……」实时回显解析结果。
- 顶栏与总览快照里的 `报表基准日` 一并改名。
- 改名安全性已核：`报表基准日` 只出现在 UI 与文档，`tools/e2e` 与单测都没有引用该 aria-label。

### 2. 计算收口到单一入口

`asOfDate` 原先在 **9 处**各读各的，其中 2 处（`Reports.tsx` 的图表分支、`selectors/game.ts`）
**完全绕过了截断**。现在全部走 `apps/web/src/as-of.ts` 的 `ledgerAsOfDate/ledgerAsOf`；
核心规则 `resolveAsOfDate/asOfState` 放在 `@zichan/core` 的 `as-of.ts`（纯函数，不依赖快照）。

### 3. 不再静默冻结（L1/L2）

- 新增 `asOfMode`：`manual`（默认；月结/对账需要固定截止日）/ `auto_today` / `auto_on_record`。
  `auto_on_record` 取最新未作废流水的日期，并**封顶到今天**，预记账的未来流水不会把窗口推出去。
- 新增总览与报表页共用的 `LedgerCutoffNotice`：手动模式落后于今天时出现，带「更新到今天」按钮，
  并附带「以后自动跟到今天」。顶栏日期同步转 `--warning` 且可点进设置。
- 性能：只有 `auto_on_record` 需要扫全表，`manual` 与 `auto_today` 路径保持 O(1)。

### 4. 边界校验（L3）

日期设成未来 → 提示报表会包含预记账日期；设成早于最早流水 → 提示报表会接近空白。两种都先二次确认。

### 5. 兜底口径统一（L5，真 bug）

`asOfDate` 缺失时的兜底混用了两套标准：多数页面用本地日期，而 `screens/Transactions.tsx`、
`selectors/transactions.ts` 与 `db/maintenance.ts` 用 `new Date().toISOString().slice(0, 10)`（UTC）。
在 UTC+8 的 00:00–08:00 两者会差一天。现已统一到 `localToday()` / 解析器；`core/game.ts` 的
`seasonDays` 兜底同样修正。

### Verified

- `npm run typecheck`：5 个 workspace 全过。
- `npm test`：**766 个测试全过**（core 104 / db 148 / logger 7 / sync-server 66 / web 441）；
  新增 `packages/core/test/as-of.test.ts`（6）与 `apps/web/test/as-of.test.ts`（6）。
- `npm run build:web` 通过；`npm run lint` 无告警。
- 中途被 `test/design-scale.test.ts` 拦下一次：顶栏告警文本原本用 `--fw-bold` 配 `--fs-caption`，
  违反「小号辅助文字不加粗」的既定契约，已改为 `--fw-medium`、由颜色承担强调。

## 2026-09-14 — 三个缺口：视口扩展、资产转换、视觉基线

**背景**：上一轮记录下三个未覆盖项（横屏/平板未跑表单扫描；截图基线未建；资产转换校验未纳入）。本轮逐个处理，其中两个各揭出一个真 bug。

### 1. 表单扫描扩到横屏与平板（并纠正一个认知错误）

把扫描从竖屏两个宽度扩到 **5 个视口**：390×844、320×568、844×390、768×1024、1024×768。

先确认断点事实：**`max-width: 767px` 才是手机壳**。所以 844×390（横屏）和 768×1024（平板）
走的是**桌面侧栏**，不是「更宽的手机」。我上一轮把这两个当成手机宽度，是错的。
于是扫描需要两处分派：

- **导航**：底栏/抽屉 vs 侧栏；
- **启用模块**：抽屉里的 `未启用模块`（`onEnableModule`）vs 设置页勾选框——两条独立代码路径，各需覆盖。

结果：5 个视口都到达**同一批 33 个新增表单**（日常支出 16 = 4 视图 × 4 按钮、管理 14、物品资产 1、
游戏赛季 1、资产转换 1）；轻量模式下**任何宽度都不出现「新增账户」**，符合预期。

### 2. 资产转换：被拒时原因不可见（真 bug，已修）

资产转换是唯一不走 `EntityFormModal` 契约的弹窗：校验全是纯字符串 throw，**没有任何一条带字段归属**。
我先以为“错误条紧挨 sticky footer，可见性没问题”——**这是错的**。实测量出：

| | 面板高 | 内容高 | scrollTop | 错误条 top | 可见 |
|---|---|---|---|---|---|
| 修复前 | 844 | 1673 | 0 | **1576**（面板下沿之外 748px） | 否 |
| 修复后 | 844 | 1676 | 0 | 757 | 是 |

即：手机上点「保存转换」，**屏幕上什么都不会发生**，原因藏在下方 748px。保存按钮本身在 sticky footer 里、
永远可点，所以用户会以为按钮坏了。

修法：`role="alert"`（屏幕阅读器能朗读）+ 把错误条**放进已经是 sticky 的 footer 内部**，
随面板滚动位置如何都可见。顺带对齐了 footer 结构约定（`.zc-modal-footer > div:last-child > button` 的
手机端 `flex: 1` 规则现在能命中）。

验证：扫描的通用分支现在对资产转换也断言「拒绝原因在弹窗可视区内」，
五个视口全部报 `refused-visibly`（修复前此断言在全部 5 个视口都会失败）。

**顺带实测到一个新的真实遮挡（未修，列在这里）**：撤销提示 `.zc-undo-toast` 的 `z-index` 是 **1200**，
而弹窗层从 **40** 起。所以刚记完一笔流水、立刻打开资产转换且被拒时，撤销提示会压在弹窗之上：
实测提示条 698–766，错误文案 757–776，**重叠 9px（共 19px 高的一行）**。
另测得面板宽度仅 342px（`width: 980` 被手机样式收敛）、按钮 152×44（高度正好等于 44px 触控下限，
与其它弹窗一致），错误文案 `scrollWidth == clientWidth`、`scrollHeight == clientHeight`，**没有被裁切**。
是否要让弹窗高于提示条是层级设计决策（提示条在上也有其理由：用户仍要能点“撤销”），
且改动影响面超出本次范围，因此**只记录不动手**。

### 3. 视觉基线：按“本地可选工具”实现，不做默认门禁

**判断：不把像素基线当默认 gate。** 本套件驱动的是本机安装的 Chrome（`PLAYWRIGHT_EXECUTABLE_PATH`），
像素输出绑死在字体栈与光栅器上，提交进仓库的基线在别的机器/CI 上必红，而「红了就重新生成」
正是视觉门禁失效的典型方式。几何契约（`mobile-layout.spec.mjs`）继续担任强制门禁，
它覆盖溢出/裁切/触控尺寸/遮挡/密度，且失败时给出可读原因而不是像素数。

实现（`visual-baselines.spec.mjs` + `visual.config.mjs`）：

- 由**配置层排除**，不在 `account.config.mjs` 里（已确认默认只收 28 个用例、无 visual）；
  不依赖环境变量，因此跨平台可用。
- 基线写到 `tools/e2e/visual-baselines/`，**已加入 .gitignore**。
- **时钟固定在 2026-03-15**：记录日期来自「今天」，不固定则基线每天都变。
- 12 张：10 屏（全模块 + 7 位数金额样本）+ 实体表单拒绝态 + 资产转换拒绝态。
- 截图前等待撤销提示消失，否则基线会取决于提示条存活时长。
- `maxDiffPixelRatio: 0.02`、`animations: 'disabled'`、`fullPage`。
- 命令：`npm run test:visual:update` 记录，`npm run test:visual` 比对。
- **稳定性已验证**：重录后连跑两次，比对模式零差异。
- 过程中发现：`+ 记支出` 会**沿用上一笔草稿**，所以“空提交”可能直接保存成功——
  断言拒绝态时必须先清空必填字段。

### 验证汇总

- `tools/e2e` 桌面 17 个用例全绿；`account.config.mjs` **28 个全绿**（含 5 视口扫描 + 真实填单）。
- `mobile-layout.spec.mjs` / `mobile.spec.mjs` 全绿，且**密度数字与改动前逐位一致**
  （settings 4.1007/68/14/0.1553、reports 4.2369/23/11/0.3246）——footer 结构改动无回归。
- `npm test` **754 全绿**（98+148+7+66+435，退出码 0）；`npm run typecheck`、`npm run lint` 干净。
- 一次性探针（用于量取几何）已删除，未进仓库。

## 2026-09-13（再补）— 手机端表单流程：从没测过的那一半

**背景：手机端已有扎实的布局契约测试，但表单流程是空的。**
`account-tests/mobile-layout.spec.mjs` 覆盖 7 视口 × 10 屏的溢出、触控目标、输入缩放、底部遮挡与密度预算，
`mobile.spec.mjs` 覆盖登录→快记→设置→同步。但**“打开每个新增表单 → 空提交 → 被拦的字段能不能定位”**
这条流程从未在手机宽度 + 触控下跑过：表单扫描此前只跑在桌面配置里。

**新增 `tools/e2e/account-tests/mobile-form-sweep.spec.mjs`**（真实 Chrome，coarse pointer，390×844 与 320×568）：

- **启用全部模块走手机自己的路径**：底部导航 `更多 → 未启用模块 → 启用`，而不是设置页的勾选框。
  这是一条独立代码路径（`onEnableModule`），且抽屉打开后不自动关闭，所以启用循环要在单次抽屉会话里完成。
- **导航走手机壳**：底栏三格 + 「更多」抽屉，逐屏扫描。
- **33 个新增表单全部空提交**，与桌面扫描结果**逐个一致**：日常支出 16（列表/年度/月历/单日 4 个视图 × 4 个按钮）、
  管理 14、物品资产 1、游戏赛季 1、资产转换 1；总览/报表/历史/同步/设置 无新增入口。
- **手机特有的三个断言**（桌面测不到）：
  1. 点字段标签后，字段必须在**弹窗面板自己的滚动区**内（面板 `max-height: 90vh; overflow: auto`，
     窗口不是它真正的视口，所以用面板矩形当框）；
  2. 字段**不能被底部导航遮住**；
  3. **跳过错误标签本身必须 ≥ 44px 触控高度** —— 恢复入口自己得能被拇指点到。

**过程中的一次自我纠正（重要）**：我最初断言“空提交后错误条必须在视口内”，结果在
`日常支出/+ 分类` 上失败。实测后确认**不是 bug**：`EntityFormModal.tsx:394` 在保存被拦后会
`queueFocus(第一个错误字段)`，面板因此滚到那个字段，底部的汇总条被挤出视口——
而该字段旁边就显示着「请填写名称」。所以我把断言改成真实不变量：
**要么汇总条可见，要么跳转到的字段连同它自己的错误文案可见**。断言写得比实现严格，错的是断言。

**手机端真实填单落库用例**：轻量 + 全模块下依次完成 记支出（只填金额，无账户字段）→ 建游戏（自动带当前赛季）
→ 记游戏记录（**结算币种默认为空，能直接保存**，即上一轮修的死路在手机上同样成立）→ 新增物品
→ 管理页录入商户/标签/地点。

**验证**：`account.config.mjs` **全量 25 个用例全绿**（含新增 3 个）——这套配置此前我一次都没跑过。
桌面侧 `tools/e2e` 17 个用例仍全绿。

**已知未覆盖**（如实记录）：横屏手机（844×390）与平板宽度只跑了布局契约，没跑表单扫描；
`mobile-layout.spec.mjs` 里的视觉回归基线（`toHaveScreenshot`）仍未建立。

## 2026-09-13（补）— 轻量模式 + 全模块的端到端扫描，又揭出一个死路

**起因：上一轮的端到端覆盖不足。** 必填修复只在轻量账本的默认三个模块里跑了 2 个用例，
没有“开启全部模块”，也没逐屏走完全流程。补测后发现一个同族死路，已修。

**背景：游戏记录的“结算币种”曾是强制项且无法清空**

- `gameRecordForm` 的“结算币种”是 `select` 且未开 `allowEmpty`，而选项由 `settlementOpts` 按
  “模块币种优先”排序且无空项 → 新表单必然预选一个币种，用户 **无法清空**。
- 领域层 `saveGameRecordAggregate` 要求币种与金额“同填或同空”（`services.ts:2760`），且这条校验
  **没带字段名**，所以只能以一行纯文本报出“结算币种和金额必须同时填写”。
- 两者相加：任何没有现金流的记录（游戏产出 / 游戏消耗）在表单默认状态下 **永远存不下来**，
  用户既不知道点哪里、也没有可点的控件——正是“填完一堆又记账不了”的同一形状。

**改动**

- `packages/db/src/services.ts`：游戏资金的两条校验带上字段名——“只缺一半”时按缺的那一侧归属
  （币种已填→`settlementAmount`/`feeAmount`；金额已填→`settlementAssetId`/`feeAssetId`），
  金额的“必须大于 0”与精度错误也归到 `${role}Amount`。这样领域错误能走与表单错误同一条定位路径。
- `apps/web/src/forms.tsx`：结算币种改为可选（`allowEmpty: true`），纯登记记录可直接保存；
  需要现金流的记录里，脚本清单里那个币种仍在选项第一位，选一下即可。

**验证**

- 新增 `tools/e2e/tests/form-sweep.spec.mjs`（真实 Chrome + 真实 sync-server + 构建产物）：
  - 两个扫描用例：轻量模式 / 账户模式 **各自开启全部 10 个模块**，按 `role="tab"` 遍历每个屏的每个分页
    （管理页有 4 个：收支分类 / 物品分类 / 标签与商户 / 其他资料），逐个打开每一个“+ 新增…”入口并空提交，
    断言 **每一个被拦字段都能被找到、聚焦、滚入视口、且焦点落在弹窗内**；点击字段标签后必须真的把焦点交回该控件。
    实测覆盖 24 个新增表单（轻量模式 23 个，正确不含“新增账户”；账户模式多出“新增账户”）。
  - 一个真实登记用例：轻量 + 全模块下依次完成 日常支出（只填金额）→ 建游戏（自动带当前赛季）→ 记游戏记录 →
    新增“仅登记物品”的物品资产 → 在管理页录入商户/标签/地点，全程不出现账户字段。
- 新增定点单测：`p2-services.test.ts` 断言缺币种/缺金额分别归到 `settlementAssetId` / `settlementAmount`，
  且两边都不填的纯登记记录仍可保存；`form-validation.test.ts` 断言结算币种可清空且默认状态无拦截。
- `npm test` 全绿（web 435、其余工作区 318）、`npm run typecheck`、`npm run lint` 干净；
  `tools/e2e` 全量 17 个用例全绿（原 14 + 新增 3）。
- 因果对照：扫描用例在前一轮实现下确实失败于 `结算币种和金额必须同时填写`，修后通过。

**有意没做**

- 资产转换用的是自己的弹窗（按钮是“保存转换”而非“保存”），不在 `EntityFormModal` 契约内。
  扫描只断言它能打开并取消，没有把它的校验规则纳入本轮范围。

## 2026-09-13 — 必填项不再藏在看不见的地方，被拦时能直接跳到字段

**Goal:** 用户反馈“填完一堆还是记账不了”“不是必填的字段不该强制填”。查下来这不是一处文案问题，
而是表单校验的一条硬伤：`required` 完全不看字段是否可见。

**背景：`required` 与 `visibleWhen` 同时存在时会死锁**

`EntityFormModal.save()` 原来是 `for (const field of spec.fields) if (field.required && !value) errors[...] = ...`，
既不过 `hidden` 也不过 `visibleWhen`，而错误只渲染在字段旁边。于是“显示时才必填”的声明变成了隐形陷阱：

- `accountForm`：`statementDay`/`paymentDueDay` 是 `required: true` + `visibleWhen: kind === 'credit_card'`。
  账户类型默认 `bank`（选项第一项），两个字段不渲染但照样拦保存 → **新增任何非信用卡账户都存不下来**，
  提示只说“请检查标出的必填项”，可页面上没有任何红色字段。这一行是 v0.1 基线（`01a4abb`）原样带过来的。
- `fixedAssetForm`：`cashflowTransactionId`/`cashflowSourceAmount`/`cashflowCategory` 是 `required: true` +
  `visibleWhen: cashflowMode === 'linked_transaction'`，而默认资金处理是“仅登记物品” → **新增物品资产同样存不下来**。
- `fixedEventForm` 与 `fixedConsumableForm` 有同一模式；`gameRecordForm` 的结算/手续费账户虽然也有此写法，
  但默认值恰好被选项首项预填，所以侥幸没炸。

审计方式：不靠肉眼读 `forms.tsx`，而是把每个 spec 真实构造出来，按 `defaults()` 复算“哪些 `required` 字段此刻不可见”。
行级正则扫描会漏掉跨行的字段定义（`gameRecordForm` 的账户字段就是多行写法），所以直接把规则抽成可测的纯函数。

**改动**

- 新增 `apps/web/src/form-validation.ts`：集中表达两条不变量——①只有可见字段能拦保存；②每个拦保存的字段都必须可达。
  包含 `isFieldVisible`、`isMoreFieldVisible`、`renderedFieldKeys`、`requiredFieldErrors`、`unreachableErrorKeys`、
  `emptyOptionHint`。
- `ui/EntityFormModal.tsx` 接线：
  - 必填校验改为 `requiredFieldErrors`，`hidden`/`visibleWhen` 为假不再参与；`required` 与 `lockedVisible` 一样
    被强制留在可见集合内，“字段显示”里对应勾选框置灰不可关（否则用户能亲手关掉一个必填项然后被锁死）。
  - 提交被拦时自动展开「更多信息」、打开被“字段显示”关掉的字段（`unreachableErrorKeys` + `revealField`），
    把首个出错字段 `scrollIntoView({ block: 'center' })` 并聚焦；字段容器加 `data-form-field` 作定位锚点。
  - 底部新增错误条：`role="alert"` + 「还有 N 项需要处理」+ 可点击字段标签直接跳转。
  - 领域层抛出的 `DomainValidationError` 自带 `field`，现在按同一路径映射回表单字段（此前的 `if (e.field)` 信息被丢弃，
    只显示一行文字）。服务端字段名不可信，映射前先确认它确实是本表单的 key。
  - 必填的 select/category 若一个选项都没有（例如账本里还没游戏），就地提示「还没有可选项，请先新增」。
- `forms.tsx`：`transactionForm` 的「描述」去掉 `required`。领域层（`validateTransactionWrite`）从不要求描述，
  而列表、账本、总览、报表导出都有 `描述 → 商户 → 一级/二级分类` 的兜底链，快记本身也只要求金额。
- `screens/Transactions.tsx`：时间线紧凑行原来渲染 `描述 ?? 商户`，空描述会留下悬空分隔符，改为无内容时不渲染该段。

**有意没做**

- 没做“必填下拉无选项时一键新建关联实体”。它需要一套 `字段 → 新建表单` 的注册与弹窗栈协作，
  收益集中在游戏/账户这类极少为空的场景；当前用就地提示 + 跳转已经能解释清楚，
  真要做得先定好“新建后是否回填并重新校验”的交互，不宜顺手塞进这次修复。
- 没动 `accountForm` 账单日/还款日的必填语义：修好可见性判断后它们只在“信用卡”下生效，正是原本的意图。

**验证**

- 新增 `apps/web/test/form-validation.test.ts`（88 个用例）：遍历 24 个表单 × 3 种记账模式 × 单字段全选项探测 ×
  4 种“字段显示”选择状态，断言“拦保存的字段必定被渲染”；另含银行账户可存、信用卡仍要账单日、仅登记物品资产可存、
  仅登记游戏记录不需要结算账户、字段选择器关不掉必填项等定点用例。
- `npm test`：4 个工作区 752 个用例全绿（web 60 文件 / 434 用例）。`npm run typecheck`、`npm run lint` 干净。
- 新增 `tools/e2e/tests/form-recovery.spec.mjs`（真实 Chrome + 真实 `@zichan/sync-server` + `apps/web/dist`）：
  ① 空金额保存后被拦时，错误条出现「还有 N 项需要处理」、金额输入框获得焦点、点字段标签能再次聚焦，
  且只填金额即可保存（描述已可选）；② 新增“仅登记物品”的物品资产能直接保存。
- 做了对照实验确认因果：临时把 `requiredFieldErrors` 的可见性判断去掉并重建，用例 ② 立刻失败（表单不关闭），
  恢复后通过——证明这条路径在修复前确实是坏的，不是测试写反。
- 全量 e2e `tools/e2e`（`tests/` 目录）14 个用例全绿（原 12 个 + 新增 2 个）。

## 2026-09-13 — 新账本默认启用「总览 / 日常收支 / 物品资产」

**Goal:** 新用户第一次进账本时不再面对 10 个入口，也不需要先理解「记账模式」和模块的关系。

**背景**：`navigationLayoutJson` 为空时由 `defaultNavigationPreferences` 兜底。旧规则是「轻量记账显示日常支出 / 支出报表 / 设置，账户与资产模式显示全部 10 个模块」，于是新建账本要么看不到总览，要么一上来就是 10 个入口；切换记账模式还会让侧栏条目突然增删。

**改动**

- `apps/web/src/navigationPreferences.ts`：新增 `DEFAULT_VISIBLE_SCREEN_IDS = ['dashboard', 'transactions', 'fixed']`，默认可见 = 该集合 ∪ `REQUIRED_NAVIGATION_IDS`（日常收支、设置为固定入口）。新账本的侧栏固定为 总览 → 日常收支 → 物品资产 → 设置；桌面/平板完整显示，手机底栏取前 3 项，设置落在「更多」。
- 默认布局不再按记账模式分叉：从轻量记账切到账户/资产记账不会静默多出 7 个入口，隐藏模块仍可从「更多 → 未启用模块」或设置页一键启用。
- 随之移除两个函数上再未使用的 `mode` 参数（`defaultNavigationPreferences`、`parseNavigationPreferences`），设置页按钮文案改为「恢复推荐布局」。

**验证**

- `apps/web/test/navigation-preferences.test.ts`：改为断言新默认集合、6 个默认隐藏模块、启用+排序的持久化往返、固定入口不可隐藏、脏数据回落。`vitest run` 59 个文件 / 346 个用例全绿，`tsc --noEmit` 与 `npm run lint` 干净。
- 依赖旧默认值的端到端断言同步更新：`tools/e2e/tests/ledger-workflows.spec.mjs`（侧栏顺序断言改为新默认；报表用例改为先在设置里启用——注意设置页的「上移/下移支出报表」按钮会与侧栏同名匹配，所以点击限定在 `.zc-sidebar` 内）、`tools/e2e/account-tests/mobile.spec.mjs`（手机端设置与同步两个入口都改走「更多」抽屉，因为手机底栏 3 个位已被日常模块占满）。
- 真实 Chrome + 真实 `@zichan/sync-server` + `apps/web/dist` 跑全量 e2e：`tests/` 12 个用例、`account.config.mjs` 22 个用例（含 `mobile-layout` 七种视口 × 10 屏与密度预算）全绿，共 34 个。`mobile-layout` 本来就先逐项勾选所有模块，无需改动。

**收尾：把「记账模式」的定位写清楚**

解耦后记账模式仍然承重，只是不再管导航：`usesAccounts = mode !== 'spending'` 决定录入表单是否出现账户字段（交易/模板/商户默认账户、资产转换来源与目标账户、游戏结算与手续费账户、投资与物品资产付款账户），轻量模式还挖掉「转账」类型、固定 `cleared` 状态、结算选「创建流水」时不强制账户（`allowEmpty: !usesAccounts`）；日常收支页在轻量模式只留「流水」tab 并排除转账/调整分录；`navigationLabel` 与页头标题还负责「日常收支/日常支出」「报表/支出报表」的用词。

问题是解耦留下了一个缺口：用户切到「完整资产账本」后侧栏仍是四项，很容易以为设置没生效。按最小改动堵上（不改结构、不动导航）：

- 设置页该项标签与可访问名改为「记账模式 · 录入深度」，并在下方增加一行说明：只决定录入表单的深度与用词（是否出现账户、转账与对账），不决定显示哪些模块；模块显隐与顺序在「侧边栏与模块」里设置，手机端可从「更多 → 未启用模块」直接启用。
- 首次引导的同一概念本来叫「账本模式」，同一个 `ledgerMode` 两处不同名。现一并统一为「记账模式 · 录入深度」，并把开头那句「仅在需要其他基础币种或账户、资产模式时调整」改成先说清两个字段各自管什么、再重申模式不决定模块显隐（模块可在创建后到设置里启用）。纯文案，不动标记结构与初始化参数。
- 未采纳「切模式时弹窗引导启用相关模块」：那会把两个本来正交的设置重新粘起来，而隐藏模块已经有一键启用入口。

**验证**：`tsc --noEmit`、`npm run lint` 干净；`vitest run` 59 文件 / 346 用例全绿；重建 `apps/web/dist` 后重跑 e2e 34 个用例全绿。可访问名虽由「记账模式」改为「记账模式 · 录入深度」，`mobile-layout` 里的 `getByLabel('记账模式')` 仍能命中（Playwright 默认子串匹配），无需改测试；旧名向新名的包含方向也符合 WCAG 2.5.3（可访问名包含可见标签全文）。

## 2026-09-12 — 手机 Web 端完全适配

**Goal:** 把 `apps/web`（同时被 Tauri 移动壳复用）真正适配到手机上，而不是只在窄屏下不横向溢出。

**审计方法**：真实 Chrome + 真实 `@zichan/sync-server` + `apps/web/dist` 构建产物，粗指针
（`hasTouch` + `isMobile`）仿真下走真实登录/建账/记流水，再逐屏程序化测量。空账本会掩盖问题，
所以先经 UI 写入 8 笔流水（含 7 位数金额）再测量。

**复现出的根因（都不是“有没有做响应式”，而是结构性问题）**

1. 44px 触控目标与 16px 表单字号只写在 `@media (max-width: 767px)` 里。宽度一旦 ≥768px
   （平板竖屏、手机横屏）整套手机规则失效，回落 13px 输入框和 24px 目标 → iOS 聚焦自动放大整页。
2. `html, body { overflow-x: hidden }` 让 `<body>` 变成滚动容器（一侧 hidden 会把另一侧强制成
   `auto`）：`documentElement.scrollHeight` 等于视口高、`window.scrollTo` 无效、真实溢出被静默裁掉。
   总览的大金额就是这样把「截至 日期」顶出屏幕且无人发现的。
3. 手机适配靠 `styles.css` 里的 `!important` 去压 TSX 内联 `gridTemplateColumns`。**没有 class 的内联网格**
   （对账弹窗、已作废行、退款金额行等 6 处）天然漏掉，且不报错。
4. 长表格（历史 696px、报表主表）在手机上退化为横向滑动，关键列要滑才看得到。

**改动**

- 触控基线改绑 `(pointer: coarse)`：44px 最小命中区 + 16px 输入字号，覆盖平板与横屏；行内 checkbox
  本体保持 18px，44px 命中区由 `.zc-check-target` 包装盒提供。`.zc-protection` 那组 class 限定的
  `min-height: 36px` / `font: inherit` 特异性更高，单独再兜一层。
- 滚动模型回归视口：`html { overflow-x: clip }`（含 `@supports not (overflow: clip)` 回退），去掉 body 的
  `overflow-x`；弹窗滚动锁改为同时锁 `documentElement` 与 `body`。
- 新增 `.zc-card-table`：桌面保留真实 `<table>` 语义，手机用表头文字作 `data-label` 渲染成标签/值卡片。
  历史列表、报表主表、报表流水明细已接入。
- 6 处无 class 的内联网格补上 class 与手机规则（总览任务行、历史冲突事实、退款金额行、存储路径清单、
  快记字段组、快记时间/币种组）；对账弹窗、已作废行、同步端点汇总也补上手机重排。
- 平板 `768–1023px` 改 96px 导航轨并在图标下加 10px 文字标签（纯图标轨的 ◈ ⇄ ≋ ◆ ▤ 难以辨认），
  快记从 24×24 徽标改为整行 44px 行；`1024–1199px` 维持图标轨。
- 「更多」抽屉新增「未启用模块」区块，可直接启用，不必再绕到设置页。
- 总览大金额 `clamp(26px, 8.5vw, 46px)` + `flexWrap`，日期不再 `nowrap`；撤销 toast 上移到
  `calc(78px + env(safe-area-inset-bottom))` 不再压在底部导航下；补 `prefers-reduced-motion`、
  横向页签 `scroll-snap`、`theme-color` / `apple-mobile-web-app-*` 与内联图标（同时消掉 favicon 404）。

**新增回归护栏**

- `tools/e2e/account-tests/mobile-layout.spec.mjs`：真实数据 + 320/360/390/414/844/768/1024 七种视口 × 10 个页面，
  断言无横向溢出、无超出视口元素、命中区 ≥44×44（含 label/wrapper 有效命中区）、表单字号 ≥16px、
  滚动到底后内容不被底部导航遮挡、总览「截至」日期可见。同时把 `<body>` 当滚动容器、视口不可滚动
  设成硬失败门。
- `apps/web/test/responsive-contract.test.ts` 从字符串断言升级为：触控基线必须绑 `pointer: coarse`、
  滚动容器必须是视口、长表格必须走 `data-label` 卡片化、**任何内联固定网格都必须有 class 钩子**
  （`repeat(auto-fit|auto-fill)` 豁免）。最后一条当场抓出 6 处真实漏网。

**验证**

- `npm test` → 334 通过（58 文件）；`npm run lint`、`npm run typecheck`、`npm run build:web` 干净。
- 真机视口审计脚本最终 **0 findings**（此前 269 条）；默认 e2e 12 项、账号 e2e 22 项全部通过
  （含新增 `mobile-layout` spec 与既有 `mobile.spec`）。
- 总览首屏实测（金额 `¥1,280,246.79`）：320px 时金额右边界 220、日期右边界 134 可见；
  360px 时日期右边界 134（修复前 483，视口仅 360 → 完全不可见）；768px 起日期回到金额右侧。

---

## 2026-09-12 — 局域网明文 HTTP 可用性

- 修复非安全上下文（`http://` 私有局域网）无法解锁账本：`crypto.subtle` 与 Web Locks 只在安全上下文存在。新增统一 AEAD/摘要后端 `packages/core/src/crypto-provider.ts`，缺少 `crypto.subtle` 时按调用惰性回退到随包的 `@noble/ciphers` / `@noble/hashes`；AES-GCM（16 字节 tag）、SHA-256、HMAC-SHA256 在两个后端逐字节一致，已有账本、附件与备份双向互读，`crypto.ts`、连接链接指纹与附件散列全部改走该后端。
- 跨标签页账本租约在缺少 Web Locks 时改用 IndexedDB 事务租约：读-改-写同一租约记录由 IndexedDB 的读写事务串行化保证互斥，带心跳续租、15 秒 TTL 接管和递增版本号。同一浏览上下文（sessionStorage 身份，刷新后仍保留）可以接管自己上一份文档的租约，但每次保存快照前都校验仍持有该版本，因此被后台化的旧文档不会覆盖较新的快照；既无 Web Locks 又无 IndexedDB 时仍然失败关闭。
- 明文 HTTP 的授权边界与降级如实落地：只有部署显式设置 `ALLOW_INSECURE_HTTP=1` 才向局域网发放同站 Cookie 会话并放开 `/api/admin/`，其余路径仍要求 HTTPS；“记住设备七天”在该退化路径下无法保存不可导出的原生密钥，改为保存原始密钥字节并在文档中标注保护强度更低；Argon2id 仍由 WebAssembly 提供，缺少时明确拒绝解锁并说明原因。
- 仓库 dev 启动器、桌面与便携入口默认 `HOST=0.0.0.0` + `ALLOW_INSECURE_HTTP=1`（已有同名环境变量的部署不受影响），并在启动输出中打印其他设备实际应访问的局域网地址。
- 验证：全 workspace typecheck 与 ESLint 通过；Vitest 覆盖率门禁 **647 项**通过（100 个测试文件）；真实 Chrome Playwright 默认流程 12 项与账号流程 21 项全部通过，含新增的明文 HTTP 局域网验收（真实 `192.168.x.x` 明文源上确认 `isSecureContext=false`、无 `crypto.subtle`、无 `navigator.locks`，完成登录解锁、记支出、IndexedDB 快照仍为密文、整页刷新后数据留存）；发行一致性检查、脚本烟测 7 项、发行契约 22 项通过。

---

## 2026-09-12 — 托管账号与发布就绪验收

- 统一当前文档中的云端托管、私密恢复码及独立管理员入口；旧日期条目仅作历史操作记录，不代表现行设计。
- 补全主动改密、自助设备撤销、唯一 Owner 本机恢复、生产 Web 离线资源和原生离线入口。
- 完成隔离 HTTPS 备份恢复、手机 360/390 px 和真实 Windows 便携目录移动、离线冷启动、强制退出后恢复验收；测量并优化大账本计算和密码库加载。
- 最终全量回归发现两个浏览器等待时序问题，分别补上替换后的重载等待、旧页面关闭后的 Service Worker 激活等待，针对性复验通过。最终交付状态当时记录在[发布准备记录](acceptance/release-readiness.md)。
## 2026-09-01 — 快速记账时间推荐与弹窗背景修复

- 修复快速记账只设置宽高、未设置面板背景造成的透明问题；桌面补齐实体背景、边框、圆角和阴影，手机使用带安全区的底部实体面板。
- 快记默认值改为“显式模板 / 草稿优先，个人同时段习惯其次，饭点规则兜底”：05:00–10:00 早餐、10:30–14:30 午餐、17:00–21:00 晚餐、21:00–02:00 夜宵。推荐只预填分类与描述，金额始终为空，并在弹窗内展示原因和恢复推荐按钮。
- 个人习惯从不受页面筛选影响的最近最多 1000 笔支出中取近 60 天样本，区分工作日与周末、匹配当前时间前后 90 分钟；至少 3 笔且第一名占比达到 60% 才覆盖内置饭点。停用或不可用分类不会被推荐，餐类细分也不会被隐式启用。
- 验证：全仓 Vitest 521 项、真实 Chrome Playwright 11 项全部通过；ESLint、全部 TypeScript 类型检查和 Web 生产构建通过。

## 2026-09-01 — 账本级自定义导航

- 设置页新增“侧边栏与模块”：用户可逐项显示/隐藏模块、上下调整顺序或恢复当前记账模式的推荐布局；日常收支与设置保留固定入口，隐藏模块不会删除任何历史数据。
- 桌面完整侧栏和平板图标轨直接显示所有已启用模块，不再按轻量模式把其他模块固定塞进“更多功能”。手机底栏复用同一顺序并显示前 3 项，只有已启用的溢出项进入“更多”，未启用模块不会出现在抽屉。
- 导航配置以版本化 JSON 保存到活动 `Setting`，随账本备份和加密同步；当前开发数据库基线更新为 schema 116，不迁移旧开发库。
- 新增导航偏好单元测试和真实 Chrome 流程，覆盖启用模块、调整顺序、刷新持久化、手机端复用以及停用后移除入口。
- 验证：全仓 Vitest 514 项、真实 Chrome Playwright 11 项和发行契约 21 项全部通过；ESLint、全部 TypeScript 类型检查、共享包构建、Web 生产构建和版本/schema 一致性检查通过。

## 2026-09-01 — 新账本零配置支出流程

- 首次初始化主入口改为“直接开始记支出”：固定创建人民币 `spending` 账本和 10 个无金额常用支出模板，随后直接打开快速支出弹窗。导入、演示和其他基础币种/账本模式收进次级入口；不创建账户、余额、持仓、预算、账单或虚假流水，也不迁移或追补旧开发数据。
- 轻量模式导航默认以“日常支出 / 支出报表 / 设置”为主；其他模块由用户在“侧边栏与模块”中按需启用和排序。日常支出页固定为支出视图，但保留双入口：页面“+ 记支出”和模板打开完整的仅支出、无账户表单，商户、地点、标签、备注、附件、分类管理和拆分能力不再被简化入口替代；侧栏/移动端“快记”和首次引导才使用只要求金额的快速弹窗。两种入口的模板都只预填，草稿均可自动保存、确认关闭和恢复。
- 资产转换空状态提供 USD/HKD/EUR/JPY/USDT/BTC/ETH 常用入口，选择时仅按需添加资产定义，不写余额或交易。游戏首次只填游戏名即原子创建“当前赛季”，轻量模式的游戏资金流水不再要求账户；物品空状态提供手机、电脑、家电、车辆快捷分类卡片。
- 同步修正游戏无账户资金流水的数据体检规则：轻量模式允许交易与关联同时无账户，账户/资产模式仍严格要求账户且两侧必须一致。
- 修复按需分类包的状态闭环：显式启用会补齐并显示系统分类，停用会将包内全部分类（包括已有历史引用者）设为不可用于新记账，且不会删除历史分类或改写流水；再次启用可恢复。分类包卡片改为显示真实启用数、完整按钮状态和失败反馈。
- 更新 Playwright 首启与账本工作流，使其覆盖一键初始化、完整支出表单、模板预填、显式快记、刷新持久化、两类支出草稿恢复和嵌套弹窗焦点。
- 验证：全仓 Vitest 510 项、真实 Chrome Playwright 10 项和发行契约 21 项全部通过；ESLint、全部 TypeScript 类型检查、共享包构建、Web 生产构建、版本/schema 一致性检查通过。

## 2026-08-31 — 账号化多服务器同步与纯本地模式重构

- 首次启动在数据库初始化前选择“纯本地”或“连接同步服务器”。Windows 纯本地直接使用便携数据目录；浏览器只有在 IndexedDB、WebCrypto、WASM、Web Locks 可用且持久存储授权确认成功后才能新建纯本地账本。已有浏览器数据失去持久授权时进入只读恢复模式，可重新申请授权、导出 `.zcbak` 或连接服务器。
- 同步连接改为“共享服务器目录 + 当前设备连接”双层模型，持久化内容只保存规范化完整 URL；当前网站、本机、局域网和公网向导以及协议、Host、端口、Path 高级字段均为同一 URL 的编辑视图。支持多台独立服务器同步同一 `ledgerId`，提交 DAG 可在局域网与公网服务器之间桥接。
- 账号认证改为 OPAQUE。每次注册、登录、刷新和携带 Bearer 的管理请求前先匿名校验 `serverId`、OPAQUE 公钥及可选连接链接指纹，禁止跨 Origin 重定向和跨服务器复用凭据。同一身份的备用地址自动合并，服务器 ID 相同但公钥变化时立即阻断。
- 同步服务器默认监听 `0.0.0.0` 并开放注册；第一位成功完成注册的账号在同一 SQLite 事务中成为唯一管理员，后续账号为成员。新增 `/api/auth/me` 与 `/api/admin/*` 账号管理接口，彻底删除人工 Admin Token、`X-Admin-Token`、旧管理路由及相关文件和配置。
- 同一服务器的备用地址不再只保存：主地址网络不可用时逐个匿名核对身份后切换，成功地址同时用于提交和附件同步并成为当前地址；身份变化或账号认证失败不会触发盲目切换。合并地址时保留用户手工指定的“随账本共享 / 仅此设备”范围。
- 修复公网 HTTP 域名绕过：IPv6 ULA/link-local 只对合法 IPv6 字面量按 `fc00::/7`、`fe80::/10` 判断，`fcorp.example`、`fdomain.example` 等域名不再被误认成私网。
- 为支持官方 Web 连接自建服务器，CORS 允许任意 Origin，但不启用 Cookie 凭据，只开放必要方法和 Header；公网地址要求 HTTPS。连接链接和二维码只携带 URL、`serverId` 与 OPAQUE 公钥指纹，不包含密码或会话。
- 服务器模式在浏览器未取得持久授权时可作为非持久本地缓存运行，默认自动同步，并在每次账本写入后触发防抖增量同步。加密公共服务器目录会随账本恢复到新设备，各服务器密码和 refresh session 仍保持独立。
- 当前开发基线直接更新为本地 schema 115、同步服务器 `server_account_owner_v6`（schema 6）；不读取或迁移旧 profile、旧会话凭据、PBKDF2/HMAC 认证、Admin Token 或旧服务器数据库，发现旧开发数据时明确要求重置。
- 验证：全仓 Vitest 与覆盖率各通过 496 项用例；浏览器 Playwright 首启与账本工作流 7/7；ESLint、全部 TypeScript 类型检查、共享包/Web/同步服务器生产构建、21 项发行契约及版本一致性检查通过；桌面 Rust `fmt`、`check` 通过，`cargo test` 为 20 项通过、1 项按约定忽略。

---

## 2026-08-30 — 便携版原生备份另存为

- Windows WebView2 不提供可靠的 Blob 下载保存或桌面系统分享，已完成的 `data/backups` 归档会表现为点击「分享 / 下载」没有任何结果。便携桌面现在改用 Windows 原生「另存为」窗口：历史备份和顶栏即时导出均先使用原子本地归档，再复制到用户选择的 `data/` 外位置。
- 导出使用临时文件、`sync_all`、SHA-256 比对和原子替换；取消或失败不触碰原归档，且拒绝把所谓“独立副本”重新保存进便携 `data/`。设置页显示保存中、成功、取消和失败结果。

---

## 2026-08-29 — Windows 脚本目录收敛

- `scripts/` 现只保留可直接执行的开发启动/停止、Windows 双击入口和便携构建链；发布构建测试迁至 `tools/release/tests/`，CI 专用 schema 契约导出器迁至 `tools/ci/`。
- 根 npm 命令、GitHub Actions 和脚本说明已同步到新位置；目录内不再包含 `*.test.*` 文件，日常启动与构建命令保持不变。
- v0.1 完全便携发行仍明确只支持 Windows x64。后续可单独做 i686 Debug 编译冒烟，但在引入 x86 Node、WebView2、打包契约和验收矩阵前，不将其作为可运行或可发布的便携版本。

---

## 2026-08-29 — 便携版规范化路径 SQLite 修复

- Windows 便携根目录规范化为 `\\?\` 扩展路径后，SQLx 不再把该路径拼接并重新解析为 SQLite URL；数据库连接改为直接接收 `Path`，避免把扩展路径中的 `?` 误解为 URL 查询参数。
- 新增规范化数据库路径回归测试，覆盖实际 portable 目录的 Windows 连接方式。打包器也会在同名输出目录已有 `data/` 时拒绝覆盖，避免本地构建删除正在验证的便携账本。

---

## 2026-08-29 — 便携 WebAssembly 与诊断可复制性修复

- 桌面 CSP 对本地 `sql.js` 仅加入 `wasm-unsafe-eval`，允许 WebAssembly 编译而不放宽为 JavaScript `unsafe-eval`；避免便携版在数据库初始化阶段被 CSP 拦截。
- Windows WebView 显式启用剪贴板访问；数据库初始化失败页新增可选择的完整诊断文本、复制按钮和 `Ctrl+A`/`Ctrl+C` 回退提示，不再要求通过截图转录错误。

---

## 2026-08-29 — 便携同步服务器扩展路径修复

- 内置 Node.js 无法把 Windows `\\?\` 扩展路径作为主脚本或工作目录加载，会在 `lstat 'D:'` 后以 exit code 1 退出。桌面启动器现在在交给 Node 前恢复普通本地路径，入口改为相对 `server.mjs`，并同样规范化 `DATA_DIR`。
- 新增 Windows 回归测试和隔离启动检查，覆盖启动、`/api/health`/`/api/ready` 就绪与标准输入 `shutdown` 正常退出；服务器状态和失败提示不再向界面暴露扩展路径前缀。

---

## 2026-08-28 — P0 数据安全闭环与日常操作入口

- 价格标记表单移除没有行情提供商和刷新链路支撑的“自动”伪入口；v0.1 新增和编辑统一写为手工来源，同时保留旧数据的读取兼容。
- 加入已绑定远端账本改为分阶段安全流程：只读确认副本、用远端账本密码解锁密钥封套、在隔离库拉取并验证全部提交、创建本机保护备份，再事务替换数据库与设备同步状态；采用密钥、附件整理或服务器副本身份持久化失败会恢复原账本、原设备状态、原密钥和原服务器配置。
- 新账本首次初始化即创建或解锁备份密钥。Windows `data/backups` 明确降级为同介质本机恢复点，不再冒充独立副本；归档先本地原子落盘，再分块上传所有已启用同步服务器，单台失败保留本机文件并记录远端结果。设置页新增历史归档的旧账本密码入口，校验、演练与恢复复用同一次内存解锁结果。
- 重置成功路径除数据库和附件外，同时清理 WebView IndexedDB 表单草稿、Stronghold、本机数据密钥、账本密钥封套/会话、同步配置与自动同步、运行时凭据、设备身份和备份安全状态，避免新账本继承旧 `ledgerId`、草稿或密钥；Windows `data/backups` 历史加密归档按恢复点语义保留。
- 报表把用户范围先统一截断到账本 `asOfDate`，主表、趋势、指标、预算、同比/环比、下钻、分页和导出共享同一有效范围，未来流水不再在同页形成不同口径。
- Dashboard 增加统一待办中心，汇总定期账单、定投、耗材、本机/逐服务器备份失败和持久化同步异常；完整成功会清除相应旧错误。备份运行结果仅保存在当前设备，不会被账本设置中的遗留值或其他设备覆盖。定投待办可直接打开预填转换弹窗，保存时在事务内重新核对计划与期次，并把转换和 DCA 执行一起提交。
- `runInAuditBatch` 承载的普通产品命令默认记为用户审计批次并保存整批业务补偿。History 在只回滚事务中预演全部逆向状态，确认后原子撤销整批；确定性冲突阻止撤销，临时错误保持待处理并允许重试；事务已经提交后即使审计摘要或同步提交封存失败也不会重新开放补偿，避免二次撤销。
- 最终门禁实际通过：全仓 Vitest 与覆盖率各为 72 个测试文件、466 项用例；发行契约 16/16；ESLint、全部 TypeScript 类型检查、Web 与同步服务器生产构建通过；系统 Edge Playwright 交互冒烟 4/4。桌面 Rust `fmt`、Debug/Release `check` 通过，`cargo test` 为 16 项通过、1 项按平台条件忽略。

---

## 2026-08-23 — Windows v0.1 完全便携发布基线

- Windows v0.1 改为 portable-only ZIP：`zichan.exe` 同级 `data/` 承载账本、附件、备份、Stronghold、WebView 和内置服务器状态；Release 不读取或回退 AppData。
- 发布脚本改用 `tauri build --no-bundle --ci`，固定并校验 WebView2 x64 Runtime，生成便携标记、逐文件 SHA-256 清单、ZIP 和外层哈希旁车；敏感数据、数据库、PDB 和 updater 产物禁止入包。
- 开发同步服务器显式使用仓库 `.runtime/sync-server`；移动/备份要求完全退出，运行中克隆和两个副本并发不受支持。
- MSI/NSIS、PFX/Authenticode、updater、GitHub 发布和正式 schema 迁移基线统一延期至 1.0，v0.1 不保留活跃安装器门禁。

---

## 2026-08-13 — Windows 桌面主程序与中文安装包修复

**Goal:** 修复多 Cargo 二进制导致的 Tauri 主程序误选，以及中文产品名在默认英文 MSI 代码页下无法链接的问题。

- Cargo 与 Tauri 双层显式固定主程序为 `zichan`；发布验签辅助程序改由 `release-verifier` feature 隔离，普通桌面构建和安装包不再携带内部 verifier。
- WiX MSI 固定使用 `zh-CN` / 代码页 936，NSIS 提供简体中文与英文；解决 WiX `LGHT0311` 中文字符无法写入 codepage 1252 的失败。
- 发布一致性门禁新增主二进制、验签 feature 与 Windows 安装器语言检查；Windows CMD 在构建前执行该门禁、清除旧安装器并在构建后强制确认 `zichan.exe`、MSI 和 NSIS 三类新产物存在。CI 显式启用 feature 测试和验签工具，要求 MSI/NSIS updater archive 都存在并被更新清单引用。
- 验证：全 workspace 类型检查和 421 项应用/共享测试通过；9 项 release 测试、Rust 格式检查、5 项桌面测试与 3 项 verifier 测试通过。`build-desktop.cmd` 在删除旧产物后完整生成 `资产生命周期_0.1.0_x64_zh-CN.msi` 和 `资产生命周期_0.1.0_x64-setup.exe`；生成的 WiX 清单主文件指向 `zichan.exe`，且不再包含 `verify-updater-signature.exe`。

---

## 2026-08-13 — Windows CMD 固定入口与桌面构建前置检查

**Goal:** 为 Windows 双击场景提供可诊断的固定任务入口，同时避免在仓库根目录堆放启动脚本。

- 按要求删除根目录 `start.cmd` / `stop.cmd`；当前使用文档统一指向 npm 命令或 `scripts/windows/`，旧工作日志保留当时的历史事实。
- 新增 `start-all.cmd`、`start-web.cmd`、`start-sync-server.cmd` 和 `build-desktop.cmd`：组合入口一键打开 5173 开发 Web 与 8787 同步/管理服务器两个独立窗口；单项入口分别启动严格占用 5173 的 Web、使用 `%APPDATA%\ZichanLedger\server` 且自带静态 Web 的一体服务器，以及构建包含 Web/同步资源的 Tauri EXE、MSI 与 NSIS 安装包。
- CMD 从自身位置解析仓库根目录，检查 Node.js 22.3+、npm 与依赖目录；桌面构建额外检查 Cargo、Rust 和 Perl。入口不自动安装依赖、不抢占端口、不结束未知程序，失败会保留窗口并传递真实退出码；`.gitattributes` 固定 CMD 为 CRLF，避免 Windows 批处理静默跳过命令。
- 根 Node 约束从 `>=20` 对齐到同步服务实际要求的 `>=22.3`；`scripts/` 已按 `dev/`、`db/`、`release/`、`windows/` 落地分类，npm、CI、发布工作流、内部相对路径和当前文档引用全部同步更新。
- 验证：四个 CMD 均由真实 `cmd.exe` 完成解析与环境检查；Web 返回 HTTP 200；同步服务使用隔离临时目录启动并通过 `/api/ready`，测试后 5173/8787 均无残留。分类后的 PowerShell、Git Bash 与 Node 脚本解析通过，schema 115 实际导出 122 条语句，release consistency 与 7 项发布测试通过。桌面构建的 Web、sync-server 和资源准备通过，release Rust 编译确认本机缺少 Perl；入口已把该条件前移为即时、可操作的预检错误，完整安装包需安装 Perl 后复跑或由 CI 构建。

---

## 2026-08-13 — P1 首次启动、交互恢复、发布门禁与总览读模型

**Goal:** 在不提前引入 1.0 迁移链的前提下，消除演示数据误混入、弹窗无障碍缺口、发布元数据漂移和 Dashboard 全量流水读取。

- 空库解锁后改为“空账本 / 导入备份 / 体验演示”三选一；空账本显式选择基础币种与账本模式，备份先预检和独立演练再原子恢复，演示数据只在明确选择时创建并持续标识。
- `Setting` 增加 `ledgerKind / initializedAt`，当前开发 schema 提升为 115；初始化完成前不执行附件恢复、维护、定期任务和自动备份。个人账本的维护不会注入演示标签、地点、模板、预算或定期流水。
- 浏览器 sql.js 驱动在整个打开周期持有跨标签页独占 Web Lock，第二个标签页会被明确拒绝，避免两个内存快照覆盖同一 IndexedDB；重置入口统一先关闭 Store 并释放锁，再清除本机账本并返回首次启动向导。
- 解锁、首次初始化、返回解锁和重置都使用同步 single-flight，堵住 React busy 状态生效前的双击窗口；重置会先暂停并排空自动备份，防止删除后由晚到任务重新创建 IndexedDB。原生数据库在 open / prepare / dataPath 失败时也会关闭连接。
- 设备备份恢复把数据库提交、设备密钥采用和附件 promotion 明确分段；业务事务一提交便采用新密钥并把 staging 标为可恢复，即使审计收尾或附件落盘失败，重启仍可继续完成。合并恢复只保留本机唯一 Setting，schema 以部分唯一索引保证一个活动设置，备份预检拒绝多个活动设置。
- 拒绝旧开发库的路径保持物理零写入：sql.js 纯读关闭不再导出覆盖快照，SQLCipher schema 探测不启用 WAL；未标记旧表也不会被补写 migration marker。
- 新增统一 portal `DialogShell` 和根级 `AppErrorBoundary`；弹窗具备焦点锁、Escape、焦点恢复、嵌套滚动锁和 ARIA 语义，渲染失败可重试、返回总览或复制诊断信息而不重置账本。
- Dashboard 流水改为 SQL 有界读模型：精确余额聚合、所选期间收支聚合和最近 6 条动态；页面不再读取全部流水、拆分与退款分配，金额从 SQL 到格式化、颜色判断始终使用十进制字符串或 `decimal.js`，不经过 JavaScript 浮点数。
- CI 增加 Rust fmt/check/test、schema 三驱动契约、sync-server 生产构建及 Docker health/ready；发布门禁校验 npm/Tauri/Cargo/lock/发布说明/schema、精确标签、签名材料和安装包/更新清单一致性。
- updater 产物由 Rust 按 Tauri 的 Base64 包装规则执行真实 Minisign 公钥验签；Node SQLite、sql.js 与 SQLCipher 均执行从 `@zichan/db` 导出的同一 schema 115/关键查询契约。
- 正式迁移框架仍按下述决策延后至 1.0；115 只是当前唯一开发基线，不提供 114 → 115 升级链。
- 最终验证：全仓 **421 项**测试通过（core 87 · db 131 · logger 5 · sync-server 19 · web 179），覆盖率门禁同样 421 项通过；全部 workspace typecheck 与 ESLint、共享包/Web/sync-server 生产构建、release consistency/artifact 脚本、Rust fmt/check、8 项 Rust 单测及 1 项 SQLCipher schema 契约均通过。Playwright 新增首次启动与嵌套弹窗回归；本机会话未安装 Playwright 自带 Chromium，系统 Chrome 回退在受管桌面会话中未正常产出结果，CI E2E 继续作为浏览器实跑门禁。

---

## 2026-08-13 — 决策：正式数据库迁移延后至 1.0

**Decision:** 当前仍是 `0.1.0` 开发阶段，不建立从 schema 114 开始的长期迁移链；以 `1.0` 最终结构作为首个正式兼容基线。

- 当前账本继续只接受最新开发 schema；旧 marker、旧表或字段漂移仍走显式重置/备份恢复，不做猜测性原地转换。
- `1.0` 发布准备时重新核定并冻结当时的 schema，正式迁移只承诺 `1.0 → 后续版本`，不预先承诺开发期 schema 114 可升级到 1.0。
- 事务迁移、失败回滚、幂等、未来版本拒绝、sql.js / Node SQLite / Tauri SQLite 一致性及兼容测试矩阵均记为延期事项，实施前必须重新提交详细方案审批。
- 首次启动向导获批后，当前开发基线推进为 `current_schema_2026_08_13_first_run_ledger`（version 115），用于持久化初始化状态与个人/演示账本标识；依照上述开发期规则，不提供 114 → 115 迁移链。

---

## 2026-08-13 — P0 正确性修复与报表增强

**Goal:** 消除设置维护、金额筛选、估值和定期任务中的静默错误，并把期间比较、预算偏差和可下钻驱动纳入报表。

- 设置页快照保持轻量，只新增完整分页的分类目录；不再从 scope 之外的空流水/附件数组执行自检和清理。
- 附件正文自检改为 400 行游标分页遍历全部有效附件；测试流水由 SQLite 在描述、商户和备注中匹配 `测试 / test`，分页读取命中流水及其附件，于一个审计事务中作废流水并移除附件。拆分作为作废历史保留，不进入有效报表。
- 新增 405 条跨页回归，覆盖设置分类计数、第二页附件检查、第二页测试流水及附件清理，以及普通流水不被误处理。验证：Web 目标测试 3 项、`@zichan/db` 与 `@zichan/web` typecheck 通过。
- 流水金额筛选不再用 SQLite `REAL` 或 JavaScript `Number`：基础上下限与高级查询的等于、集合、区间统一比较规范化十进制指数/有效数字，支持超大值和科学计数法；非有限值与超出 SQLite 精确指数边界的条件显式拒绝。
- 定期流水生成改为数据库唯一键 + 原子租约 claim + token/version CAS；不同 store、标签页或进程并发时只允许一个执行者生成流水/审计，晚到失败不能覆盖成功，`latest` 策略的跳过期次同样先 claim。崩溃租约最多两分钟后可由后续执行接管。
- 估值对同币对标记使用 `date / updatedAt / createdAt / id` 稳定决胜，换算路径按最少跳数、最弱边新旧、倒数边数和字典序确定性选择。`ResolvedPrice` 传播路径、价格标记、最旧日期与陈旧状态；非零缺价持仓不计入小计，整体标记为 `partial`，兼容字段中的 0 不再可作为权威估值或假亏损。
- 日常收支报表增加本期/上期/去年同期的收入、支出、净收支对比；进行中范围按账本 `asOfDate` 截断后同口径对比。新增月度预算原定/含结转可用/实际/偏差，以及按相对上期净收支影响绝对值排序的前三分类驱动；驱动可分别下钻本期/上期流水，预算行可下钻对应月份。
- 报表下钻按日期与分类直接使用 SQLite 游标分页，明细 CSV 复用同一条件流式导出；不再出现目标分类落在后续分页时第一页空白的问题。预算偏差表展示完整预算行，清除分类下钻会恢复主报表日期范围。
- 目标验证：`packages/core/test/valuation.test.ts` 14 项、`apps/web/test/report-analysis.test.ts` 与 `reports.test.ts` 共 15 项通过，覆盖标记/路径输入顺序无关性、缺价/陈旧元数据、进行中日期对比、前三驱动和月度预算偏差。
- DB 全量 14 个测试文件、128 项通过，覆盖精确金额的 count/游标分页、大数/科学计数法、共享 SQLite 双 store 并发与过期租约；全 workspace typecheck 通过。
- 最终验证：全仓 **379 项**测试通过（core 87 · db 128 · logger 5 · sync-server 19 · web 140），全部 workspace typecheck 与 ESLint 通过；共享包、Web 和 sync-server 生产构建通过。浏览器实测年度同比/环比、10 条预算偏差、前三驱动及 SQL 分类下钻（6 笔缩到目标 1 笔）；总览、报表、设置、管理均可双向滚动，弹窗关闭后页面滚动锁正确释放。

---

## 2026-07-23 — P2 真实使用、性能、备份流式化与桌面发布门槛

**Goal:** 完成表单防丢、业务补偿撤销、按页面数据读取、超大备份、定期任务可观察性、游戏资金闭环、原生权限收紧和可重复发布验证。

- 当前账本固定为 `current_schema_2026_07_23_p2_release_readiness`（version 110），便携账本固定为 version 7；用户备份统一为二进制 `.zcbak` archive v3，不读取旧 JSON/Base64 备份。
- 通用表单按实体自动保存 IndexedDB 草稿，附件草稿一并恢复；关闭、切页和窗口退出前检查未提交修改。成功保存/删除会清除草稿，关闭确认明确提供“继续编辑”或“保留草稿并关闭”。
- 预算、保存筛选、定期交易、物品使用指标/记录/目标、游戏记录、物品事件与耗材删除改为 CAS 业务命令和补偿撤销；标签、地点、资产、游戏、账号、赛季及物品继续使用归档、合并、引用迁移和影响预览，不开放通用产品级 `remove`。
- 游戏充值、提现、购买、出售和手续费支持仅登记、关联已有流水、同时创建流水；游戏记录不再直接改变余额。删除系统创建的资金流水会作废，撤销时按精确版本恢复，用户关联的流水不被误删。
- 定期任务只承诺应用打开时补齐；执行记录增加成功/跳过/失败、尝试时间、错误、重试次数和指数退避。流水页展示积压预览与历史，并可立即重试；确定性 ID 防止跨设备重复生成。
- Repository 增加 SQL `COUNT`、`limit/offset` 和提交后实体类型变更总线。`useSnapshot(scope)` 以 400 行分页，只订阅页面所需集合；十个主页面通过 `React.lazy` 独立加载，最大业务页面块从 568 KB 降到 81 KB。
- 备份改为 1 MiB AES-GCM 帧流：完整归档头和帧上下文进入认证数据，附件按需读取，不再一次性转 Base64。桌面端新增 begin/append/commit/abort/read-chunk 命令，以临时文件、`sync_all` 和原子 rename 写入 `AppData/backups`。
- 报表新增真实分页 PDF；Canvas 使用系统中文字体渲染页面，再嵌入标准 PDF 1.4。日常收支、定投、转换、游戏和物品报表均可下载，空数据路径有明确保护。
- Tauri CSP 从 `null` 收紧为显式策略；桌面 capability 只保留 SQL load/close 和实际 Stronghold 命令，移除未使用的原生 notification 插件。Rust 修复备份文件名借用错误并通过编译。
- 新增隔离的 ESLint、官方 Vitest V8 coverage 和 Playwright 工具目录；CI 执行 lint、类型、覆盖率阈值、Web 构建，以及“新增流水重载 / 草稿恢复 / PDF 文件头”真实流程。
- 新增桌面发布流水线：可选 PFX 签名、RFC 3161 时间戳、签名校验、全新 Windows Runner 静默安装、启动 8 秒、卸载和安装包上传；发布步骤与 Secret 记录在 `docs/desktop-release.md`。
- 验证：全仓聚合测试 **283 项**通过（core 63 · db 84 · logger 5 · sync-server 17 · web 114）；全 workspace typecheck、共享包/Web/sync-server 生产构建、`cargo fmt --check`、`cargo check` 和 3 项 Rust 单测通过。实际浏览器完成轻量记账、重载持久化、关闭提醒、草稿恢复、按需页面加载和报表生成，控制台无错误。
- 当前环境无法安装新增的隔离质量依赖，因此 ESLint、官方 coverage provider 和独立 Playwright CLI 未在本机执行；其测试发现配置已用现有 Vitest 聚合跑通，正式安装和执行由 CI 完成。内置浏览器不暴露 Blob 下载事件，PDF 下载事件留给 CI Playwright 验证。

---

## 2026-07-23 — P0 收支口径、物品资金闭环与同步会话安全

**Goal:** 消除非法流水状态、退款口径分叉、月末漂移、缺汇率假精确和固定认证证明重放风险，并把物品生命周期的后续资金事件纳入同一账务闭环。

- 当前账本固定为 `current_schema_2026_07_23_cashflow_correctness`（version 109），便携备份固定为 version 6，同步服务器固定为 `server_nonce_auth_sessions_rate_limits_v3`（schema v3）；项目仍不读取或迁移任何开发期旧结构。
- 流水持久化状态只允许 `pending/cleared`；“已对账/部分对账”由关闭对账批次及逐笔明细推导。Repository、服务层、Doctor 和导入预检统一校验流水类型、状态、记录状态、调整方向、退款归属/分配、时间精度/消歧和报表处理枚举；聚合编辑增加显式 `expectedVersion` CAS。
- `transactionReportingEffect()` 成为预算、日历、月度摘要、趋势、分类报表和明细导出的唯一收支解释。退款冻结归属日、币种、金额与分类分配；跨月“回冲原日期”会落在原消费日，报表明细同时显示归属日与实际到账时间。
- 定投提醒和自动执行共用月末锚点周期引擎，覆盖闰年及 29/30/31 日。缺汇率时只汇总已估值金额并列出未估值币种；总览不再显示精确净资产占比或比例条。
- `fixed_asset_cashflow_links` 将购买、维修、升级、耗材和出售统一为“仅登记 / 关联已有流水 / 同时创建流水”。链接一对一冻结资金方向、来源金额、记账金额、实际汇率和流水所有权；保存/编辑/删除同事务执行，用户关联流水不被误作废，系统创建流水随来源作废。
- 同步账号改为 PBKDF2 verifier + 一次性 HMAC nonce challenge；challenge 绑定服务器、用户名、来源 IP 和有效期。登录产生 15 分钟 access token 与轮换 refresh token，设备会话可由用户或管理员查看、撤销，禁用用户会撤销全部会话；客户端串行化同配置认证，避免并发 refresh 竞争。
- 公网同步强制 HTTPS，客户端拒绝向公网 HTTP 发送 verifier 或 Bearer token；私有局域网 HTTP 必须由服务器显式开启。反向代理头仅接受可信代理，CORS 使用白名单，限流状态落 SQLite；远程管理与浏览器 Cookie 会话默认要求 HTTPS，仅在服务器显式开启 ALLOW_INSECURE_HTTP 时允许私有局域网明文访问。
- 清除仓库内服务器密钥、身份和旧 JSON 运行数据，补齐 `.gitignore`。历史运行密钥按已泄露处理，部署文档要求轮换 `SYNC_SECRET` 并撤销设备会话。
- 验证：全 workspace typecheck 通过；`npm test` 共 **277 项**通过（core 63 · db 80 · logger 5 · sync-server 17 · web 112）；共享包、Web、sync-server 生产构建、桌面资源生成、`cargo fmt --check` 和 `cargo check` 均通过。桌面内置服务器从临时数据目录实际启动，`/api/health` 返回协议 3、nonce 认证和设备会话能力，`/api/ready` 确认 SQLite 数据库正常。

---

## 2026-07-22 — P1 核心正确性、密钥分层与完整设备恢复

**Goal:** 把并发覆盖、悬空主数据、退款归属漂移、物品漏记现金流、跨币种误算、同步审计和备份密钥恢复收敛为当前唯一实现。

- 账本基线提升为 `current_schema_2026_07_22_p1_correctness`（version 108），便携账本提升为 version 5；开发期旧 schema、旧备份与旧同步服务器结构继续明确拒绝，不增加兼容迁移。Repository 更新/删除改为 SQL `version` CAS，受影响行数为零抛出 `ConcurrencyError`，防止多个窗口静默互相覆盖。
- 流水聚合服务统一校验启用的对应收支二级叶子分类、精确拆分合计、账户与转账双方、资产精度及日期/时区快照。流水和转换保存本地日、时间精度、IANA 时区、UTC 瞬间、偏移与 DST 歧义选择；金额工具禁止跨币种直接相加。
- 分类、账户、商户和物品分类的产品入口改为“预览影响 → 归档”或“迁移引用 → 合并”，不再直接删除。合并在单一事务/审计批次内更新流水、拆分、预算、模板、定期交易、对账、转换账户等引用，危险的类型错配、层级错配和已关闭对账账户合并会被拒绝。
- 新增 `refund_allocations`：退款创建或编辑时按原单比例或指定项目冻结原日期、原金额、分类路径、拆分和币种。报表读取冻结分配，后续编辑原支出不会追溯改写退款历史；预检与 doctor 校验总额、引用和快照。
- 物品购买新增三种资金模式：仅登记已有物品、关联已有支出、同时创建支出。`fixed_asset_funding_links` 冻结来源金额、记账币种金额和实际汇率；物品、购买事件、支出与资金链接同事务保存，且禁止一笔支出被重复超额分配。
- 远端提交落地写入带来源提交/服务器/副本及 applied/skipped/conflict 结果的操作历史，并通过 `suppressSync` 防止回声；冲突解决形成独立审计批次。服务器 schema 升为 `server_sqlite_wal_key_envelopes_v2`，增加账本密钥封套端点。
- 密钥体系拆分为服务器账号认证和账本端到端加密：Argon2id 密码封套包装随机数据密钥、附件密钥和备份密钥；支持只重包封套的密码修改和保留历史读能力的数据密钥轮换。密文提交使用 key id，已解锁密钥只驻留当前会话。
- 加密备份容器升为 v2，并内含密码包装的密钥封套；文件与原账本密码即可在全新设备解密。可移植备份只含业务账本，完整设备备份另含账本身份、审计、同步游标/冲突和附件传输状态；手动/导入前备份固定保留，自动备份按小时、日、周分层。导入支持密码解锁、SHA-256、预检、恢复演练、合并或精确恢复。
- 新增专项回归覆盖独立设备备份恢复、错误密码/篡改拒绝、并发 CAS、完整设备状态、物品资金原子性与超额分配、主数据合并归档、拆分/资金快照预检、远端审计与冲突解决审计，以及跨币种求和拒绝。
- 验证：全 workspace typecheck 通过；`npm test` 共 **260 项**通过（core 57 · db 74 · logger 5 · sync-server 15 · web 109）；共享包、Web 与 sync-server 生产构建、桌面资源生成、`cargo fmt --check` 和 `cargo check` 通过。桌面内置资源已核对为账本 schema 108 与服务器 schema v2。

---

## 2026-07-19 — 真实银行对账、周期执行与同步服务器 SQLite WAL

**Goal:** 把仍停留在“开关或展示层”的对账、定期交易和预算结转做成真实账务流程，并把同步服务器唯一 JSON 状态文件替换为可事务恢复的 SQLite 服务。

- 账本 schema 提升为 `current_schema_2026_07_19_reconciliation_schedule_rollover`（version 107），便携备份提升为 version 4。流水状态只保留待确认/已清算；是否已对账由关闭的 `reconciliation_sessions` 与逐笔 `reconciliation_items` 推导，不再把一个可随意写入的状态字符串当作对账事实。
- 新增专用银行对账流程：输入账户、币种、账单截止日与银行期末余额，逐笔勾选账户分录，只读计算“上次期末 + 本次勾选 = 核对后余额”和差额。差额非零只能继续核对或创建明确的余额调整流水；调整影响账户余额但排除收入、支出、预算和报表。对账明细锁定财务字段，只能从最新账期逆序撤销并恢复原清算状态。
- 定期交易改用统一周期引擎，以原始开始日期计算日/周/月/年发生日，支持固定日、月末锚点、IANA 时区、结束日期、漏期全部补齐或只补最近一期。`scheduled_executions` 和生成流水使用确定性 ID；应用启动、每分钟、窗口重新聚焦和恢复前台都会幂等执行。1 月 31 日会得到 2 月末、3 月 31 日，不再漂移。
- 预算结转现在参与真实计算：`none`、`positive_only`、`signed` 分别表示不结转、只结余、结余与超支均结转。每月显示上期结转、可用预算、本月实际、剩余与下期结转；跨币种按当前月初价格折算，缺汇率明确标记。
- 同步服务器账户、邀请码、密文提交、配额、附件索引和管理日志统一迁入 `server.sqlite`，启用 WAL、`synchronous=FULL`、外键、busy timeout、事务批量提交、用户内提交 ID 唯一约束和严格 `server_sqlite_wal_v1` 结构。增加 `/api/ready`、请求体上限、提交游标分页、默认/逐用户提交配额、管理员数据库校验与分页日志/用户接口。
- 新增离线维护 CLI：`server:backup` 用 `VACUUM INTO` 创建一致数据库快照，连同服务器身份、密钥和附件写入逐文件 SHA-256 清单；`server:verify-backup` 校验清单和 SQLite；`server:restore` 先在暂存目录预检，再保留恢复前目录并原子提升。服务 PID 文件阻止运行中维护。Docker 数据卷改挂父目录 `/state`，实际数据位于 `/state/server`，从而支持原子目录替换；Caddy 等待就绪检查。
- 桌面启动器、内置服务器资源、Docker、管理后台和部署文档统一只使用 `DATA_DIR`。管理后台显示 WAL/结构、数据库路径、提交容量与两类用户配额，并可在线执行数据库或附件校验；旧 `sync-data.json` / `DATA_FILE` 路径不再读取或转换。
- 验证：全工作区 typecheck 通过；`npm test` 共 **247 项**通过（core 54 · db 67 · logger 5 · sync-server 15 · web 106）；共享包、Web 与 sync-server 生产构建、桌面资源生成、`cargo fmt --check` 和 `cargo check` 通过。打包后的 `dist/server.mjs` 实际启动后 `/api/health` 返回 `sqlite-wal-v1`，`/api/ready` 返回 `quick_check=ok`；强制终止模拟异常掉电后，正式 CLI 仍成功完成备份、校验与隔离目录恢复。

---

## 2026-07-19 — 附件跨设备同步与文件事务保护

**Goal:** 让附件正文与元数据一样可靠地跨设备、跨服务器流转，并消除数据库提交和文件操作分离造成的残留、丢失与误删窗口。

- 当前 schema 提升为 `current_schema_2026_07_19_attachment_cas_and_replica_state`（version 106）。
  `Attachment` 只同步明文内容哈希、大小和缩略图信息；本机新增 `attachment_blobs`、`attachment_file_ops`、
  `attachment_replica_blobs`，分别记录 CAS 状态、可恢复文件操作和每台服务器的分块进度。
- 浏览器 IndexedDB 与 Tauri `AppData/attachments` 统一采用 SHA-256 内容寻址。写入执行“临时写入 → 回读校验 →
  SQLite 提交 → 原子提升”；启动会完成已提交操作、丢弃未提交暂存。删除进入 30 天回收区，冲突分支仍引用的正文不会清理，
  哈希路径发现异常内容时移入隔离区。
- 新增附件端到端加密协议：远端对象 ID 为服务器/账本/用户/密码域内 HMAC；正文以 4 MiB 分块 AES-256-GCM 加密，
  每块带 AAD 和密文 SHA-256。稳定分块 nonce 仅在内容专属密钥下复用，使中断后可重建同一清单并只补传缺块。
- 同步服务器 HTTP API 升级为 v3，新增对象状态、分块上传/下载、恢复和删除端点。服务端使用 `server.sqlite` 加密对象目录，
  支持默认及逐用户配额、100 MiB 单文件上限、24 小时上传会话、30 天回收区、每小时清理、启动索引重建和全量分块校验。
  管理日志会记录上传、去重、失败、恢复、回收、配额和校验操作。
- 多服务器同步先传播提交元数据，再把本机正文复制到每台健康服务器。缩略图自动补齐；大正文按查看、保存或备份下载；
  当目标服务器缺副本时，客户端会从已有服务器下载、校验，并按目标服务器的独立密码重新加密中继。
- 同步页现在验证协议 v3、账号密码、附件能力、延迟和配额，并展示每台服务器的附件副本结果。附件管理页显示本机/远端状态并可手动取回；
  管理后台显示用户对象、回收区、上传暂存、可调配额和“校验全部分块”。便携备份导出会先补齐正文，导入在预检后暂存，
  文件日志与账本导入同事务提交，失败不留下正文。
- 回归覆盖数据库回滚后清理、提交后中断恢复、损坏备份拒绝、三台服务器使用不同密码、明文不落服务器磁盘、懒下载、N 向中继、
  软删除恢复、上传清单碰撞和配额拒绝。共享包导出同时区分 Vite 开发源码与 Node `dist` 运行时；同步服务器单独构建会先构建依赖，
  避免生产启动回退到 TypeScript 源码而找不到 `.js` 模块。
- 同步服务器构建新增独立 `dist/server.mjs`，把工作区运行时依赖打入单文件；直接启动和 Docker 都使用该入口。
  `DATA_DIR`/`DATA_FILE` 可指向尚不存在的新目录，启动前会创建父目录；桌面启动器优先采用显式数据目录。
- 验证：`npm test` 共 **242 项**通过（core 54 · db 65 · logger 5 · sync-server 13 · web 105）；全 workspace
  typecheck、共享包/Web/sync-server 生产构建、`cargo fmt --check` 和 2 项原生附件 Rust 单测通过。同步服务器从干净构建链实际启动，
  `/api/health` 返回协议 3 与 `encrypted-blobs-v1`；浏览器管理后台完成连接和全量分块校验，审计日志正确记录且控制台无错误。
  桌面内置资源重新生成并用随包 Node 实际启动，验证 Web、同步、后台、附件校验及自定义 `DATA_DIR` 均使用当前实现；
  独立 bundle 复制到仓库外后也能创建新目录并启动。当前机器未安装 Docker CLI，未执行容器构建。

---

## 2026-07-13 — 多服务器 N 向同步 Protocol v2

**Goal:** 用服务器身份、提交 DAG 和显式合并完整替换开发期逐事件同步，使多设备、多服务器并发修改可验证、可隔离并最终收敛。

- 建立 `ledgerId / serverId / replicaId / streamEpoch / deviceId` 五类身份。本地 schema 提升为
  `current_schema_2026_07_13_sync_commit_dag_v2_merge_resolution`（version 105），增加提交、聚合修订、
  图头、每副本游标/确认和多分支冲突表；旧事件表、游标和快照协议不再接受。
- 本地写入直接生成 `SyncCommitV2`。流水+拆分、转换链+步骤是原子聚合；lot、消耗和转换缓存由转换
  重建。批量操作进行中保持未封口并阻止同步；回调结束后封口已提交内容，应用重启会恢复异常中断
  的残留提交，事务失败仍整体回滚。
- 提交和修订分别形成 DAG；按依赖应用，非重叠字段保守三方合并。同字段分歧、删除/修改分歧及
  后代整批隔离。冲突解决生成 merge commit，声明并覆盖全部分支；其他设备验证祖先关系后自动关单，
  覆盖不完整或伪造的解决声明标为无效。父节点等待、提交/修订循环、非法修订父节点和无法应用的
  业务快照均有隔离与回归测试。
- `syncReplicas()` 统一执行 pull-all、apply、push-all、re-pull 和收敛校验。单台失败不阻塞健康副本；
  从任一服务器拉到的提交会按该服务器独立密码重新加密并中继到其他服务器。客户端严格验证连续
  序号、内容哈希、完整确认集和提交 ID 碰撞，不信任服务器返回的游标或确认。
- 同步服务器状态升级为严格 version 3，并在当时提供第二代 HTTP 提交端点（现已由 2026-07-19 的 HTTP v3 取代）。
  提交按 ID+SHA-256 幂等，AES-256-GCM AAD 绑定协议、账本、提交 ID 和内容哈希；
  服务器只保存密文，并拒绝批内重复 ID/哈希碰撞。管理员状态与日志改为提交口径。
- Web 手动与生命周期同步共用一个多服务器 orchestrator；同步页展示每副本结果和多分支冲突。
  新设备遇到不同账本时必须输入“替换本机”，随后原子清空本地业务/审计/同步表及附件正文，再采用
  远端 `ledgerId` 重建，绝不静默覆盖。
- 删除未使用的 v1 加密封装，只保留当前带 AAD 的密文格式；重写同步、部署、数据库和 Web 文档，
  更新 README，并重新生成 Tauri 内置 Web/server 资源。额外修复 Windows PowerShell 5 对无 BOM 中文
  启停脚本的误解码，`npm run stop:web` 恢复可用。
- 验证：`npm test` 共 **235 项**通过（core 53 · db 65 · logger 5 · sync-server 10 · web 102）；
  全 workspace typecheck、共享包/Web/sync-server 构建、桌面资源生成通过；`cargo fmt --check`、
  `cargo check` 和 2 项 Rust 测试通过；Windows PowerShell 5 脚本解析通过。浏览器运行时烟测因当前
  浏览器安全策略禁止打开本地地址而未执行。

---

## 2026-07-13 — 退款、可撤销流水与资产转换回溯编辑

**Goal:** 补齐日常记账退款与可恢复作废，并让历史资产转换可以安全编辑，而不是直接篡改派生缓存。

- `Transaction` 增加独立 `refund` 类型与原支出关联、冲减金额/币种、有效/作废状态。支持多次部分退款，拒绝超额退款；退款增加账户现金但不计收入，默认回冲原消费日期、分类和预算，也可在设置中改为按退款日期统计。
- 流水新增、编辑、作废和恢复统一经过服务层校验；已对账流水受保护，原支出存在有效退款时不能作废。流水页可从原支出直接发起退款，并能查看、恢复已作废流水；新增、编辑、作废和恢复都提供 10 秒全局撤销。
- 资产转换支持编辑日期/时间、类型、多步金额、手续费口径、参考汇率、账户和卖出批次匹配。保存前显示回溯影响范围，确认后按日期顺序整体重建 lot、消耗、成本与已实现盈亏；若修改导致历史超卖，整笔事务回滚。
- 转换删除语义彻底改为可恢复的“作废”，移除旧 `deleteConversion` 接口。转换页提供编辑、作废记录和恢复；DCA 执行随转换类型、计划和回溯结果同步更新。
- 仪表盘、余额、预算、趋势、分类报表和 CSV 明细统一排除作废记录，并把退款作为负支出。导入预检增加退款来源、金额上限、币种、记录状态与退款拆分上限校验。
- 演示账本的设备退款改为真实关联原消费，不再伪装成收入。流水批量导入统一经过服务层校验，并在重复原支出被跳过时重映射退款关联 ID；doctor 会检查无效退款、超额冲减和退款分类口径。转换与 DCA 执行的保存、撤销纳入同一数据库事务。
- schema 基线提升为 `current_schema_2026_07_13_atomic_refund_conversion`（version 102），便携备份仍为当前完整格式 version 3。转换产生的链路、步骤、lot 和消耗共享同步 `batchId`；远端批次任一关键实体冲突时整批不落地。
- 验证：`npm test` 共 **220 项**通过（core 52 · db 53 · logger 5 · sync-server 9 · web 101），`npm run typecheck`、共享包/Web/sync-server 生产构建和桌面资源生成通过；`cargo fmt --check`、`cargo check` 与 2 项 Rust 单测通过。
- 浏览器实测通过部分退款保存与撤销、流水作废列表恢复、转换编辑影响预览、转换作废后持仓回算与恢复、退款统计设置和数据自检；自检为 0 问题，控制台无 warning/error。

---

## 2026-07-13 — 删除旧版兼容，收敛当前开发基线

**Goal:** 项目尚未发布，不再维护开发期数据库、备份和同步格式的向后兼容；所有运行路径只接受当前结构，避免迁移猜测掩盖数据错误。

- 删除 v2-v21 历史迁移链，数据库固定为 `current_schema_2026_07_13`（schema version 100）。新库直接创建完整结构；发现旧版本、未知表或字段漂移时只显示“重置本地开发数据”，必须由用户确认，不会自动删除账本或附件。
- 便携备份提升为 version 2，要求包含当前全部实体集合；浏览器自动备份使用新存储键。version 1、缺字段备份和旧同步服务器状态文件会在预检/启动阶段被明确拒绝。
- 删除旧分类 ID 与“历史标签”清理、旧报表 `transactionRange` 参数、`operation_log.server_seq`，以及未被产品调用的快照 LWW/revision 同步实现；保留并强化当前加密事件同步及每服务器确认游标。
- 物品二级分类从迁移中移到应用当前默认数据，由首次播种和维护任务统一补齐；同步服务器状态固定为严格 version 2，事件必须携带合法加密载荷。
- 本次改动取代下方“修复旧账本缺少 `category_id`”的临时兼容方案；该条目仅保留为历史记录。
- `npm test` 共 **212 项**通过（core 52 · db 47 · logger 5 · sync-server 9 · web 99）；类型检查、共享包/Web/sync-server 构建和桌面资源生成通过；`cargo fmt --check`、`cargo check` 与 2 项 Rust 单测通过。

---

## 2026-07-13 — 修复旧账本启动时缺少 `category_id`

**Goal:** 修复一键启动后旧数据库从 v15 升级到物品二级分类 schema 时出现 `no such column: category_id`，且不删除现有账本。

- 根因是 migration v16 先执行当前 schema 的 `idx_fixed_assets_category` 建索引语句，之后才给旧 `fixed_assets` 表添加 `category_id`；全新测试库已包含该列，因此原测试未覆盖真实升级顺序。
- v16 现在先幂等添加 `category_id`，再创建当前 schema 表与索引，随后继续映射旧文本分类、补齐物品字段并提交 migration。此前失败的事务没有写入版本号，重启后会原地重试。
- 迁移测试会先移除最新版测试表的 `category_id` 和索引，只保留旧 `category` 字段，再验证完整升级和分类映射，防止最新版建表结构再次掩盖旧库问题。
- `npm test` 共 **215 项**通过；`npm run typecheck`、共享包构建、Web/sync-server 生产构建通过；桌面内置 Web/server resources 已重新生成。

---

## 2026-07-12 — 缺陷审计、事务隔离与持久化修复

**Goal:** 按真实的保存、后台同步、恢复前台和备份流程审计桌面/移动/Web 数据边界，修复会导致数据串扰、假成功或安全失效的问题。

### Data correctness / durability
- 三套 SQL 驱动统一为 FIFO 顶层操作队列；事务回调接收连接绑定的 driver/store，嵌套操作使用 savepoint。用户保存与后台同步并发时不再被误判为同一事务，一个任务回滚不会撤销另一个任务。
- Collection 的“读取旧值 → 写实体 → 写审计”成为原子操作；导入、恢复、转换、物品事件、批量流水和远端事件全部改用显式事务作用域。重叠的审计批次使用隔离 store，不再串 batch id。
- 浏览器 sql.js 只在顶层事务提交后导出，并等待 IndexedDB 写入完成才报告成功；快照写入严格串行，旧快照不能晚到后覆盖新快照。首次演示账本播种合并为一个原子事务。
- React StrictMode 取消初始化时会关闭尚未发布的 driver/store；原生分享备份使用完整时间戳命名，Android/iOS 仅清理超过 24 小时的分享临时文件。

### Native security / device behavior
- 应用锁改为失败关闭：后台立即遮罩，状态查询不可用时仍尝试设备密码回退，验证失败保持锁定，并阻止 StrictMode/前台恢复触发重复验证。
- Stronghold 仅在快照保存成功后发布新同步凭据；写入或删除失败会销毁实例并锁定 vault，已删除配置不会遗留密码。解锁中途失败也会清理部分实例。
- 401/403/认证失败不再被当成离线；生命周期同步异常会形成可见结果。iOS 扫码移除不支持的 `UPC_A` 选项，Android 保留；本机备份分享文件不再互相覆盖。

### Verified
- `npm run typecheck` 通过；`npm test` 共 **215 项**通过（core 52 · db 53 · logger 5 · sync-server 7 · web 98）。新增覆盖并发回滚隔离、审计上下文隔离、Tauri 根事务排队、sql.js 提交/落盘顺序及 Stronghold 写盘失败。
- 共享包、Web 生产包和 sync-server 构建通过；`cargo fmt --check`、`cargo check` 与 2 项 Rust 单测通过。
- Android/iOS 真机工程仍受当前机器缺少 Android SDK/adb、iOS 需要 macOS + Xcode 的限制；平台权限与系统分享面板仍需发布前真机验收。

---

## 2026-07-12 — 原生凭据、生命周期同步与设备能力

**Goal:** 桌面/移动端用 Stronghold 保存同步密码，移动端提供可选应用锁、相机、扫码、位置、通知和系统分享，并把自动同步提升到应用生命周期。

### Security / sync
- 同步服务器配置抽成共享模块；浏览器密码只写 `sessionStorage`，原生端不再使用 Windows 专属 DPAPI 文件，改为用户本机密码解锁的 Stronghold vault。
- 自动同步从同步页移到应用根级：启用且已有 vault 时启动会提示解锁，随后在启动、固定间隔、恢复前台、网络恢复及 Stronghold 解锁时运行；同一时间只允许一个任务，并按服务器更新延迟、错误和 `serverId`。
- 移动应用锁在设置页确认生物识别/设备密码成功后才能开启；启动和离开后台超过 1 秒后恢复时重新验证。同步失败或冲突可选发系统通知。

### Device input / data
- 流水附件与物品图片、发票、保修凭证增加直接拍照入口；移动端物品条形码接原生扫描器。
- 流水地点可主动读取当前位置；migration v21 在交易表保存纬度、经度和精度，地点实体同步保存坐标。
- JSON 备份在 Android/iOS 优先调用仓库内 `system-share` Tauri 插件：Android 以 `FileProvider + ACTION_SEND` 分享缓存中的真实 JSON 文件，iOS 以 `UIActivityViewController` 分享临时文件；浏览器继续使用 Web Share，不支持时回退下载。
- Tauri 配置加入 Stronghold、notification，以及移动端 biometric、barcode-scanner、geolocation 和本地 system-share；iOS plist 写明 Face ID、相机和使用期间定位用途。

### Verified / remaining native check
- `npm run typecheck` 通过；`npm test` 共 **201 项**通过（core 52 · db 51 · logger 5 · sync-server 7 · web 86）。
- 共享包、Web 生产包和 sync-server 构建通过；`cargo fmt --check`、`cargo check` 与 2 项 Rust 单测通过；`tauri build --debug --no-bundle` 成功链接出 `target/debug/zichan.exe`，Stronghold、notification 和 system-share 已进入实际原生依赖图。
- 当前 Windows 环境只有 JDK 11，且没有 Android SDK/adb，无法生成或编译 APK；iOS 仍需 macOS + Xcode。因此 Android/iOS 平台工程编译、权限弹窗和真机分享面板仍是发布前设备验收项。

---

## 2026-07-12 — Tauri 原生 SQLite、外置附件与响应式基础

**Goal:** 桌面与移动端使用原生 `ledger.sqlite`，浏览器保留 sql.js/IndexedDB；同时完成手机、平板和桌面三档响应式壳，不迁移开发期旧数据。

### Native storage
- 新增 `TauriSqlDriver` 与平台驱动选择：Rust 解析 `AppData/ledger.sqlite` 的绝对 URL，Tauri 通过 `tauri-plugin-sql` 打开，浏览器继续使用 sql.js + IndexedDB。
- Rust SQL 桥为每个顶层事务绑定一个连接，执行 `BEGIN IMMEDIATE`；嵌套事务使用 savepoint。连接启用 foreign keys、busy timeout、WAL 和 `synchronous=FULL`。
- SQL 插件不再预加载相对的 AppConfig 数据库；能力仅保留 load/close/select，写入统一经过原生事务桥。
- migration v20 直接重建开发期附件表，不转换旧 Data URL。SQLite 仅保存存储类型、键、缩略图键、大小和 SHA-256。
- Tauri 附件写入 `AppData/attachments`；浏览器使用独立 IndexedDB Blob。便携备份嵌入正文，导入前校验大小、SHA-256 和缩略图；原生备份以 `AppData/backups` 为事实来源并保留 12 份。
- 原生和浏览器“重置数据”分别清理 SQLite/附件目录或 IndexedDB；设置页自检会实际读取附件正文。

### Responsive UI
- 明确手机 `<768px`、平板 `768–1199px`、桌面 `>=1200px`；手机侧栏替换为五项底部导航和“更多”抽屉，平板使用 84px 图标轨。
- 加入安全区、`100dvh`、44px 触控目标和 `interactive-widget=resizes-content`；手机表单全屏，头尾吸附并锁定背景滚动。
- 总览、流水、转换、游戏、物品、历史、设置、同步、服务器后台、日期范围、月历、分类双栏、图表和表格完成单列/双列重排或受控滚动。
- 新增响应式契约测试，覆盖三个断点、导航/抽屉、安全区、动态视口、44px 触控目标、软键盘、分类滚动和高密度业务页。

### Mobile / verified
- 增加 Android/iOS init/dev/build 脚本；Android 需要 SDK/adb/NDK/JDK 17+，iOS 需要 macOS + Xcode。当前机器只有 JDK 11 且没有 Android target，未生成或验证 APK。
- `npm run typecheck` 通过；`npm test` 共 184 项通过（core 52 · db 51 · logger 5 · sync-server 7 · web 69）。
- Web、共享包、sync-server 构建通过；`release:check` 通过。
- `cargo check`、3 项 Rust 单测通过；`tauri build --debug --no-bundle` 产出 `target/debug/zichan.exe`。
- 本地浏览器视觉验收被浏览器安全策略拒绝，未用其他浏览器自动化绕过；响应式视觉仍需在真机/可用浏览器中做截图复核。

---

## 2026-07-11 — 全局日期区间与年月日视图

**Goal:** 把物品资产已验证的年月日浏览体验推广到所有有时间维度的业务，并统一“从 / 至”筛选语义。

### Core / DB / Server
- 新增共享 `DateRange`、日期预设、严格日期校验和日/月/年边界工具；业务日期统一为本地 `YYYY-MM-DD`，起止日均包含。
- 历史估值只使用记录日当日或之前的最新价格标记，避免未来汇率污染早期流水、转换、游戏和报表。
- 操作日志、批量审计和冲突解决查询支持 `since`（包含）/`until`（排除）并下推 SQLite；同步服务器日志接口支持相同区间，进程内保留量由 500 提升至 5000。

### Web
- 新增共享 `DateRangeBar` 和 `TimelineExplorer`，提供今天、本周、本月、上月、近 3 月、今年、全部、自定义，以及列表/年度/月历/单日钻取。
- 流水、账单、资产转换、游戏记录、物品资产和操作历史接入完整年月日视图；总览、五类报表、账户/对账、预算、同步冲突、服务器日志和价格标记接入统一起止日期。
- 账户区间流水会累计此前过账形成正确期初余额；月度账单按原始日期锚点展开，月底不会逐月漂移；报表增加按日/月/年趋势并在导出文件名写入实际区间。
- 物品耗材时间线同时记录安装与更换/丢弃日期；筛选后的游戏赛季不展示无法可靠分摊的每小时指标。

### Docs / Verified
- 更新 `docs/web.md`、`docs/db.md`、`docs/cloud-sync.md` 和本工作日志。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：173 tests 通过（core 52 · db 51 · logger 5 · sync-server 7 · web 58）。
- `npm run build -w @zichan/web`、`npm run build -w @zichan/sync-server` 与 `npm run build` 通过。

---

## 2026-07-11 — 分类管理入口合并

**Goal:** 消除设置页和管理页同时维护收支分类造成的职责重叠，建立唯一分类中心。

### Web / DB
- 管理页重组为“分类与资料中心”，提供收支分类、物品分类、标签与商户、其他资料四个页签；收支分类分为结构管理和快捷显示与排序。
- 设置页移除完整分类管理器，只保留高频/隐藏数量、记账弹窗默认分类范围和“进入分类中心”按钮；按钮会直达快捷显示与排序。
- 分类选择器默认范围写入 `Setting.categoryPickerDefaultScope`，随备份和同步流转；临时“显示隐藏”只作用于当前弹窗。
- migration v19 为现有账本补齐 `frequent` 默认值，避免升级后突然展开数百个隐藏分类。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test -w @zichan/web -- transactions.test.ts`：10 tests 通过。
- `npm test -w @zichan/db -- item-migration.test.ts`：1 test 通过。
- `npm test`：159 tests 通过（core 46 · db 50 · logger 5 · sync-server 7 · web 51）。
- `npm run build -w @zichan/web` 与 `npm run build` 通过。

---

## 2026-07-11 — 大量分类滚动修复

**Goal:** 修复显示隐藏分类后，记账弹窗和设置页二级分类无法完整滚动的问题。

### Web
- 记账分类选择器改为受视口约束的固定双栏滚动区；一级、二级列表分别设置 `min-height: 0` 和纵向滚动，滚轮不再被外层弹窗截走。
- 设置页“快速记账分类”使用响应视口的确定高度；一级分类和二级分类独立滚动，右侧批量操作栏在滚动时保持吸顶。
- 两处滚动容器均限制横向溢出，并使用 `overscroll-behavior: contain`、稳定滚动条和纵向触控手势。

### Docs / Verified
- 更新 `docs/web.md`，明确大量分类在记账和设置中的滚动行为。
- `npm test -w @zichan/web -- --run`：50 tests 通过。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-10 — 模块币种、规范化转换与物品资产完整生命周期

**Goal:** 完成各模块默认币种、买卖手续费口径、持仓成本，以及物品资料、用量、耗材、目标和日期视图。

### Core / DB
- `Setting` 增加日常记账、投资成本、物品资产和游戏结算四个模块默认币种；历史记录保存自身币种，不随设置变化。
- 转换步骤区分成交本金/账户实扣、成交毛额/实际到账，支持来源包含、来源另付、目标扣除和第三资产另付的多条手续费；参考汇率与实际成交/有效汇率分开。
- Lot 同时保存原始付款资产/数量和账面成本币种；组合估值按每个 Lot 的成本币种折算，不再直接相加不同货币。
- 价格标记构建可逆汇率图，支持直接、反向和最短跨币种折算；缺汇率时停止制造虚假汇总并返回明确提示。
- 物品资产加入一级/二级分类、完整资料、附件用途、生命周期事件、次数/公里/小时/自定义用量、耗材寿命和冻结成本基数的目标。
- 月度预算保存创建时币种；migration v16-v18 负责规范化转换/物品模型、残值录入口径和预算币种补齐。

### Web
- 设置页可分别选择全局报表及四模块默认币种；交易、预算、账单、定投、转换、游戏和物品表单使用对应默认值。
- 转换弹窗支持多步骤、多手续费、包含/另付切换、账面折算、市场参考率和本金/实扣/毛额/实收实时预览。
- 物品资产页支持图片、发票、保修、序列号、条形码、购买记录、当前残值/累计损耗录入、用量、耗材、目标和完整时间线。
- 新增概览、年度、月历和日视图，可按日期查看购买、维修、耗材、残值、出售、报废、清退和赠出。
- Dashboard、流水、预算、游戏和报表统一折算到全局报表币种；原币保留展示，缺失汇率有可操作提示。

### Docs / Verified
- 更新 `README.md`、`docs/data-model.md`、`docs/db.md` 和 `docs/web.md`。
- `npm test`：158 tests 通过（core 46 · db 50 · logger 5 · sync-server 7 · web 50）。
- `npm run typecheck`、`npm run build`、`npm run build -w @zichan/web` 均通过。

---

## 2026-07-09 — 记账弹窗放大与完整分类体系

**Goal:** 让日常记账弹窗更适合大量分类，并补齐真实账本可用的默认分类体系。

### Web
- `EntityFormModal` 支持按表单指定弹窗宽度；日常收支表单扩大到 880px，并让二级分类字段横跨整行。
- 分类选择器两栏面板增大：一级分类列更宽，二级分类区更高，适配几十个分类时的查找和滚动。
- 默认分类体系扩展为完整生活账本：食品餐饮、交通出行、购物消费、居家生活、医疗健康、学习成长、休闲娱乐、家庭人情、金融税费、其他支出，以及工作收入、投资资产、其他收入等收入分类。
- 维护任务会把新增内置分类写入现有开发库，并同步内置分类名称、父级、颜色和排序；无自定义子类的旧一级分类会自动清理，避免它们变成可选叶子分类。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：136 tests 通过（core 40 · db 45 · logger 5 · sync-server 7 · web 39）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-09 — 分类选择器与快捷记账入口

**Goal:** 参考 ezBookkeeping 的录入体验，解决二级分类过多挤在普通下拉里的问题，并给侧边栏增加快速记账入口。

### Web
- 通用 `EntityFormModal` 新增 `category` 字段类型：按“一级分类 / 二级分类”两栏展示，支持搜索、当前选择高亮和可选清空。
- 日常收支、交易模板、拆分明细、预算、定期交易和商户默认分类改用新的分类选择器。
- 左侧“日常收支”导航项新增圆形加号，点击后切到流水页并直接打开新增记账弹窗。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：136 tests 通过（core 40 · db 45 · logger 5 · sync-server 7 · web 39）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-09 — 真实流程优化收口与桌面发布检查

**Goal:** 按真实使用流程继续补齐同步、导入、批量整理、数据安全和桌面发布验收。

### Web / DB
- 同步页新增首次配置向导：本机服务器、局域网电脑、公网域名三种入口，可套用到当前服务器并测试连通性。
- 同步 ready 口径改为必须有同步密码；token 只代表已登录，不再被误显示为可直接完成加密同步。
- 冲突保留/字段级合并后自动运行数据自检；遇到转换缓存过期会自动重算，并在同步结果区提示通过或问题数量。
- 导入预览改成业务字段 diff：忽略 `id/createdAt/updatedAt/version/isDeleted`，并显示变化字段示例。
- 批量修改预览显示前几条流水的改前/改后；保存和预览共用同一套补丁逻辑。
- 数据安全状态（最近自检、恢复演练）写入 `settings.dataSafetyStateJson`，通过 migration v14 自动补列，随账本备份迁移。

### Desktop / Docs
- `@zichan/desktop` 新增 `release:check`：构建 Web、构建 sync-server，并执行 Tauri Rust 命令层 `cargo check`。
- 更新 `docs/web.md`、`docs/cloud-sync.md`、`docs/desktop.md`，补同步向导、业务导入预览、批量 before/after、数据安全持久化和桌面发布清单。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：136 tests 通过（core 40 · db 45 · logger 5 · sync-server 7 · web 39）。
- `npm run build -w @zichan/web` 通过。
- `npm run release:check -w @zichan/desktop` 通过。
- `npm run build` 通过（logger/core/db）。

---

## 2026-07-08 — 去旧兼容与真实流程优化

**Goal:** 按“还没发布、没用户就不背旧兼容”的原则，完成真实记账流程 1-9 项，暂不做新手引导。

### Web
- 交易、模板、账单表单的分类选项会随收入/支出动态切换，并只展示二级分类；文本标签字段从类型、表单、筛选、搜索、播种和测试中移除。
- 维护任务改成当前版本基础资料补齐：常用标签、地点、模板、预算、定期交易，并清理开发期临时标签。
- 流水页补高级查询预设；报表明细可带筛选跳回流水页整理；管理页增加搜索和重复名称提示；备份列表改为表格展示大小、校验和操作状态。
- 历史页默认过滤系统初始化和无业务变化日志；同步页默认不启用服务器，测试/验证账号密码带 5 秒超时、延迟和错误提示。

### Sync Server / DB
- 下线状态同步 HTTP 路径：服务端删除状态快照端点，`@zichan/db` 删除对应 HTTP 传输导出，端到端服务器测试只覆盖加密事件流和多服务器 relay。
- 同步服务器数据文件只认当前 v2 envelope；管理后台用户列表移除快照/版本列，只展示事件数和用户状态。
- 新库迁移不再创建交易文本标签列；migration v12 会从现有开发库的 `transactions` 和 `scheduled_transactions` 中删除该列；应用层只使用实体标签 `tagIds`。

### Docs / Tests
- 更新 `docs/web.md`、`docs/db.md`、`docs/cloud-sync.md`、`docs/event-sync-design.md`，去掉状态同步和文本标签描述。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：135 tests 通过（core 40 · db 44 · logger 5 · sync-server 7 · web 39）。
- `npm run build -w @zichan/web` 通过（Vite 仍提示主 chunk 超 500 kB，构建成功）。

---

## 2026-07-08 — 真实记账流程打磨与修复

**Goal:** 按真实账本流程修复筛选、批量整理、历史、报表和同步页里会卡住的点。

### Web
- 新增 `src/db/maintenance.ts` 启动维护任务：补齐常用标签、地点、模板、预算和定期交易，并清理开发期生成的临时标签。
- 首次播种演示数据改为系统审计批次，维护任务也写系统批次；历史页默认显示“用户相关”，隐藏系统初始化和无业务变化日志，仍可切到全部来源审计。
- 交易页基础筛选、高级查询和批量修改的分类选项统一只展示二级分类；日历页默认选择最近有流水的日期。
- 通用实体表单补 `label htmlFor`、`id`、`name`，改善键盘/无障碍和自动化测试识别。
- 报表页日常收支支持本月/上月/近 3 月/全部范围；分类图表和分类表可点击下钻到流水明细，明细支持 CSV 导出。
- 同步页拆分“测试连通性”和“验证账号密码”，保留服务器 ID、延迟、认证状态和错误信息。
- 清理 React inline style 中 `border` 与 `borderColor` 混用的警告点。

### Docs / Tests
- 更新 `docs/web.md` 说明基础资料维护、历史降噪、二级分类收敛、报表下钻和同步测试。
- 新增 web 报表测试，覆盖上月范围和分类明细下钻。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：137 tests 通过（core 40 · db 44 · logger 5 · sync-server 9 · web 39）。
- `npm run build -w @zichan/web` 通过（Vite 仍提示主 chunk 超 500 kB，构建成功）。

---

## 2026-07-08 — 操作历史产品化

**Goal:** 把底层 `operation_log` 做成可查、可解释、可导出的操作历史页。

### Core / DB
- `OperationLogEntry` 增加 `beforePayload`、`afterPayload`、`changedKeys`、`diffJson`、`batchId`、`source`、`actorName`。
- SQLite migration v11 给 `operation_log` 补改前/改后/diff/批次/来源字段，并新增 `audit_batches`、`sync_conflict_resolutions`。
- `SqlLedgerStore` 新增 `withAuditContext`、`createAuditBatch`、`finishAuditBatch`、`listAuditBatches`、`listConflictResolutions`。
- `resolveConflict` 可写入冲突解决记录，保留本地/远程/最终 payload 和 changed keys。

### Web
- 新增左侧“历史”页面：按时间、记录类型、操作类型、实体、来源和关键词筛选。
- 历史列表合并展示实体操作、批量操作和同步冲突解决；右侧详情展示字段级改前/改后和 JSON 快照。
- 日常收支批量修改接入 `audit_batches`，历史页可折叠为一条批量记录并展开查看每条流水 diff。
- 同步冲突保留本地/远程时写入冲突解决记录。
- 历史页支持 CSV/JSON 导出。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：136 tests 通过（core 40 · db 44 · logger 5 · sync-server 9 · web 38）。
- `npm run build -w @zichan/web` 通过（Vite 提示主 chunk 超 500 kB，构建成功）。

---

## 2026-07-08 — 日常账本查询、日历、批量整理与导出

**Goal:** 补齐日历视图、高级 AND/OR 查询、保存筛选、批量修改、报表图表和 CSV/Markdown/Mermaid 导出。

### Core / DB
- 新增 `TransactionSavedView`，用于保存普通筛选 + 高级查询 JSON。
- SQLite migration v10 创建 `transaction_saved_views`，并接入 `LedgerStore`、操作日志、备份导入/导出、预检、快照同步和冲突映射。

### Web
- 流水 selector 新增高级查询模型：组内 `AND`、组间 `OR`，支持日期、时间、类型、一级/二级分类、金额、账户、商户、标签、地点、状态、附件等字段。
- 日常收支页新增保存筛选、可展开高级查询器、日历视图和列表多选。
- 批量修改支持分类、商户、账户、状态、地点、追加/移除标签；金额不开放批量修改。
- 报表页新增“日常收支”页签、分类支出图表，并支持导出 CSV、Markdown 表格和 Mermaid 饼图源码。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：134 tests 通过（core 40 · db 42 · logger 5 · sync-server 9 · web 38）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-08 — 交易录入细节、二级分类、标签地点附件

**Goal:** 参考 ezBookkeeping 的交易录入体验，补齐时间、地点、标签、文本备注、图片附件和二级分类基础。

### Core / DB
- 新增 `TransactionTag`、`TransactionLocation`、`TransactionTemplate`。
- `Transaction` 新增 `time`、`timezone`、`tagIds`、`locationId`、`locationName`，标签统一走实体 `tagIds`。
- SQLite migration v9 创建标签、地点、模板表，并给 `transactions` 补交易时间/地点/标签列。
- 备份导出/导入、预检、snapshot 同步、事件同步实体映射覆盖新实体；导入去重纳入交易时间。

### Web
- 分类工具支持一级/二级路径展示；交易、预算、拆分、账单表单只允许选择叶子分类，保存时也校验不能写入一级分类。
- 通用实体表单支持 `time`、多选、长文本和图片/PDF 文件字段。
- 交易表单新增交易时间、时区、地点、标签、文本备注和附件/图片上传；编辑时预览已有交易附件。
- 交易保存会自动记忆新地点；删除流水时一并软删除其附件。
- 日常收支页新增模板快记按钮；管理页新增标签、地点、交易模板 CRUD。
- 筛选栏补商户、标签、状态、金额范围；搜索覆盖地点和实体标签。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：131 tests 通过（core 40 · db 42 · logger 5 · sync-server 9 · web 35）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-08 — 轻量记账模式

**Goal:** 让日常记账默认只关心消费和收入，不强迫用户维护银行卡、信用卡、还款和对账。

### Core / DB
- 新增 `LedgerMode = 'spending' | 'accounts' | 'assets'`，并在 `Setting.ledgerMode` 持久化。
- SQLite migration v8 给 `settings` 补 `ledger_mode`，旧账本缺省按 `'spending'` 解释。
- 演示数据默认进入轻量记账；真实流程测试写入账户模式，覆盖设置字段的存取。

### Web
- 「日常收支」默认只显示流水、预算、账单；账户 Tab、账户筛选、转账类型、交易状态和对账入口在轻量模式隐藏。
- 收支表单、定期交易表单、商户表单按模式收敛字段；轻量模式保存时会清空账户/转账字段，并拦截转账流水。
- 设置页新增“记账模式”切换：轻量记账、账户记账、完整资产账本。
- 管理页在轻量模式隐藏账户管理段，商户列表不显示默认账户列。

### Docs / Tests
- 更新 `docs/data-model.md`、`docs/db.md`、`docs/web.md` 说明轻量默认和 v8 迁移。
- 新增 web 表单测试，覆盖轻量模式隐藏账户/转账字段、账户模式保留进阶字段。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：129 tests 通过（core 40 · db 41 · logger 5 · sync-server 9 · web 34）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-08 — 日常记账增强（导入暂缓）

**Goal:** 参考成熟记账工具补齐日常记账能力；CSV/银行导入先不做。

### Core / DB
- `Transaction` 扩展为收入、支出、转账三类；新增状态 `pending/cleared/reconciled`、商户、退款关联和转账目标字段。
- 新增 `Category`、`Payee`、`TransactionSplit`、`BudgetCategory`、`ScheduledTransaction`、`ReconciliationSession`。
- 余额引擎支持转账双腿过账：转出账户扣减、转入账户增加；转账不计入月度收入/支出。
- 分类汇总支持拆分明细；一笔消费可拆到多个分类后进入预算和 Top 分类。
- SQLite migration v7 创建记账增强表，并给旧 `transactions` 表补 transfer/status/payee/refund 字段。
- 备份、事件同步、冲突分类和冲突箱实体映射覆盖新增记账实体。

### Web
- 「日常收支」页改为四个工作区：流水、账户、预算、账单。
- 流水区支持收入/支出/转账、状态、商户记忆、退款关联、拆分交易、分类和商户快速新增。
- 账户区显示账户 running balance，可按账户/币种看流水，并可一键把当前账户已清算流水标记为已对账。
- 预算区维护月度分类预算，显示已用、剩余、超支；拆分交易按拆分分类进入预算。
- 账单区维护定期交易，可手动生成下一期 pending 流水并推进下次日期。
- 管理页新增分类、商户、分类预算和定期交易 CRUD；seed 数据补默认分类、商户、预算、账单和转账示例。

### Docs
- 更新 `docs/data-model.md`、`docs/db.md`、`docs/web.md` 的记账模型、迁移、页面和表单说明。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：127 tests 通过（core 40 · db 41 · logger 5 · sync-server 9 · web 32）。
- `npm run build -w @zichan/web` 通过。

---

## 2026-07-07 — 同步服务器路径、日志与连接测试

**Goal:** 完善同步服务器安全路径、管理员日志，以及同步页按服务器测试密码和延迟。

### Sync server
- `@zichan/sync-server` 支持 `BASE_PATH=/xxxxx`，Web、同步 API、账号管理 API 都可挂到端口后的路径前缀；未带前缀访问 `/api/*` 会返回 404。
- `/api/health` 返回 `basePath`；`/api/admin/logs` 返回最近服务日志，支持 `limit` 和 `level` 过滤。
- 日志覆盖登录、注册、限流、同步推送、快照更新、邀请码、用户禁用和注册策略变更；不记录账号密码、会话凭据、authProof、密文内容或邀请码明文。
- 数据文件 v2 envelope 持久化最近 500 条日志。

### Web
- 「同步」页改为结构化服务器列表：中文别名、协议、主机、端口、服务路径、启用状态、用户名、每服务器独立密码和邀请码。
- 每台服务器可单独「测试」，同时检查健康接口、登录密码是否正确、服务器 ID 和连接延迟。
- 同步结果按服务器别名展示推送、应用、冲突和延迟；密码和登录 token 仅保存在当前页面会话内。
- 「服务器管理」Tab 新增最近日志表，并继续支持在线启动本机服务器、检查健康、管理注册/邀请码/用户。

### Docs / deploy
- Docker Compose 与镜像环境变量加入 `BASE_PATH`。
- `apps/desktop/scripts/server.mjs` 启动时打印 Base path。
- 更新 `docs/cloud-sync.md`、`docs/desktop.md` 的多服务器配置、安全路径、日志与测试说明。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test`：123 tests 通过（core 38 · db 40 · logger 5 · sync-server 9 · web 31）。
- `npm run build -w @zichan/web` 通过。
- `node --check apps/desktop/scripts/server.mjs` 通过。

---

## 2026-07-07 — 桌面在线启动本机服务器

**Goal:** Web-only 启动时服务器管理必须是未启用/未连接状态；Tauri 桌面端支持从界面在线启动本机服务器。

### Desktop
- Tauri Rust 端新增 `desktop_server_status`、`desktop_start_server`、`desktop_stop_server` 命令。
- 桌面命令会检测 `127.0.0.1:8787`、校验 `serverId` 并返回数据文件位置；管理页使用已登录管理员账号的会话。
- 在线启动复用 `apps/desktop/scripts/server.mjs`，默认 `HOST=0.0.0.0 PORT=8787`；dist 缺失时尝试执行
  `npm run server:build -w @zichan/desktop`。
- 只停止由桌面在线启动的进程；如果 8787 是外部脚本启动的服务，页面会提示不能安全停止。

### Web
- 新增无依赖 Tauri invoke 适配器；普通浏览器没有 invoke 时自动降级为 Web 模式。
- 移除左侧独立「服务器」导航，把「服务器管理」并入「同步」页 Tab。
- 「服务器管理」默认显示本机服务状态：Web 模式为未启用，Tauri 模式可在线启动/停止。
- 管理连接拆成「检查」和「管理」：未登录时只能健康检查，成员访问管理接口返回 403，不能误认为已授权。

### Verified
- `npm run typecheck -w @zichan/web` 通过。
- `cargo check`（Tauri desktop）通过。
- `npm run build -w @zichan/web` 通过。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：122 tests 通过。

---

## 2026-07-07 — 桌面启动脚本与固定电脑服务模式

**Goal:** 完善桌面端相关启动链路，让 Web 开发、Tauri 桌面壳、纯同步服务、固定电脑一体服务都有清晰入口和清理方式。

### Desktop + scripts
- 根启动脚本新增模式：`web | sync | server | desktop | all`。双击 `start.cmd` 仍默认 Web；
  命令行可用 `start.cmd server`、`start.cmd desktop`，POSIX 可用 `bash scripts/dev-start.sh server`。
- 停止脚本默认清理 `5173` 和 `8787`，也支持按模式停止：`stop.cmd server`、`npm run stop:server`。
- 根 `package.json` 增加 `start:web`、`start:sync`、`start:server`、`start:desktop`、`start:all`
  以及对应 stop 脚本；`npm run server` 直达桌面一体服务。
- `apps/desktop` 的服务器脚本拆成 `server:build` / `server:run` / `server`，便于构建和排错。
- 桌面一体服务默认 `HOST=0.0.0.0`，方便固定 IP 电脑作为局域网服务器；仍可改成 `127.0.0.1` 仅本机访问。
- `server.mjs` 增加 dist 缺失检查和 Windows ESM file URL 兼容，避免直接运行时静默 404。
- `sync-server` 主入口支持 `HOST` 环境变量。

### Docs
- 更新 `README.md`、`docs/desktop.md`、`docs/cloud-sync.md` 的启动命令、端口清理和固定电脑服务器说明。

### Verified
- PowerShell parser：`scripts/dev-start.ps1`、`scripts/dev-stop.ps1` 通过。
- Node syntax：`node --check apps/desktop/scripts/server.mjs` 通过。
- 临时端口 `18787` 实际启动 `npm run server:run -w @zichan/desktop`：`/api/health` 返回 ok，`/` 返回 200；
  验证后已停止临时进程。
- `cargo check`（Tauri desktop）通过。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：122 tests 通过。
- `npm run build -w @zichan/web`、`npm run build -w @zichan/sync-server` 通过。
- 当前环境没有 `bash`，POSIX shell 脚本未能执行 `bash -n`。

---

## 2026-07-07 — 统一服务器与管理后台

**Goal:** 桌面常开电脑、NAS、云服务器都能运行同一套服务；Web、同步、后台可按开关组合。

### Sync server
- `@zichan/sync-server` 从纯同步服务升级为统一服务：`ENABLE_WEB` 托管 Web 构建产物，`ENABLE_SYNC`
  控制 `/api/*` 同步接口，`/api/admin/*` 提供账号角色保护的管理 API。
- 数据文件使用 v2 envelope：`users`、`invites`、`registrationMode`。
- 新增注册策略 `open | invite | closed`、邀请码创建/禁用、用户禁用/启用、运行状态统计。
- 管理 API 只返回元数据：不暴露 `authHash` 或密文 payload。
- 静态 Web 服务支持 `/`、`/app/*` 和 Vite `/assets/*`，可与 `/api/*` 同域部署。

### Web + desktop + deploy
- Web 新增「服务器」页面：连接任意服务器，管理注册策略、邀请码和用户状态。
- 同步页注册增加可选邀请码；`@zichan/db.registerAccount()` 支持 `{inviteCode}`。
- `apps/desktop` 新增 `npm run server -w @zichan/desktop`：构建 Web/同步服务后，用当前用户数据目录启动一体服务；
  默认开放注册，第一位成功完成注册的账号成为管理员。
- Docker 镜像现在同时构建并复制 Web dist；Compose 默认启用 Web+同步，要求显式设置 `SYNC_SECRET`，Caddy 统一反代。
- 更新 `docs/cloud-sync.md`、`docs/desktop.md`、`README.md`。

### Verified
- Targeted: `npm run typecheck -w @zichan/sync-server`；`npm test -w @zichan/sync-server`（8）通过。
- Targeted: `npm run typecheck -w @zichan/web`；`npm run typecheck -w @zichan/db` 通过。
- `npm test`：122 tests 通过（core 38 · db 40 · logger 5 · sync-server 8 · web 31）。
- `npm run typecheck` 全 workspace 通过。
- `npm run build` 通过（logger/core/db）；`npm run build -w @zichan/web` 通过；
  `npm run build -w @zichan/sync-server` 通过。
- 本地 Web dev 地址 `http://127.0.0.1:5173/` 返回 200。
- Docker CLI 未安装，未在本机执行 `docker compose config` / 镜像构建。

---

## 2026-07-07 — 多服务器 N 向事件同步

**Goal:** 让同步服务器拥有稳定 serverId，并把事件确认从单 `server_seq` 升级为按服务器记录，实现多服务器多设备最终收敛。

### 协议与存储
- sync-server 新增稳定 `serverId`：`/api/health` 返回 `{ok, serverId}`；未显式配置时持久化到
  `<DATA_FILE>.server-id`，事件/快照响应也带 `serverId`。
- DB 增加 v6：`sync_known_events`（本机知道的远端事件，可 relay）和 `sync_event_acks`
  （`serverId + eventId -> serverSeq`）。
- `syncEvents()` 先识别服务器 ID，再推送该服务器尚未 ack 的本地/已知事件；拉取后先记录 known event
  与 ack，再静默 apply。旧 `operation_log.server_seq` 只保留兼容/调试，不再决定是否推送。
- 从 S2 拉到的事件会进入 `sync_known_events`，随后同步 S1 时会自动补推给 S1。

### Web + HTTP
- `httpEventTransport` 从 `/api/health` 获取并缓存 serverId；Web localStorage 云和内存 transport 也有 serverId。
- 同步页新增每个端点的 serverId、推送数、应用数、冲突数和错误展示；冲突箱支持 `transaction` 类型。

### Verified
- Targeted: `npm test -w @zichan/db -- event-sync.test.ts` 通过（含两服务器 relay）。
- Targeted: `npm test -w @zichan/sync-server` 通过（含两台真实 HTTP 服务器 relay + 密文断言）。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：120 tests 通过（core 38 · db 40 · logger 5 · sync-server 6 · web 31）。
- `npm run build` 通过（logger/core/db）；`npm run build -w @zichan/web` 通过；`npm run build -w @zichan/sync-server` 通过。

---

## 2026-07-07 — 日常生活收支记账模块

**Goal:** 增加传统记账能力，记录工资、奖金、餐饮、房租、购物等与投资无关的单边收入/支出，并进入余额、备份和同步。

### Core + DB
- `Transaction` 已贯通到 `LedgerStore`，`postingsFromTransaction()` 的收入/支出过账进入现金余额。
- `transaction.ts` 增加分类聚合、月度现金流和分类趋势测试覆盖；交易金额保持正数，方向由 `type` 决定。
- DB 增加 v5 `transactions` 迁移；仓储、事件同步冲突关键字段、快照同步、备份导出/导入都包含 transaction。
- 实体标签在 SQLite 中按 JSON 存储/恢复，避免数组被压成普通字符串。
- 新增 `importTransactions()` 和 `monthlyTransactionSummary()`，支持批量去重导入和月度收入/支出/分类汇总。

### Web
- 新增「日常收支」页面：本月收入/支出/结余、Top 支出分类、近 6 月趋势、日期范围/类型/分类/账户/搜索筛选、流水分组列表。
- 复用 `EntityFormModal` 增加 `transactionForm()`，支持新增/编辑/删除日常流水，默认日期取报表基准日、币种取结算币种。
- Dashboard 增加「本月日常收支」卡片，近期动态展示日常收入/支出；余额派生会计入 transaction postings。
- Seed 增加工资、房租、餐饮、交通、购物、退款等演示流水。

### Verified
- Targeted: `npm test -w @zichan/core`（38）、`npm test -w @zichan/db`（39）、`npm test -w @zichan/web`（31）通过。
- `npm run typecheck` 全 workspace 通过。
- `npm test`：118 tests 通过（core 38 · db 39 · logger 5 · sync-server 5 · web 31）。
- `npm run build` 通过（logger/core/db）；`npm run build -w @zichan/web` 通过。

---

## 2026-07-07 — 数据安全与恢复 + 真实使用打磨

**Goal:** 自动备份、备份校验、导入前预检、恢复演练、冲突数据导出；用真实账本流程跑一遍并修交互。

### 数据安全与恢复
- `@zichan/db` 增加 `preflightImport()` / `validateLedgerBackup()`：校验备份版本、必需数组、重复 ID、
  链路 steps、关键引用（资产/链路/lot/游戏/固定资产等），返回摘要和 error/warning 列表。
- `importLedger()` 现在先跑预检；有硬错误直接拒绝导入，避免坏 JSON 写进当前账本。
- Web 增加 `src/db/backups.ts`：自动备份（IndexedDB KV，60 秒节流，保留 12 份）、手动备份、导入前备份、
  备份下载、恢复演练（临时 sql.js 库导入 + `checkConsistency`）。
- 顶栏导入 JSON 改成：解析 → 预检 → 恢复演练 → 导入前备份 → 用户确认 → 合并导入。
- 设置页新增「备份与恢复」面板：查看备份库、手动备份、对任意备份做恢复演练、下载、导入。
- 同步页冲突箱新增「导出冲突 JSON」，包含本地/远程 payload、字段列表和导出时间。

### 真实使用打磨
- 新增转换表单补「手续费折算」字段；非基础币手续费可明确写入 base 价值。
- 定投录入可关联 DCA 计划，保存后自动写 `dca_execution`，定投报表/提醒不再漏数据。
- 卖出录入默认使用设置里的 lot 匹配方式；保存前校验步骤数量、正数金额、手续费资产、可卖批次、
  手动批次选择，错误信息更具体。
- 通用表单支持默认值；价格、DCA 计划、赛季、游戏记录、固定资产和固定资产事件默认使用报表基准日。
- 新增 `real-workflow.test.ts`：真实流程烟测覆盖新增资产、定投、卖出、固定资产、游戏记录、一致性检查、
  同步关键字段冲突。

### Verified
- `npm run typecheck` 全 workspace 通过。
- `npm test -w @zichan/db`：35 tests 通过。
- `npm test -w @zichan/web`：27 tests 通过。
- `npm test`：106 tests 通过（core 34 · db 35 · logger 5 · sync-server 5 · web 27）。
- `npm run build` 通过（logger/core/db）；`npm run build -w @zichan/web` 通过。

---

## 2026-07-07 — 事件同步落地 + 阶段 B（移动端除外）

**Goal:** 移动端先不做，其余未完成项补齐。

### 事件同步（append-only）
- `@zichan/db` 的事件同步路径补齐测试：`operation_log.server_seq`、游标、`sync_conflicts`、
  `memoryEventTransport`、关键字段冲突分级。`conversion_chain_steps` 现在也参与冲突检测，不再静默覆盖。
- `@zichan/sync-server` 增加 `/api/events`：每用户 append-only 密文事件流，按事件 id 去重，服务器分配
  单调 `seq`；同步服务器只保留事件流 API。
- `httpEventTransport`：逐条事件端到端加密后上传，拉取后本地解密；真实服务器 e2e 断言事件流不泄露
  BTC/ETH 明文。
- Web 同步页改用事件同步：未登录走 localStorage 事件云，登录后走 HTTP 加密事件流；冲突箱读取
  `sync_conflicts`，关键金额/数量/汇率/费用冲突需人工保留本地或远程。

### 阶段 B 产品项
- **定投计划 + 提醒**：DCA plan 进入快照与管理页 CRUD；总览显示下一次执行日、逾期/临近提醒、
  计划金额和默认路径。
- **手续费开关**：设置页增加 `feeCostMode`（真实净流出 / 所有手续费计入成本），服务层、doctor、
  总览和报表按同一口径计算。
- **游戏效率细分**：游戏页增加按账号、按记录类型的收入/支出/净收益条形细分。
- **图表**：报表页按 tab 显示 DCA 累计成本、链路手续费、赛季净收益、固定资产每日成本图表。
- **基准日可配**：设置页增加 `asOfDate`；总览、游戏、固定资产、报表统一使用该日期。
- **附件**：新增通用 `Attachment` 实体、表、迁移、导入导出、同步映射和管理页 CRUD。

### Verified
- Baseline before changes was green.
- Targeted: `npm test -w @zichan/db`（31）和 `npm test -w @zichan/sync-server`（5）通过。
- Web: `npm run typecheck` 全 workspace 通过；`npm test -w @zichan/web`（27）通过；
  `npm run build -w @zichan/web` 通过。

### 剩余
- 移动端仍按用户要求 deferred。

---

## 2026-07-06 — 阶段A：同步正确性 + 服务器生产化

**Goal:** A 里除事件同步外的正确性 + 生产化项（事件同步 B 留下一轮）。

### 正确性修复
- **事务原子化**：驱动加嵌套事务（SAVEPOINT，node:sqlite + sql.js）；`recordSell`/
  `recordConversion`/`deleteConversion`/`mergeInto` 各自包进一个事务；`LedgerStore` 端口 +
  `SqlLedgerStore` 加 `transaction()`。消除"跨多个 put 中途失败留下不一致"。
- **乐观锁**：`SyncTransport` 改为带 `rev`（`pull→{backup,rev}`、`push(backup,baseRev)`）；服务器
  快照带 `rev`，`baseRev` 不匹配返回 409；`syncWithRemote` 捕获 `RevConflictError` 自动
  重拉+重合并+重推。消除并发 push 丢失更新。所有 transport（memory/localStorage/http）改。

### 服务器生产化（apps/sync-server）
- **HMAC 签名令牌**：登录签发 `body.sig`（HMAC-SHA256，7 天过期），无状态、重启不失效；
  secret 持久化到 `<dataFile>.secret` 或 env。校验用 `timingSafeEqual`。
- **限流**：每实例滑动窗口，register/login 10/min、其他 120/min，超限 429。
- **部署**：`Dockerfile`（多阶段，dist 纯 Node 无依赖）+ `docker-compose.yml`（sync-server + Caddy
  自动 HTTPS）+ `Caddyfile`。

### tombstone 回收
- `SqlLedgerStore.purgeTombstonesBefore(cutoff)` + `purgeTombstones(store, days=90)`：物理删除超期
  软删行 + 清理孤儿 steps。设置页加「清理已删除记录（90天前）」按钮。

### 客户端多端点
- 同步页云账户改为**多服务器地址**（每行一个，公网+内网）：登录时逐端点登录（各自 token），
  「立即同步」对每个已登录端点各同步一轮，账号在多台服务器间收敛。

### Verified
- **99 tests** (core 34 · db 29 · logger 5 · sync-server 4 · web 27)；typecheck 干净；web build。
- 单测覆盖：嵌套事务不破坏、乐观锁拒绝/重试、HMAC 篡改拒绝、限流 429、tombstone 物理清除。

### 剩余（A+B 未完）
- **阶段 A**：事件同步（B）+ 冲突分级 —— 最大的一次重写，下一轮专注（先落地设计）。
- **阶段 B**：定投计划+提醒、手续费开关、游戏效率细分、图表、基准日可配、附件 —— 全部未开始。

---

## 2026-07-06 — 固定资产/转换分组折叠+筛选+图表 · 游戏自定义 · 同步设备记录

**Goal:** product polish across Fixed / Convert / Game / Sync + a data-model field.

### Data model
- `FixedAsset.category`（core types + db `tables.ts` + **migration v2** idempotent `ALTER TABLE
  fixed_assets ADD COLUMN category`; PRAGMA-guarded so new & old DBs both work). Seed + form updated.

### Fixed assets (rewrite)
- Status filter (全部/使用中/已售出), grouped by **category**, per-asset **collapsible history**
  (default folded), global **month + event-type** history filters, and a **per-day-cost bar chart**
  for in-use assets. Selector gained `category`.

### Convert (rewrite)
- **Grouped by asset** (`buildConvert` → `groups`): each crypto group header shows holdings / value /
  avg cost / unrealized P&L; groups are **foldable** (first open), with global month + operation
  filters; chains still expand to steps + delete.

### Game
- **Game selector** (dropdown when >1 game) — `buildGameSeason(snap, gameId, seasonId)` filters
  seasons/accounts to the chosen game. Forms default the settlement/quote currency to the configured
  **settlement currency** (`settlementOpts` puts it first) — so "default currency" is customizable.

### Sync
- Device registry now records **applied count** per sync; `DeviceInfo` + `registerSync` extended; the
  device table shows 设备 ID / 上次同步 / 上次应用, refreshed via state after each sync
  (fixes "现在不会显示").

### Verified
- Suite: **95 tests** (core 34 · db 26 · logger 5 · sync-server 3 · web 27); typecheck + web build.
- Vite preview: Fixed shows 4 category groups + chart + collapsible history + filters; Convert shows
  BTC/ETH/GBP/USDT groups with holdings summary + filters; Sync device table shows last-sync time +
  applied count.

---

## 2026-07-05 — 账户 + 端到端加密 + HTTP 同步服务器 + Tauri 桌面壳

**Goal:** accounts / encryption / real HTTP sync server / desktop shell.

### E2E encryption (`@zichan/core`)
- `crypto.ts` — WebCrypto PBKDF2-SHA256 → AES-GCM-256: `encryptJson`/`decryptJson`/`deriveAuthProof`
  (auth proof is a *separate* derivation from the enc key). No DOM/node lib (minimal ambient decls).
  Tests: `crypto.test.ts` (4).

### Sync server + client (`@zichan/sync-server`, `@zichan/db`)
- `apps/sync-server` — pure Node `http`, zero runtime deps: `/api/register|login|events`,
  auth by `sha256(authProof)`, stores encrypted event payloads only. File-persisted.
- `packages/db/http-transport.ts` — `httpEventTransport` encrypts/decrypts per-event payloads +
  `registerAccount` / `loginAccount`. Ambient `fetch` (no lib dep).

### Web + desktop
- **Sync screen** gains a **云账户 (cloud account)** card: server URL / username / password, register +
  login → event sync uses `httpEventTransport` (E2E); password/token in memory only. Falls back to the
  local localStorage event cloud when not logged in.
- **`apps/desktop`** — Tauri 2 shell: `tauri.conf.json` → `../../web/dist`, `Cargo.toml`, `main.rs`/
  `lib.rs`, `capabilities/default.json`, generated icon set.

### Verified
- Suite: **94 tests** (core 34 · db 26 · logger 5 · sync-server 3 · web 26); typecheck clean; web build.
- sync-server e2e: encrypted event sync converges; **server stores ciphertext only**
  (asset codes don't leak).
- **Tauri `cargo build` passed (~2 min) → native `zichan.exe` (~12 MB)**.

---

## 2026-07-05 — 同步网络层 + 多设备 UI + 冲突箱 · 全屏 selector 提取

**Goal:** wire sync's transport + multi-device UI + conflict box; extract remaining screens.

### Selector extraction (task A)
- Extracted `buildConvert` / `buildGameSeason` / `buildFixed` / `buildReport` into
  `src/selectors/{convert,game,fixed,reports}.ts`; screens are now render-only. Reports cells are
  plain strings (no React dep).
- Web tests: `test/{convert,game,fixed,reports}.test.ts` (+11 → **26 web tests**) over the fixtures.

### Sync network layer + UI (task B)
- **`@zichan/db` sync.ts**: `SyncTransport` port (`pull`/`push`), `syncWithRemote(store, transport)`
  (pull → merge → push), `memoryTransport()`. `SyncConflict` now carries both sides' full entities
  for the conflict box. Tests: `sync.test.ts` +2 → 6.
- **web**: `src/db/cloud.ts` — `localEventTransport` (localStorage as a shared event cloud),
  per-tab `getDeviceId` (sessionStorage), device registry. Store now uses the per-tab device id.
- **`Sync` screen** (+ nav): device id, 立即同步 (`syncWithRemote`), device list, and a **conflict
  box** listing entities changed on both sides — shows local vs remote business fields, LWW default,
  and 保留本地 / 保留远程 manual override (§23).

### Verified
- Suite: **87 tests** (core 30 · db 26 · logger 5 · web 26); typecheck clean; web build (82 modules).
- Vite preview end-to-end: sync pushes local → cloud (5 assets); constructed a BTC conflict across
  "devices" → conflict box shows 本地BTC vs 云端BTC, LWW keeps remote; 「保留本地」override flips it
  back and clears the box.

---

## 2026-07-05 — 手动选批次 · web 测试 · doctor · 设置页 · 同步核心

**Goal:** the remaining backlog — manual lot pick, web-layer tests, doctor, settings, sync.

### Service layer (`@zichan/db`)
- **`doctor.ts`** — `checkConsistency` (lot remaining / oversold / orphan consumption / stale chain
  cache) + `recomputeCaches` (rewrite lot remaining/status + chain caches from steps+consumptions).
  Tests: `doctor.test.ts` (4).
- **`sync.ts`** — state-based LWW sync core: `mergeInto(target, snapshot)` + `syncStores(a, b)`;
  conflict detection when both sides changed an entity; idempotent; tombstone propagation.
  Tests: `sync.test.ts` (4). Network/transport + E2E encryption deferred.

### Web
- **Manual lot pick**: AddConversionModal sell + method=manual lists the asset's open lots
  (date/remaining/unit cost), collects `selectedLotIds` in click order → `recordSell`.
- **Settings screen** (+ nav): settlement currency (money symbol follows via `setBaseSymbol`),
  default lot method, run self-check / recompute caches, reset data.
- **Web unit tests**: extracted `buildDashboard` into `src/selectors/dashboard.ts`; added vitest to
  `apps/web` with `test/` (15) over derive, format, and the dashboard selector + a `fixtures.ts`.

### Bugs found (by the new tests / running it)
- `signedMoney(0)` returned `+£0.00` — decimal.js `isPositive()` is true for +0; added `isZero()`
  check (caught by format.test.ts).
- `checkConsistency` threw `[DecimalError] Invalid argument: 01KWRW…` on real data — a ULID
  (starts with a digit) matched a loose `/^\d/` and was fed to `Decimal`. Tightened to a full
  numeric regex; added a ULID regression test. **Caught only by the running app**, not the unit
  tests (which used literal 'GBP'/'BTC' ids) — good argument for the preview smoke test.

### Verified
- Suite: **74 tests** (core 30 · db 24 · logger 5 · web 15); typecheck clean; web build (76 modules).
- Vite preview: self-check reports 「未发现不一致」 on seeded data + recompute (11 chains);
  manual-lot panel lists 5 open BTC lots with unit costs; settings render; header currency dynamic.

---

## 2026-07-05 — 录入表单 + 编辑/删除（gap 1+2）

**Goal:** fill entry/edit gaps — CRUD forms for the remaining entities + edit/delete.

### Service: `deleteConversion`
- `packages/db/src/services.ts` — soft-delete a chain and reverse its lot effects: buy/dca →
  soft-delete produced lots; sell → restore consumed amounts onto lots + remove consumptions.
- Tests: `test/services.test.ts` +2 (delete-buy removes lot; delete-sell restores 0.007 held).

### Generic form framework (web)
- `ui/EntityFormModal.tsx` — field-definition-driven modal; handles add/edit and shows a delete
  button when `onDelete` is passed.
- `forms.tsx` — `EntityFormSpec` factories for asset/account/priceMark/game/gameAccount/
  gameSeason/gameRecord/fixedAsset/fixedEvent (select options come from the snapshot).

### Wired into screens
- New **管理 (Manage)** screen + nav: CRUD lists for assets / accounts / price marks / games /
  game accounts (reusable `Section` component).
- **Game**: add/edit/delete game records (click a row to edit), add season.
- **Fixed**: add/edit fixed assets, add/edit/delete events (click a timeline dot).
- **Convert**: expanded chains get a 「删除此链路」 button → `deleteConversion`.

### Verified (ran it)
- Suite: **51 tests** (core 30 · db 16 · logger 5); web typecheck + build (72 modules) clean.
- Vite preview: Manage renders all 5 sections; account **create → edit → delete** end-to-end
  (new row appears, then removed after delete). Fixed a generics error (`defaults<T>` in
  EntityFormModal).

---

## 2026-07-05 — 服务层 + 导入导出 + 卖出闭环

**Goal:** answer "还有哪里没完善" and fill the highest-value gaps (desktop/mobile deferred).

### Gap review (recorded for later)
Entry/edit UI is the biggest gap (only 新增转换 existed); no game-record / fixed-event /
asset-account / price entry; no edit/delete; no import/export; no balance self-check; no web-layer
tests; sync is v2.

### Added application service layer — `@zichan/db/services`
- `recordConversion(store, {chain, steps})` — save chain, back-fill trace caches, create the
  cost-basis lot for buy/dca.
- `recordSell(store, {chain, steps, method, selectedLotIds?})` — save sell, `matchSell` open lots
  (FIFO/LIFO/average/manual), write consumptions, update lots, back-fill proceeds + realized P&L.
- `exportLedger` / `importLedger` — full JSON backup / restore (upsert merge).
- Tests: `test/services.test.ts` (4) — lot creation, FIFO sell close-out, export→import round-trip
  into a fresh store, bad-version rejection.

### Wired into web
- `AddConversionModal` now calls the services; sells show a **cost-match method** dropdown
  (FIFO/LIFO/average) and run the full lot close-out.
- Header **导出 / 导入 JSON** buttons (`exportLedger` → download blob; file input → `importLedger`
  → `bump`).
- Refactored `seed.ts` to build its DCA/ETH/sell data via the services — business logic is now
  one place, and the seed exercises the service path. Dashboard numbers are byte-identical after
  the refactor (net £6,963.11, unrealized +£126.38, realized +£89.95).

### Verified (ran it)
- Suite: **49 tests** (core 30 · db 14 · logger 5); web typecheck + build (69 modules) clean.
- Vite preview: reseed via services renders identical figures; **新增卖出** end-to-end — a sell
  row appears with 实现盈亏 +£7.64 and BTC holdings drop 0.017501 → 0.016501 (lot remaining
  updated by `recordSell`). Import/export covered by the services round-trip test.

---

## 2026-07-05 — Web 应用（React + Vite）

**Goal:** build `apps/web`, recreating the 5 prototype screens + 3 themes, wired to core + db.

### Added `@zichan/web`
- Scaffold: Vite + React + TS, `index.html`, `styles.css`, `theme.ts` (tokens copied from the
  prototype), `App.tsx` (sidebar/header/theme + screen switch matching the mock's layout).
- **Browser persistence (reuses `@zichan/db`)**: `SqlJsDriver` (sql.js WASM implementing the
  `SqlDriver` port) + IndexedDB blob store (`idb.ts`) + `StoreProvider` context. Same schema/
  repository/audit as node — SQLite everywhere.
- **Data flow**: `snapshot.ts` (load all entities per revision) + `derive.ts` (balances via
  postings, price lookup; crypto holdings from lots, cash from balances, external equity account
  excluded).
- **Screens** (`src/screens/`): Dashboard, Convert, Game, Fixed, Reports — all compute view
  models from `@zichan/core` (`traceChain`, `seasonSummary`, `fixedAssetCost`, `buildDcaReport`,
  `valuePortfolio`/lots). `AddConversionModal` = first end-to-end write flow.
- **Seed** (`seed.ts`): self-consistent demo data — each DCA round is a real GBP→USDT→BTC chain
  that produces its lot; an opening deposit via an equity account; game seasons; fixed assets.

### Fixes / decisions
- **sql.js + Vite**: it's CJS — `optimizeDeps.include: ['sql.js']` (not exclude, which hangs dev);
  `.wasm` loaded via `?url`.
- **Unrealized P&L bug** (found in the running app: −£1,029 instead of +£126): crypto quantity
  must come from **lots**, not chain balances, so value and cost basis share one basis. Fixed in
  Dashboard; reworked the seed so DCA chains + lots + cash outflow are all consistent.

### Verified (ran the app, not just the build)
- `npm run build -w @zichan/web` ✓ (68 modules, wasm copied to dist).
- Vite preview smoke test: sql.js inits, all 5 screens render, figures computed by the core
  (Convert: 0.017501 BTC · 现值 £1,281.07 · 未实现 +£68.72; Dashboard net £6,963.11), and the
  **新增转换** form writes a chain end-to-end (new row appears, expandable, audited).
- Full suite still green: **45 tests** (core 30 · db 10 · logger 5).

---

## 2026-07-05 — DB 层、日志、文档

**Goal:** build the persistence layer, add a logging facility, and write docs.

### Added `@zichan/logger`
- `packages/logger/` — structured, leveled logger (`trace…error`), pluggable sinks
  (`console`/`json`/`memory`/`null`), child loggers with dotted scope + inherited fields and a
  shared live level box. Platform-agnostic (reads `console` off `globalThis`, no DOM/node lib).
- Tests: `test/logger.test.ts` (5) — filtering, scope/field composition, `setLevel` propagation,
  error serialization, JSON sink.

### Added storage port to `@zichan/core`
- `packages/core/src/storage.ts` — `LedgerStore`, `Collection<T>`, `Query<T>`,
  `OperationLogEntry`/`OperationType`. Exported from the core barrel. Defines *what* persistence
  looks like; db implements it.

### Added `@zichan/db`
- `src/driver.ts` — `SqlDriver` async port (`exec/run/all/get/transaction/close`).
- `src/drivers/node-sqlite.ts` — `NodeSqliteDriver` over Node's built-in `node:sqlite`, loaded
  via `process.getBuiltinModule` (see “Decisions” below).
- `src/tables.ts` — declarative table registry; DDL, params, and row⇄entity mapping derive from it.
- `src/schema.ts` — DDL generation + hand-written `conversion_steps`, `operation_log`,
  `schema_migrations`.
- `src/migrations.ts` — idempotent numbered-migration runner (v1 = full schema).
- `src/repository.ts` — `SqlLedgerStore`: generic audited `Collection`s, chain+steps handling,
  operation-log queries.
- `src/index.ts` (driver-agnostic) + `src/node.ts` (`openLedger` convenience; `@zichan/db/node`).
- Tests: `test/repository.test.ts` (7) + `test/integration.test.ts` (3) — CRUD, version/timestamp
  semantics, soft-delete filtering, `where` injection guard, operation log, chain+steps round-trip
  **fed through the core calc engine**, and file-backed persistence across a reopen.

### Operation log (the app's own “记录操作”)
- Every `put`/`remove`/`saveChainWithSteps` writes an `operation_log` row
  `{ at, deviceId, entityType, entityId, op, version, payload, summary }` — durable audit trail
  and the seed of the plan's v2 event-sync.

### Docs
- `docs/db.md`, `docs/logging.md`, this `docs/worklog.md`; updated root `README.md` and root
  scripts to build/test/typecheck all workspaces.

### Decisions / fixes worth remembering
- **`node:sqlite` + Vite:** this Vite version doesn't know the new `node:sqlite` builtin and tried
  to bundle it (tests failed to load). Fixed by loading it through `process.getBuiltinModule`
  (a runtime call no bundler sees) instead of a static `import`.
- **`createdAt` on `put`:** switched `??` → `||` so an empty-string `createdAt` gets stamped
  (callers often construct entities with `createdAt: ''`).
- **Logger platform-agnostic:** defined `ConsoleLike` + `globalThis.console` instead of the ambient
  `Console`/`console`, so no DOM/node lib is needed.

### Verified
- `npm test` → **45 passing** (core 30 · db 10 · logger 5).
- `npm run typecheck` clean · `npm run build` emits `dist` for logger/core/db.

---

## 2026-07-04 — 核心计算库 + 数据模型

**Goal:** import the design handoff and build the core first, redesigning the data model.

- Imported `多资产生命周期记账系统-handoff.zip`; read `README.md`, the full prototype
  `资产记账系统.dc.html`, and its `DCLogic` runtime (`support.js`).
- Reviewed design plan v0.2, flagged ~20 gaps (missing `assets`/`accounts`/`lots`/`price_marks`
  tables, undefined fee/sign conventions, float precision, event-vs-mutable-table conflict, etc.).
- Scaffolded npm monorepo (Node 26, TypeScript, decimal.js, vitest).
- Built `@zichan/core`: entity model v1 (`types.ts`), decimal helpers, balance engine
  (`postings.ts`), conversion-chain cost/proceeds tracing (`conversion.ts`), lots + FIFO/LIFO/
  average/manual sell matching (`lots.ts`), DCA report (`dca.ts`), game-season P&L (`game.ts`),
  fixed-asset daily cost (`fixed.ts`), portfolio valuation (`valuation.ts`).
- Wrote `docs/data-model.md` documenting the redesign and the key conventions (§0), incl. the
  corrected fee-cost model (plan's £251.98 double-counts a mid-chain fee → correct £251.50; a
  `feeCostMode: 'net' | 'sum-all'` switch keeps the alternate figure available).
- Verified: 30 tests passing, typecheck clean, build emits `dist`.

## 2026-11-27 周期统计报告（日报 / 周报 / 自然月与发薪月报）与多渠道提醒

- **背景与目标**：支持用户按需开启日报、周报、月报（支持自然月和自定义发薪日周期，如 10 号发薪对应上月 10 日至本月 9 日）以及连续 N 天未记账提醒，支持 HTML 邮件（`multipart/alternative`）以及 Bark / 飞书 / 钉钉 / 企业微信 / Discord / Slack / Webhook 多渠道同步推送。
- **主要改动**：
  - `packages/core/src/report-digest.ts`：新增纯函数周期计算（含发薪日跨月/小月月末对齐）、`decimal.js` 精确收支/环比/分类 Top 5/大额支出 Top 3 汇总、多币种分离与连续未记账检测。
  - `apps/sync-server/src/smtp-client.ts`：扩展 `buildMessage` / `sendEmail` 支持可选 `html` 正文（`multipart/alternative`，UTF-8 Base64 编码）。
  - `apps/sync-server/src/user-reports.ts`、`store.ts`、`server.ts`：新增用户通知偏好表与发送去重记录表、HTML 邮件卡片模板、多渠道推送发送器（Bark 密钥脱敏存储）、定时调度器（15 分钟扫描，服务端纯内存重放不落盘明文）及 `/api/auth/notifications`、`/api/auth/notifications/test` 接口。
  - `apps/web/src/ui/AccountNotificationsPanel.tsx`、`screens/Account.tsx`：新增「账号 → 报告与提醒」设置页，提供全部开关、发薪日选择与周期提示、隐私模式、推送渠道管理、即时测试发送与最近发送记录。
  - `docs/guides/reports-and-notifications.md`、`docs/README.md`：补充使用说明文档。
- **验证结果**：
  - `npm run typecheck` 全工作区通过。
  - `npm test -w @zichan/core -- test/report-digest.test.ts`：6/6 通过。
  - `npm test -w @zichan/sync-server -- test/user-reports.test.ts test/smtp-client.test.ts test/account-email.test.ts`：14/14 通过。
  - `npm run build:server`（含 `logger`、`core`、`db`、`sync-server` 打包与 `web` 生产构建）通过。

## 2026-12-13 安卓 / 原生端持久保持登录与信任设备滑动续期

- **背景与原因**：原生端（Android / Tauri）连接服务器后，每次退出再打开都会要求重新登录，原因是 `NativeAccountGate` 仅在手动开启生物识别应用锁（默认关闭）时才调用 `unlockRememberedDevice`，且本机信任授权固定 7 天到期且不自动续期。
- **主要改动**：
  - `apps/web/src/offline-access.ts`：将本机信任授权有效期从 7 天调整为 90 天（`TRUSTED_DEVICE_TTL_DAYS = 90`），并在 `unlockRememberedDevice` / `unlockRememberedLocalDevice` 成功恢复时按天滑动续期。
  - `apps/web/src/ui/NativeAccountGate.tsx`：新增 `nativeStartupRestoreMode` 决策逻辑；未开启生物识别锁且未主动退出时，冷启动自动静默恢复本机信任登录并后台解锁 Stronghold 续同步；开启生物识别锁时保留指纹/人脸验证流程；支持 `ACCOUNT_EXIT_KEY` 与 `NATIVE_REQUIRE_LOGIN_KEY` 退出/重登门禁。
  - `apps/web/src/db/store.tsx`：为原生服务器模式启用 `exitAccount`（撤销远端会话、清理本机信任记录与 Stronghold 凭据后锁定重载），并在服务端会话失效（`login_required`）时展示顶部非阻塞重登提示条。
  - `apps/web/src/ui/LedgerProtectionPanel.tsx`：同步更新授权天数与持久登录文案。
  - `apps/web/test/offline-access.test.ts`、`apps/web/test/native-capabilities.test.ts`：补充 90 天滑动续期、超期失效及原生冷启动恢复模式单元测试。
- **验证结果**：
  - `npm run typecheck`：全工作区通过。
  - `npm test -w @zichan/web`：146 个测试文件、1098 个用例全部通过。

## 2026-12-13 修复 Safari 记账选择常用商户 / 常用地点点击失效

- **背景与原因**：macOS / iOS Safari（WebKit）点击 `<button>` 默认不转移焦点，`PayeePicker` 与 `LocationPicker` 外层 `onBlur` 看到 `event.relatedTarget === null` 时会在 `click` 触发前就关闭并卸载下拉面板，导致「常用对象」切换和常用商户/地点点击被吞掉。
- **主要改动**：
  - `apps/web/src/ui/picker-dismiss.ts`：新增 `shouldClosePickerOnBlur` 与 `usePickerDismiss`，通过内部 `pointerdown` / `touchstart` 捕获标记、建议面板 `onMouseDown` 阻止失焦以及外部点击监听实现全平台兼容的弹层关闭逻辑。
  - `apps/web/src/ui/PayeePicker.tsx`、`apps/web/src/ui/LocationPicker.tsx`：统一接入 `usePickerDismiss`。
  - `apps/web/test/picker-dismiss.test.ts`：补充 Safari 失焦与弹层接入回归测试。
- **验证结果**：
  - `npm test -w @zichan/web -- test/picker-dismiss.test.ts`：4/4 通过。
  - `npm run typecheck`：全工作区通过。

## 2026-12-13 发布 1.1.5

- **版本同步**：同步根包、工作区包、Tauri/Cargo 配置、`installed-mode.json`、`compose.yml`、`README.md`、`docs/deployment/production-deployment.md` 与 `docs/release-notes.md` 至 `1.1.5`。
- **验证**：执行 `scripts/release/check-consistency.mjs --tag v1.1.5` 与工作区类型检查/测试。
