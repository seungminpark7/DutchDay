import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/** 정산 엔진은 순수 함수여야 한다: 외부 모듈·브라우저·네트워크·시간·난수 금지 (AGENTS.md §2). */
const IMPURE_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'crypto',
  'fetch',
  'process',
  'globalThis',
  'self',
  'Date',
].map((name) => ({ name, message: '정산 엔진(src/core/calc)에서는 사용할 수 없습니다.' }));

export default tseslint.config(
  { ignores: ['dist', 'node_modules', '**/.wrangler', 'public'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // fast-check 5 의 assert 는 비동기다. await 를 빠뜨리면 실패해도 테스트가 통과하므로 린트로 막는다.
    files: ['src/core/**/*.ts', 'src/worker/**/*.ts', 'admin/src/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: ['src/app/**/*.{ts,tsx}', 'src/lib/**/*.ts'],
    languageOptions: { parserOptions: { project: './tsconfig.app.json' } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: ['e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: { parserOptions: { project: './tsconfig.e2e.json' } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: ['src/app/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    // 확인은 앱 안의 ConfirmButton·ConfirmPanel 로 받는다. 인앱 브라우저는 window.confirm 을 막기도 한다.
    rules: { ...reactHooks.configs.recommended.rules, 'no-alert': 'error' },
  },
  {
    files: ['src/core/calc/**/*.ts'],
    ignores: ['src/core/calc/__tests__/**'],
    rules: {
      'no-restricted-globals': ['error', ...IMPURE_GLOBALS],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: '정산 엔진에서 난수 금지.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^(?!\\./)', message: '정산 엔진은 같은 폴더의 모듈만 import 합니다.' },
          ],
        },
      ],
    },
  },
  prettier,
);
