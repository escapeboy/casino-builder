import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

const NODE_GLOBALS = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  URL: 'readonly',
  fetch: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  performance: 'readonly',
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      // The shell's vite build emits here, not to dist/, so `pnpm build`
      // followed by `pnpm lint` used to fail on bundled vendor output.
      '**/dist-shell/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/.vite/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'games/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: NODE_GLOBALS,
    },
  },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Constitution #8: no `any` in package code.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    // Constitution #2: engine-core is headless and platform-free.
    files: ['packages/engine-core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['pixi.js', 'pixi.js/*'], message: 'engine-core must never import PixiJS.' },
            { group: ['node:*'], message: 'engine-core must never import Node built-ins.' },
            {
              group: ['@slotforge/presentation', '@slotforge/math', '@slotforge/orchestrator'],
              message: 'engine-core sits below every other package; no upward imports.',
            },
          ],
          paths: [
            { name: 'fs', message: 'engine-core must never touch the filesystem.' },
            { name: 'crypto', message: 'engine-core must stay platform-free.' },
            { name: 'path', message: 'engine-core must stay platform-free.' },
            { name: 'worker_threads', message: 'engine-core must stay platform-free.' },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'engine-core must never touch the DOM.' },
        { name: 'document', message: 'engine-core must never touch the DOM.' },
        { name: 'navigator', message: 'engine-core must never touch the DOM.' },
        { name: 'localStorage', message: 'engine-core must never touch the DOM.' },
        { name: 'process', message: 'engine-core must stay platform-free.' },
        { name: 'Buffer', message: 'engine-core must stay platform-free.' },
        { name: '__dirname', message: 'engine-core must stay platform-free.' },
      ],
    },
  },
  prettier,
);
