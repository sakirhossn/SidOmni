import { createBaseEslintConfig } from '@sidomni/config/eslint/base.mjs';

export default [
  ...createBaseEslintConfig(),
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
