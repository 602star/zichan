# 启动与构建脚本

`scripts/` 放可直接运行的启动、停止、构建和生产维护脚本。用户入口优先使用根 `package.json` 的 npm 命令；Windows 下需要双击时使用 `windows/` 中的薄 CMD 包装，不在仓库根目录增加 CMD。Linux 生产镜像部署、备份运送和恢复入口位于 `production/`，使用方法见 `docs/deployment/production-deployment.md`。

测试、CI 专用生成器和其他开发工具统一放在仓库根 `tools/`：发布测试位于 `tools/release/tests/`，数据库 schema 契约导出器位于 `tools/ci/`。它们由 npm 命令或 CI 调用，不作为日常双击入口。

`npm run release:check` 同时核对桌面 Rust `tauri` 与 Web `@tauri-apps/api` 锁定版本的主／次版本。当前 SDK 为 Rust 2.11.5 / JS API 2.11.1；更新依赖时须一起维护，防止 Tauri 打包器因 SDK 错配拒绝构建。

Playwright E2E 使用构建产物；根目录的 `npm run test:e2e` 和 `npm run test:e2e:account` 会先构建。直接从 `tools/e2e` 运行用例时，改动 Web 或服务器源码后须先执行 `npm run build:web` 或 `npm run build:server`，避免测到旧 `dist`。本机 Playwright 浏览器未完整安装时，可将 `PLAYWRIGHT_EXECUTABLE_PATH` 指向已安装的 Chrome。失败时先看 `tools/e2e/test-results/<用例>/error-context.md` 中的无障碍树，再核对截图与浏览器控制台。

## Windows 双击入口

| 脚本 | 用途 | 主要产物或地址 |
|---|---|---|
| `windows/start-all.cmd` | 同一窗口编排开发 Web 与服务器，任一退出会停止同组服务 | Web `5173` + 同步/账号管理 `8787` |
| `windows/start-web.cmd` | 启动 Web 开发服务 | `http://127.0.0.1:5173/` |
| `windows/start-sync-server.cmd` | 构建并启动同步 API + Web 管理入口 | `http://127.0.0.1:8787/`，数据位于仓库 `.runtime/sync-server/` |
| `windows/setup-webview2-runtime.cmd` | 显式下载、校验并解包锁定的 WebView2 固定版 | `.tools/webview2-fixed/<版本>/x64/` |
| `windows/build-desktop.cmd` | 运行门禁并构建 Windows x64 完全便携 ZIP | `apps/desktop/src-tauri/target/release/portable/` |

这些 CMD 会检查 Node.js 26.13.0+、npm 和依赖目录；桌面构建还会检查 Rust 与 Perl（vendored OpenSSL/SQLCipher 的 Windows release 构建需要 Perl）。它们不会自动安装依赖、抢占端口或结束其他程序。开发服务以前台方式运行，使用 `Ctrl+C` 停止。

CMD 默认在结束或失败时暂停，以便双击运行时看到诊断信息。终端或自动化调用可设置 `ZICHAN_NO_PAUSE=1`；只检查本机基础工具时再设置 `ZICHAN_CHECK_ONLY=1`。

同步服务器入口显式把 `DATA_DIR` 设为仓库内 `.runtime/sync-server`，不使用 AppData。默认监听 `0.0.0.0:8787` 并设置 `ALLOW_INSECURE_HTTP=1`，需要仅本机访问时设置 `HOST=127.0.0.1`，新数据库采用邀请注册；已有数据库的注册策略不被覆盖。未设置安全路径时，直接打开 `/admin/` 初始化并登录；配置 `ADMIN_ACCESS_PATH` 后使用 `/<安全路径>/admin/`，首次初始化前访问 `/admin/` 会跳转过去。入口也会显示在启动日志中。可信私有局域网可使用 HTTP 账号和管理 Cookie 会话；公网必须配置可信 HTTPS，完整代理与 Cookie 边界见[云同步](../docs/architecture/cloud-sync.md)。

## 日常命令

Web 的 `predev`／`prebuild` 会运行 `node scripts/ocr/prepare-resources.mjs`，按 `scripts/ocr/models.lock.json` 下载并校验 PP-OCRv5 mobile 模型，复制锁定版本的 CPU WASM。生成目录 `apps/web/public/ocr/` 已忽略，不提交二进制；第一次开发／构建需要联网，已存在且校验通过的文件不重复下载。浏览器首次识别只从部署同源按需获取公共资源，详见[本机截图识别](../docs/guides/local-order-ocr.md)。

码图检测使用 `zxing-wasm/reader`，准备脚本从锁定的 npm 包复制并校验 `zxing_reader.wasm`（946,598 字节），与 OCR 公共资源共同生成版本清单，不使用运行时第三方 CDN。依赖开发预构建也包含该 reader，避免首次点击识别触发 Vite 页面刷新。

