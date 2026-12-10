import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/target/**',
      '**/coverage/**',
      '**/gen/**',
      '**/resources/**',
      'apps/web/.generated/ocr/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
    },
    rules: {
      'no-debugger': 'error',
      'no-constant-binary-expression': 'error',
      'no-duplicate-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
      }],
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-debugger': 'error',
      'no-constant-binary-expression': 'error',
      'no-duplicate-imports': 'error',
    },
  },
  {
    files: ['packages/core/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          { group: ['@zichan/db', '@zichan/db/*', 'node:*'], message: '@zichan/core must remain platform- and storage-agnostic.' },
        ],
      }],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: [
      'apps/web/src/order-capture/ocr-worker.ts',
      'apps/web/src/ui/PdfAttachment.tsx',
    ],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['@paddleocr/paddleocr-js', '@techstark/opencv-js', 'onnxruntime-web', 'zxing-wasm', 'zxing-wasm/*', 'pdfjs-dist', 'pdfjs-dist/*'],
            message: 'Keep heavy OCR/WASM/PDF dependencies isolated behind lazy worker/component boundaries.',
          },
        ],
      }],
    },
  },
  {
    files: ['apps/web/src/screens/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          {
            group: ['**/db/platform-driver*', '**/db/shared-browser-driver*'],
            message: 'Screens must not import low-level SQLite drivers directly; use StoreCtx and @zichan/db services.',
          },
        ],
      }],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/sync-server/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          {
            name: '@zichan/db',
            importNames: [
              'requestJson', 'HttpRequestError', 'httpCommitTransport', 'assertSecureSyncUrl',
              'isLocalNetworkSyncUrl', 'registerAccount', 'loginAccount', 'completeMfaLogin',
              'MfaRequiredError', 'refreshAccountSession', 'fetchAuthMe', 'fetchLedgerKeyEnvelope',
              'putLedgerKeyEnvelope', 'applyPendingCommits', 'retryInvalidCommits', 'connectReplica',
              'pullReplica', 'pushReplica', 'syncReplica', 'syncReplicas', 'resolveConflictGroup',
              'memoryCommitTransport', 'replicaKey', 'aggregateKey',
            ],
            message: 'Import sync transport and protocol helpers from @zichan/db/sync instead of @zichan/db.',
          },
        ],
      }],
    },
  },
];
