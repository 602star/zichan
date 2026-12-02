import { cpSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const gradlePath = resolve(here, '../src-tauri/gen/android/app/build.gradle.kts');
const activityPath = resolve(here, '../src-tauri/gen/android/app/src/main/java/com/zichan/ledger/MainActivity.kt');
const activityTemplatePath = resolve(here, '../android/MainActivity.kt');
const androidIconsDir = resolve(here, '../src-tauri/icons/android');
const androidResDir = resolve(here, '../src-tauri/gen/android/app/src/main/res');

if (!existsSync(gradlePath)) {
  throw new Error('Android 工程尚未生成，请先运行 npm run android:init -w @zichan/desktop');
}
if (!existsSync(activityPath)) {
  throw new Error(`无法定位 Android Activity，请检查 ${activityPath}`);
}

const source = readFileSync(gradlePath, 'utf8');
const enabled = 'manifestPlaceholders["usesCleartextTraffic"] = "true"';
const releaseHeader = 'getByName("release") {';
const newline = source.includes('\r\n') ? '\r\n' : '\n';
const releaseSetting = `${releaseHeader}${newline}            ${enabled}`;

if (source.includes(releaseSetting)) {
  console.log('Android 局域网 HTTP 已启用。');
} else if (source.includes(releaseHeader)) {
  writeFileSync(gradlePath, source.replace(releaseHeader, releaseSetting));
  console.log('已允许 Android 发布包访问局域网 HTTP 同步服务器；公网服务器仍应使用 HTTPS。');
} else {
  throw new Error(`无法定位 Android release 配置，请检查 ${gradlePath}`);
}

const activityTemplate = readFileSync(activityTemplatePath, 'utf8');
if (readFileSync(activityPath, 'utf8') !== activityTemplate) {
  writeFileSync(activityPath, activityTemplate);
  console.log('已为 Android WebView 配置系统栏与刘海屏安全区域。');
}

if (existsSync(androidIconsDir) && existsSync(androidResDir)) {
  cpSync(androidIconsDir, androidResDir, { recursive: true, force: true });
  for (const stale of ['drawable-v24/ic_launcher_foreground.xml', 'drawable/ic_launcher_foreground.xml']) {
    const stalePath = resolve(androidResDir, stale);
    if (existsSync(stalePath)) rmSync(stalePath, { force: true });
  }
  console.log('已将新 Android 启动图标同步到生成工程资源目录。');
}
