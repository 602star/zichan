# 2026-12-11 桌面 1.x 在线升级与旧数据保留验收

本轮在指定 Linux 测试机的隔离目录中完成 AppImage `1.0.4 → 1.0.5 → 1.1.0` 签名在线升级。旧数据由真实发布版 `1.0.2` 原生界面创建，手动替换一次为含修复的 `1.0.4` 基线后，再由应用内更新器完成后续下载、验签、替换和重启。结果适用于本轮 Linux AppImage、同 schema 数据和下述测试环境，不代表所有平台、任意 schema 或跨主版本都已完成安装实测。

随后公开的[正式 v1.1.0](https://github.com/602star/zichan/releases/tag/v1.1.0) 由发布流水线重新构建，完整包校验及平台生命周期检查均通过。下表哈希对应本轮隔离测试构件，正式下载应使用 Release 中各包的 `.sha256` 旁车；发布结果见[工作日志](../worklog.md#2026-12-11--110-正式发布)。

## 环境与构件

- Ubuntu 24.04.5 LTS x86_64；Node 26.13.0；Rust Tauri 2.11.5 / JS API 2.11.1。每个目标均重新构建 Web、服务器和原生程序，版本同时写入 npm、Cargo、Tauri 与安装标记；没有仅改清单版本来冒充目标包。
- 独立 Xvfb `:141`、Openbox、`final-xdg/` 用户目录与 `final-live/Zichan.AppImage`，使用 AT-SPI 操作实际 Tauri 界面和 SQLCipher 存储。HTTPS 源仅监听回环 `localhost:19443`，使用本轮临时 CA 和 updater 密钥；没有发布 GitHub Release、改正式公钥或操作个人账本。
- `1.0.4`、`1.0.5`、`1.1.0` 均产出 AppImage、deb、签名与 SHA-256 旁车。最终封装后重新签名；两种格式均通过 `verify-linux-artifacts.mjs` 的 318 项服务器资源、内置 Node 与包结构检查。deb 完成构建、校验和签名，未执行其系统安装器升级。
- 已发布 `1.0.2` AppImage 从 Release 获取并核对旁车，SHA-256 为 `acde77264dbff621b0cd48a4d19d8d807cb5689e20de307ec7ebd40608b66003`。

最终 AppImage SHA-256：

| 版本 | SHA-256 |
| --- | --- |
| 1.0.4 基线 | `1fb6a49e834565e080a75ab384656d33e061d7899e5ab395fe9bc7e014afb996` |
| 1.0.5 目标 | `abc4c818be79308a8aaa2fcf3d7889ead1952969e7fcafa655512aba5ddcd875` |
| 1.1.0 目标 | `5a7a47f96b419f9dfbbb87bdaffb771259ea471443ecbc377d08ddf8dbe307d7` |

## 旧账本与核验方法

在已发布的 `1.0.2` 中通过原生界面建立密码账本，两笔支出分别为 `12.34`、`56.78`，登记 `26.80` 的物品及购买事件，并附上 PNG 和单页 PDF。设置改为 LIFO、退款计入实际退款日期、账本日手动维护、周日开周和周视图；设备外观设为“青檀纸 · 松烟”与深色。

每个检查点通过应用创建真正的加密 `.zcbak` 备份，使用生产备份扫描、密码解锁、解密及附件读取函数独立审计。所有旧实体按表、ID 与全部字段逐条比较，允许升级后新增记录；逐个解密附件，重新计算 SHA-256，同时对照数据库值与原始文件值。设备外观另以原生无障碍树的 radio checked 状态及 WebView 存储核对。

| 原始附件 | 大小 | 解密内容 SHA-256 |
| --- | --- | --- |
| `old-receipt.png` | 1,499 字节 | `c9606870462a745b0e2e32fab19f06c93b9d756c9330ab4e1680cb5efa0e61cc` |
| `old-receipt.pdf` | 592 字节 | `bfd39a0d3b7ad193b5cc9d45db6b63d9001261078da7a580f0bcd2ba360123da` |

## 实际结果

| 阶段 | 结果 |
| --- | --- |
| 旧版引导至 1.0.4 | 关闭旧程序后只替换 AppImage；启动前核对全部 31 个数据文件字节哈希一致。原密码可解锁，旧实体、附件和设置比较通过。旧客户端自身的硬编码仍需这一次手动引导。 |
| 错误签名的 1.0.5 | 实际下载目标包后拒绝安装，更新记录为 `failed / The signature verification failed`；程序 SHA-256 仍为 1.0.4，继续操作和加密备份审计通过。 |
| 正常 1.0.4 → 1.0.5 | 应用内检查、下载、验签、替换并自动重启；运行文件哈希等于目标构件，界面显示 1.0.5，记录为“已安装”。原密码解锁、全部旧实体、附件和设置核对通过。 |
| 1.0.5 新写入与冷启动 | 新增 `9.87` 支出，正常关闭并重新启动、解锁、生成备份；新旧记录及附件、设置保留。 |
| 正常 1.0.5 → 1.1.0 | 同样由应用内更新器替换和自动重启，没有手动复制目标包。运行文件哈希匹配 1.1.0，界面与成功记录一致；旧实体及新增的 `9.87` 记录均保留。 |
| 1.1.0 新写入与冷启动 | 再新增 `3.21` 支出，关闭并重新启动后用原密码解锁；逐条核对前一步全部记录，旧附件哈希与外观设置通过。同版本清单不再提供升级。 |
| 附件预览 | 升级后在物品“记录与凭证”打开原 PNG、PDF；最终 1.1.0 冷启动后再次预览，核对图片与 PDF 第一页，并保留截图及无障碍树。 |

## 构建修复与回归

首次打包发现 npm 锁定的 JS API 2.12.4 与 Rust SDK 2.11.5 不匹配，Tauri CLI 拒绝继续。最终保留原 Rust SDK，将 JS API 约束为 `~2.11.1`，同步 npm 锁文件；`release:check` 增加锁文件主／次版本一致性门禁及回归用例。最终三版均在保留 CLI 校验、`--locked` 的条件下构建。探索期间的 SDK 2.12.4 构件移入单独目录，未计入上述结果。

- `npm test`：Windows 302 个文件通过、2,043 项通过，1 项 Linux 专用测试跳过；随后在指定 Linux 测试机补跑 `backup-supervisor-lock.test.ts`，2/2 通过、无跳过，覆盖该专用项。
- `npm run test:release`：Windows 43 项通过、8 项按平台／Compose 条件跳过；指定 Linux 测试机补跑这 8 项，全部通过。第一次补跑误用普通 Compose 配置，改为实际升级覆盖配置后重跑通过，原日志保留。
- Rust 全量 29 项通过；外部 schema 契约项导出 schema 134 后单独补跑通过，合计 30 项完成。
- `npm run typecheck`、`npm run lint`、`npm run release:check`、脚本语法和文档本地链接检查通过。真实备份审计覆盖旧版、修复基线、错误签名后、补丁升级后及冷启动、次版本升级后及新写入、最终冷启动。

## 环境限制与证据

本轮 Windows 原生启动被自动审批检查拦截，因此按用户指定转至 Linux；未把本轮结果记作 Windows 便携、MSI 或 NSIS 的在线升级通过。Windows 安装器手动升级的旧证据见[单独验收](windows-installer-upgrade-2026-12-11.md)。跨主版本仅有版本策略回归，未构建并安装 2.0.0；断网、下载损坏和安装失败回退不在本轮新增实测范围。

Linux 测试机 WebKitGTK / JavaScriptCore 2.52.6 在默认 JIT 下，解锁阶段触发 `WebKitWebProcess` 非法指令。最终实测在进程环境设置 `JSC_useJIT=0` 后完成；这项限制仍存在，不能据此宣称默认 JIT 已修复。root 运行、软件渲染和沙箱设置仅用于隔离测试进程。虚拟显示器有画面刷新停滞，调整窗口尺寸后强制重绘再检查 PNG/PDF 和更新状态截图；未修改应用渲染代码。

测试机证据根目录为 `/root/zichan-client-update-20261211`，本机副本在忽略目录 `.tmp/client-update-native-20261211/`：

- `artifacts/<版本>/`：最终候选包、签名及哈希；本机下载后再次核对所有旁车。
- `evidence/final-retention-summary.json` 与各 `final-*.json`：完整检查点、实体比较、附件摘要、程序替换哈希和更新记录；`final-*-audit.log` 保存实际加密备份审计结果。
- `evidence/https-requests.jsonl`：最终链路的 HTTPS 清单与包下载记录；探索流量已另存。
- `evidence/final-cold-update-status.png`、`final-minor-png.png`、`final-minor-pdf.png`：最终冷启动和凭证预览截图。
- `rebuild-final.log`、`evidence/webkit-jit-traps.txt` 及探索日志：保留首次失败和环境限制。备份审计脚本第一次选到了尚未重命名的 `.tmp` 文件，随后改为等待完整 `.zcbak`；冷启动后重新审计通过，原失败记录保留。

合成账本、加密备份、密钥、CA、截图和二进制均留在忽略目录，不提交仓库。复现构建与 HTTPS 清单步骤见[客户端签名更新](../deployment/client-self-update.md)，旧数据逐步核验范围以上述检查点为准。

验收结束后关闭本轮应用、HTTPS 服务、Openbox 和 Xvfb，逐个核对进程归属并确认已退出；恢复构建缓存中暂存的原 bundle 目录。保留构件与证据，清理结果见 `evidence/final-cleanup.json`。
