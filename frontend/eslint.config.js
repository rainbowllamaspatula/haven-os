import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
  },
  {
    // Writes are POST. The Worker only allows GET and POST from another
    // origin, so any other verb works in production and dies quietly in the
    // local sandbox. A write is a POST with a sub-path (/item/{id}/delete).
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^(PUT|PATCH|DELETE)$/]',
          message:
            'Writes are POST: give the route a sub-path, like /item/{id}/delete.',
        },
      ],
    },
  },
])
