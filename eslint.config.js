// ESLint flat config (ESLint 10): recommended rules, always semicolons,
// plus a few correctness rules that recommended leaves out.
import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/', 'chrome-profile/', 'logs/', 'work/', 'debug/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
  },
  {
    // gphotos.js runs callbacks inside the page via Playwright's page.evaluate()
    files: ['gphotos.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    plugins: {
      '@stylistic': stylistic,
    },
    rules: {
      '@stylistic/semi': ['error', 'always'],
      '@stylistic/no-extra-semi': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }], // keep the x == null idiom (null or undefined)
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
];