OpenCV 4.10 的四处 Emscripten 包装函数在构建前转换为普通闭包，产物位于忽略的 `apps/web/.generated/ocr/opencv.cjs`，Vite 开发和生产均使用该版本。源文件 SHA-256 锁定在模型锁中，升级或出现额外动态执行时准备脚本直接失败，需要审查适配；不放开页面 `unsafe-eval`。嵌入的 WASM 不改动，修改说明随开源许可分发。`node --test tools/dev/tests/ocr-opencv-csp.test.mjs` 验证禁用字符串代码生成后的调用语义。

字体分包脚本 `node scripts/split-wenkai-font.mjs` 使用 `cn-font-split` 将 `apps/web/src/assets/fonts/wenkai-screen-1.530-full.woff2` 切分为 4 级按页面渐进加载大包（登录页、首页、常用字、不常用字），并重新生成 `apps/web/src/assets/fonts/wenkai.css` 与 `apps/web/src/assets/fonts/wenkai-manifest.ts`；仅在更新字体版本或大幅调整登录／首页文案字集时手动运行。

| 命令 | 行为 |
|---|---|
| `npm start` / `npm run start:server` | 构建后提供同站 `/`、`/<安全路径>/admin/` 和 `/api/health`，默认端口 8787 |
| `npm run build:server` | 依次构建共享包、服务器和 Web，共享依赖只构建一次 |
| `npm run start:server:built` | 使用现有产物启动；修改源码后须先重新构建 |
| `npm run start:all` | 同时提供服务器与 Vite 热更新页面 |
| `npm run start:web` / `npm run start:sync` | 分别只运行 Vite、只构建并运行 API（无 Web 管理页面） |
| `npm start -- --check` | 只检查依赖、端口和数据目录占用，不构建或创建数据目录 |
| `npm stop` | 请求本仓库启动器停止自己创建的进程；不按端口杀进程 |
| `npm run test:scripts` | 验证启动配置、端口冲突、控制鉴权、正常停止和失败退出 |
| `npm run release:bump -- <版本号>` | 一键同步根与各工作区 `package.json`、`package-lock.json`、Tauri/Cargo 版本和 `docs/release-notes.md` 标题，并自动运行 `release:check`（支持 `--dry-run`、`--no-notes`、`--skip-check`） |
| `npm run release:check` | 校验所有发布版本号、锁文件、Tauri/SDK 主次版本与 schema 文档一致性 |

启动前明确安装依赖：`npm ci`。启动器不会静默安装，也不会抢占端口。可通过 `PORT`、`WEB_PORT`、`DATA_DIR`、`BASE_PATH`、`HOST` 配置入口；终端打印解析后的地址与数据目录。PowerShell/Bash 包装与 CMD 共用 Node 编排器，支持 `--check` 和 `--no-build`（PowerShell 对应 `-Check`、`-NoBuild`）。

Vite 开发页面（默认 5173）将 `/api/*` 同源代理到后端（默认 8787）。`start:all` 自动传入后端地址；单独运行前端时，可用 `ZICHAN_DEV_API_TARGET=http://127.0.0.1:8787` 指定后端，也可在地址后带后端 `BASE_PATH`。开发页面用后端启动日志中的安全路径打开 `http://127.0.0.1:5173/<安全路径>/admin/`（不带后端 `BASE_PATH`），记账应用位于网站根路径 `/`。代理保留 Host/Origin 校验并映射 Cookie 路径，不放宽管理会话的跨域限制。修改代理配置或环境变量后重新启动开发服务；只运行前端不会创建服务器账号。

经隧道或反向代理访问开发页面时，Host 是公网域名，Vite 默认白名单（本机名、IP 字面量）不含它，会在代理生效之前直接返回 `403 Blocked request. This host (...) is not allowed.`。此时需要两个声明：前端在 `apps/web/.env.local` 设置 `ZICHAN_DEV_ALLOWED_HOSTS=<主机名>`（逗号分隔，也可用同名环境变量）；后端设置 `TRUSTED_PROXIES=loopback`，否则回环代理不被信任，`X-Forwarded-Proto: https` 会被忽略，后端按 `http://` 推导来源，同站 Cookie 会话以 `SESSION_ORIGIN_REJECTED` 失败（代理必须覆盖为单一的 `X-Forwarded-Proto: https`，见 cloud-sync 说明）。`TRUSTED_PROXIES=loopback` 期间不要直接访问 `http://127.0.0.1:8787` 的 Cookie 会话：没有代理声明协议时该路径会按设计拒绝。放行主机等于把这个无鉴权、可读取整个源码树的开发服务器暴露给该主机，仅在可信隧道下开启。

