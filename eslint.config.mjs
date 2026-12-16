import next from '@next/eslint-plugin-next';
import parser from '@typescript-eslint/parser';
export default [
  {
    files: [
      'eslint.config.mjs',
      'next.config.mjs',
      'app/**/*.{ts,tsx}',
      'lib/**/*.{ts,mjs}',
      'components/**/*.tsx',
      'scripts/**/*.mjs',
      'tests/**/*.{mjs,cjs}',
    ],
    languageOptions: { parser },
    plugins: { '@next/next': next },
    rules: {
      ...next.configs.recommended.rules,
      ...next.configs['core-web-vitals'].rules,
      '@next/next/no-img-element': 'off',
      '@next/next/no-html-link-for-pages': 'off',
      '@next/next/no-css-tags': 'off',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-constant-binary-expression': 'error',
      'no-unsafe-finally': 'error',
      'no-debugger': 'error',
      'no-self-assign': 'error',
      'no-duplicate-imports': 'error',
      'no-fallthrough': 'error',
    },
  },
];
