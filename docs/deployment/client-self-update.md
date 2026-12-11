# 客户端签名更新与 Android 发布

客户端自 0.3.3 起增加“设置 → 应用版本更新”。打开设置时自动检查，也可手动检查，显示下载进度与本机最近 20 次更新尝试；应用重开后根据实际运行版本确认安装成功。记录保存在当前设备的 WebView 存储中，清除应用网站数据会清除记录。客户端与服务端／Docker 使用各自的更新源。

包含本次修复的桌面客户端按完整语义化版本比较，只提供高于当前版本的稳定版本，支持 `1.0.4 → 1.0.5`、`1.0.x → 1.1.0` 和跨主版本升级；不再固定目标为 `0.3.x`。相同版本、降级、预发布版和带构建元数据的目标不会进入可安装状态，安装前再次核对版本。无效版本号由解析拒绝。Android 继续按完整稳定版本号比较。

修复仅作用于重新构建并安装了本次代码的客户端。已安装的旧客户端仍会执行其内置的 `0.3.x` 限制，不能仅靠更新远程清单解除；先按[同通道安装器](windows-installer.md)、[便携版](desktop-release.md)或[Linux 发行版](linux-desktop-release.md)手动升级一次，再使用签名在线更新。仍需配置 HTTPS 更新源、匹配公钥和正确平台资产；版本比较通过不代表任意跨 schema 数据都可回退，兼容边界见[数据库](../db.md#10-迁移兼容边界)。

## 更新方式

| 平台 | 包 | 安装动作 | 数据位置 |
| --- | --- | --- | --- |
| Windows MSI / NSIS | Tauri 签名的同通道安装器 | 下载、验签、运行安装器并重启 | 用户应用数据目录 |
| Windows 便携 | Tauri 签名的完整 ZIP | 解压到同级暂存目录，退出旧程序，替换程序目录；启动失败时恢复旧目录 | 原目录的 `data/` 搬回新目录 |
| Linux AppImage | Tauri 签名的 AppImage | 下载、验签、替换并重启 | XDG 应用数据目录 |
| Linux `.deb` | Tauri 签名的 `.deb` | 下载验签后交给系统安装器；由用户确认 | XDG 应用数据目录 |
| Android | Ed25519 清单 + SHA256 的 APK | 下载验证后打开系统安装界面；由用户确认 | Android 应用私有数据目录 |

Windows 安装版依靠包内 `installer-channel.txt` 选择 MSI 或 NSIS，不跨安装器通道覆盖。便携 ZIP 的顶层目录与必需文件会再次校验，更新包不得包含 `data/`。Android APK 还必须使用与已安装版相同的稳定 Android 包签名密钥，并有更高的 versionCode；更新清单的 Ed25519 密钥不能替代 APK 包签名。Linux `.deb` 不绕过系统包管理器或提权安装。

## 更新源与密钥

- 桌面版在构建时设置 `ZICHAN_CLIENT_UPDATE_URL=https://…/latest.json`；本机测试可在启动前设置同名环境变量。这个 URL 是 Tauri 静态清单，`platforms` 按 `windows-msi-x86_64`、`windows-nsis-x86_64`、`windows-portable-x86_64`、`linux-appimage-x86_64`、`linux-deb-x86_64` 分流，资产 URL 为 HTTPS。Tauri updater 验证下载包的签名。
- Android 在构建时设置 `ZICHAN_ANDROID_UPDATE_URL=https://…/android-latest.json`；清单签名、版本、APK 文件名及 SHA256 由原生层校验。只接受同目录的 HTTPS APK，不跟随重定向。
- 桌面测试公钥在 `apps/desktop/src-tauri/installer/update-test.pub`；新版 Android 发布公钥在 `android-update.pub`。Android 的生产 APK 签名 keystore 和清单 Ed25519 私钥保存在 `production-release` Environment 的 Secret 中，本机原件在被忽略的 `.runtime/release-keys/android/`，需要另作受控备份。更换任何一把密钥时必须先考虑已安装客户端的升级连续性；私钥、keystore、Token 和更新包不提交。
- 新测试机若没有对应私钥，应先生成自己的 Tauri updater 密钥（`npx tauri signer generate --ci -p '' -w <忽略目录>/tauri.key`）及 Android 清单 Ed25519 密钥，并把新公钥写入上述文件后重新构建隔离测试用的基线和目标客户端。不同公钥签的下一版本不能更新已有客户端。
- 私有 GitHub Releases 可供 Linux/Docker 服务端用只读 Token 获取，见[生产自更新手册](production-self-update.md)及[隔离测试手册](self-update-linux.md)。客户端不内置 GitHub Token；其签名清单与包须由部署方放在客户端可访问的 HTTPS 目录。原始仓库保持私有也可以使用单独的更新文件服务。

## 制作本地测试包

先运行 `npm ci`、`npm run release:check`、`npm run test:release`、`npm run typecheck`、`npm test`。Windows 测试构建通过 `TAURI_SIGNING_PRIVATE_KEY` 传入私钥路径或内容；Linux 脚本使用 `TAURI_SIGNING_PRIVATE_KEY_PATH` 指向私钥文件，并传给 Tauri 构建器。有口令时再设置 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。将 `ZICHAN_CLIENT_UPDATE_URL` 设置为准备服务清单的 HTTPS 地址后构建客户端，使地址进入安装包。Tauri updater 需要 Rust 1.90 或更高版本。

Rust `tauri` 与 Web 的 `@tauri-apps/api` 必须使用相同主／次版本；当前锁定为 Rust 2.11.5、JS API 2.11.1。`release:check` 会提前拒绝锁文件中的 SDK 版本错配，避免到打包阶段才失败。升级 SDK 时同步维护两个锁文件；CLI 自身的版本不要求与 SDK 补丁号相同。

- Windows 安装包：`powershell -NoProfile -File scripts/windows/build-installer.ps1 -UpdateTest`。构建器在原安装包配置后叠加 `tauri.update-test.conf.json`，输出 MSI、NSIS 及 updater 签名。
- Windows 便携 ZIP：先按[便携版手册](desktop-release.md)构建，再以 `npx tauri signer sign -f <测试私钥> -p '' <便携 ZIP>` 生成同名 `.sig`；若密钥有口令，改用实际口令或环境变量。
- Linux：在 Linux x86_64 将 `ZICHAN_UPDATE_TEST=1` 后运行 `npm run build:desktop:linux`；脚本在 AppImage 最终封装后重新生成签名，`.deb` 另以 `npx tauri signer sign -f <测试私钥> -p '' <deb 文件>` 签名。
- 用 `node scripts/release/create-client-update-feed.mjs https://updates.example/client/ <输出目录> windows-msi-x86_64=<MSI> windows-nsis-x86_64=<NSIS> windows-portable-x86_64=<ZIP> linux-appimage-x86_64=<AppImage> linux-deb-x86_64=<deb>` 汇总已签名资产；可只包含本次实际测试的平台。脚本输出 `latest.json` 和对应包。
- Android 发布子工作流 `.github/workflows/android-release.yml` 使用生产 keystore 签名 ARM64 APK，经 `apksigner verify` 后制作并验证 `android-latest.json`。统一发布工作流将两者加入 GitHub Release；缺少签名 Secret 时发布失败，不会把未签名 APK 当成正式包。仓库变量 `ZICHAN_ANDROID_UPDATE_URL` 尚需指向可直接提供清单和 APK 的同目录 HTTPS 静态服务；GitHub Release 下载重定向不能直接用作 Android 应用内更新源。未配置前，APK 可从 Release 手动下载安装。

更新清单版本必须对应实际构建、签名的目标包，不能改写版本字符串冒充新版。正式渠道应单独管理签名密钥、Windows 代码签名证书与 Android keystore，先在隔离测试目录完成跨版本验收。

## 版本回归与真实安装验收

自动化回归：`cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml client_updates::tests` 覆盖真实静态清单的版本解析、0.3.x 到 1.x、1.x 补丁／次版本及跨主版本、两位数次版本比较、同版与降级拒绝、预发布／构建元数据／非法目标拒绝，以及当前版本带元数据或预发布标记的边界。`node --test tools/release/tests/update-feeds.test.mjs` 覆盖 Windows MSI、NSIS、便携 ZIP 与 Linux AppImage、deb 的当前版本清单、平台映射、签名字段及版本名不一致拒绝。

真实安装按下列矩阵在隔离环境执行；自动化版本回归不等于各格式都完成安装器或替换重启验收：

- 补丁版：包含本次修复的 `1.0.4` 测试基线升级到实际构建的 `1.0.5` 测试包。
- 次版本与主版本：分别构建 `1.1.0` 和 `2.0.0` 测试目标，核对发现、签名、下载及安装后版本。
- 旧客户端引导：旧 `0.3.x` 客户端直接读取 1.x 清单仍受旧代码限制；手动安装含修复的新客户端后，再验证下一次在线升级。

在各平台先安装含修复的测试基线，录入测试账本、附件和设置，再构建实际更高版本包并更新 HTTPS 清单。打开设置确认自动发现，检查下载进度，执行安装后重开应用，核对 `版本`、账本、附件和本地数据目录。分别测试签名错误、包摘要错误、断网及旧版本清单：错误包必须拒绝，已安装程序和数据仍能使用。Windows 便携版另检查同级旧版本目录、异常退出后恢复目录和 `data/` 原样保留；Linux `.deb` 与 Android 需在系统界面确认安装，不能把“已打开安装器”记作升级成功。

### 1.x 安装证据（2026-12-11）

已在指定 Linux 测试机完成 AppImage `1.0.4 → 1.0.5 → 1.1.0` 应用内签名升级，并验证错误签名拒绝、原密码解锁、旧账本逐条一致、PNG/PDF 附件内容与预览、记账及设备外观设置、新增记账与冷启动。旧数据由已发布的 `1.0.2` 创建，先手动安装一次含修复的 `1.0.4`。三版 AppImage 与 deb 均已构建、校验和签名；本轮实装范围是 AppImage，测试环境需要关闭 WebKit JIT。构件哈希、失败尝试、环境限制和未覆盖项见[完整验收记录](../acceptance/desktop-online-update-2026-12-11.md)。

### 历史安装证据（2026-11-02）

2026-11-02 已在隔离 Linux 测试机上完成 0.3.3 → 0.3.4 AppImage 实际升级：两版 `.deb` 与 AppImage 均在 Linux 构建并校验，0.3.4 AppImage 以测试密钥签名、通过独立 HTTPS 源提供；应用内发现版本、触发下载验签、替换 AppImage 并重启，目标文件 SHA256 与发布包一致，原账本重新解锁后可用，界面显示 0.3.4 和“已安装”记录。Linux 虚拟显示器的 WebKit 画面有刷新异常，点击与页面状态使用应用进程的 WebKit 远程检查器完成；真实桌面视觉体验仍需复核。`.deb` 仅完成构建和签名校验，未实测系统安装器确认；Windows 和 Android 仍需对应环境验收。所有步骤只生成本地候选物，不需要 GitHub 推送或远程 Release。