`.runtime/launchers/` 存放本次编排的本机控制记录，不应提交或分享。停止使用带随机凭据的本机控制通道，先让服务器正常关闭数据库，超时才结束其子进程。`start:all` 是一个生命周期，停止其中一个会同时停止同组服务。手工启动的 `npm run dev`、旧版启动脚本或其他进程不归此启动器管理，请在原窗口用 `Ctrl+C` 退出。

## 便携发布流程

发布门禁包含启动脚本测试，并在全量测试前完成服务器与 Web 构建，避免干净检出时测试缺少产物。Windows 发布入口在同次构建成功后设置内部标记 `ZICHAN_BUILD_PREPARED=1`，让 Tauri 只准备资源、不重复构建；不要手工长期设置此变量。`npm run build:desktop` 执行完整便携发布门禁；只需要裸 EXE 时使用 `npm run build:desktop:binary`。

固定版 WebView2 不在普通构建中静默下载。首次准备或升级锁定版本时运行：

```cmd
scripts\windows\setup-webview2-runtime.cmd
```

下载元数据来自 `scripts/release/webview2-runtime.lock.json`。准备脚本要求版本、x64 架构、微软 HTTPS URL、CAB SHA-256 和解包后全文件树 SHA-256 全部匹配；CAB 缓存在 `.tools/`，使用 `expand.exe` 解包并验证 `msedgewebview2.exe`、`msedge.dll`、`icudtl.dat` 及 257 个锁定文件。后续 `--check` 会重新计算文件树，缓存被改写也会失败。若已从微软页面手工下载，可传入：

```cmd
scripts\windows\setup-webview2-runtime.cmd --cab D:\Downloads\Microsoft.WebView2.FixedVersionRuntime.x64.cab
```

正式本机构建运行：

```cmd
scripts\windows\build-desktop.cmd
```

它依次验证固定运行时和 `.node-version`，运行版本一致性、发布脚本和开发脚本测试、服务端与 Web 构建、类型检查和全量测试，以 `tauri build --no-bundle --ci -- --locked` 只生成 `zichan.exe`，随后由 `create-windows-portable.mjs` 组装 ZIP。打包器解析桌面 EXE、Node 和 WebView2 的 PE Machine，确保三者都是 x64，并核对内置 Node.js 版本；拒绝 `data/`、数据库、账号会话、服务器身份、开发目录、source map、PDB 和 updater 产物，生成 `portable-mode.json`、逐文件 SHA-256 清单、ZIP 及 `.zip.sha256`。构建先在独立暂存目录完成 ZIP 解压与完整清单复验，成功后才替换同名 ZIP；已有便携目录一律不会被删除。

Linux x64 发布由 `.github/workflows/linux-desktop-release.yml` 在 Ubuntu 22.04 上运行 `npm run build:desktop:linux`，产出 `.deb`、AppImage 及 SHA-256 旁车，并执行安装、升级、卸载和图形启动验收。详见 `docs/deployment/linux-desktop-release.md`。

## 目录职责

以下列出职责与主要入口，具体文件以仓库为准：

| 目录 | 职责与主要入口 |
| --- | --- |
| `scripts/dev/` | 跨平台启动／停止，统一由 `runner.mjs` 编排 |
| `scripts/windows/` | CMD 启动与便携构建、`build-installer.ps1` 安装包构建、`test-installer-vm.ps1` VM 数据升级验收 |
| `scripts/linux/` | 桌面构建和安装生命周期验收、可观测性探针及容器日志快照 |
| `scripts/production/` | Docker 首次安装、部署、备份运送、恢复、自更新验收和 systemd 定时器 |
| `scripts/release/` | 版本检查、锁定 WebView2、Windows／Linux 验包、服务器及客户端签名更新包和清单 |
| `scripts/ocr/` | 模型锁、资源准备和 OpenCV CSP 适配 |
| `scripts/calendar/` | 内置放假调休数据更新 |
| `scripts/split-wenkai-font.mjs` | 霞鹜文楷渐进字体切片与清单生成 |
| `tools/ci/` | 数据库 schema 契约导出与 CI 辅助工具 |
| `tools/dev/tests/`、`tools/release/tests/` | 启动、开发及发布脚本的 Node 测试 |
| `tools/eslint/`、`tools/coverage/`、`tools/e2e/` | 独立锁定依赖的 Lint、覆盖率与浏览器测试工具 |

服务器签名包由 `scripts/release/create-update-package.mjs` 生成候选、`sign-update-package.mjs` 在受保护 Actions 作业签名；生产自更新部署与验收见 `docs/deployment/production-self-update.md`。新增脚本必须放入对应职责目录，并同步更新 npm 入口、自动化测试和文档调用点。
