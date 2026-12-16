import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export function createBaseEslintConfig() {
  return tseslint.config(
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    {
      rules: {
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
        ],
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
        ],
        'no-console': ['warn', { allow: ['warn', 'error'] }],
      },
    },
    {
      ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', '**/coverage/**'],
    },
  );
}
