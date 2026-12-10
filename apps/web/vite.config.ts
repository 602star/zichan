import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { offlineBuild } from './offline-build.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const ortWasmModule = join(dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm')), 'ort.wasm.min.mjs');
const opencvCspModule = fileURLToPath(new URL('./.generated/ocr/opencv.cjs', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const target = new URL(env.ZICHAN_DEV_API_TARGET || `http://127.0.0.1:${env.PORT || '8787'}${env.BASE_PATH || '/'}`);
  const basePath = target.pathname.replace(/\/+$/, '');
  const appVersion = (JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')) as { version?: string }).version ?? 'dev';
  return {
    base: './',
    // CPU-only runtime with external, self-hosted WASM; do not bundle an unused second binary.
    resolve: { alias: [{ find: /^onnxruntime-web$/, replacement: ortWasmModule }, { find: /^@techstark\/opencv-js$/, replacement: opencvCspModule }] },
    // Reported to the sync server in a header, so an operator can tell an old build apart
    // from a broken one. `dev` outside a release build is deliberate: a dev server is not
    // a released build, and claiming a version would make the diagnostics wrong.
    define: { __ZICHAN_APP_VERSION__: JSON.stringify(appVersion) },
    plugins: [react(), offlineBuild()],
    // sql.js is CJS: let Vite pre-bundle it (CJS→ESM). The .wasm is handled
    // separately via `?url` in sqljs-driver.ts and copied to the build output.
    optimizeDeps: { include: ['sql.js', '@paddleocr/paddleocr-js', '@techstark/opencv-js', 'onnxruntime-web', 'zxing-wasm/reader'] },
    worker: { format: 'es' },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'react', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/, priority: 30 },
              { name: 'sql', test: /[\\/]node_modules[\\/]sql\.js[\\/]/, priority: 30 },
              { name: 'opaque', test: /[\\/]node_modules[\\/]@serenity-kit[\\/]opaque[\\/]/, priority: 28 },
              { name: 'lunar', test: /[\\/]node_modules[\\/]lunar-typescript[\\/]/, priority: 28 },
              { name: 'icons', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 26 },
              { name: 'crypto', test: /[\\/]node_modules[\\/](?:@noble|hash-wasm)[\\/]/, priority: 26 },
              { name: 'ledger-core', test: /(?:[\\/]packages[\\/]core[\\/]|[\\/]node_modules[\\/]decimal\.js[\\/])/, priority: 25 },
              { name: 'ledger-sync', test: /[\\/]packages[\\/]db[\\/]src[\\/](?:sync|http-transport|http-request|event-sync|sync-types)\.ts$/, priority: 24 },
              { name: 'ledger-db', test: /[\\/]packages[\\/]db[\\/]/, priority: 20 },
            ],
          },
        },
      },
    },
    server: {
      host: '0.0.0.0', port: 5173, strictPort: true,
      // Vite rejects any Host that is not localhost, an IP literal, or listed
      // here. A tunnel or reverse proxy presents its public hostname, so a
      // deployment reached that way has to declare it (comma-separated, e.g.
      // "ledger.example.com").
      //
      // Opt-in through the environment on purpose. Allowing a host re-opens the
      // dev server to the DNS-rebinding requests Vite's default check blocks, and
      // this server has no authentication of its own - it serves the whole source
      // tree. Never set this on an untrusted network.
      allowedHosts: (env.ZICHAN_DEV_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean),
      proxy: {
        '^/api(?:/|$)': {
          target: target.origin,
          // Preserve Host and Origin together: the backend still enforces same-origin cookies.
          changeOrigin: false,
          rewrite: (path) => `${basePath}${path}`,
          cookiePathRewrite: { [`${encodeURI(basePath)}/api/auth`]: '/api/auth' },
        },
      },
    },
  };
});
