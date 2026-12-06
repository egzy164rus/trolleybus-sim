import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/**', 'node_modules/**', 'scripts/**', '.cache/**']
  },
  {
    // Service Worker и статика public/: глобалы SW-контекста браузера.
    files: ['public/**/*.js'],
    languageOptions: {
      globals: {
        self: 'readonly',
        caches: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        Response: 'readonly',
        Request: 'readonly',
        Headers: 'readonly',
        console: 'readonly',
        Promise: 'readonly'
      }
    }
  },
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@config/*',
            '@core/*',
            '@input/*',
            '@render/*',
            '@app/*',
            'three',
            'three/*',
            '@dimforge/*',
            '@capacitor/*'
          ]
        }
      ]
    }
  },
  {
    files: ['src/config/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@core/*',
            '@input/*',
            '@render/*',
            '@app/*',
            'three',
            'three/*',
            '@dimforge/*',
            '@capacitor/*'
          ]
        }
      ]
    }
  },
  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@input/*',
            '@render/*',
            '@app/*',
            'three',
            'three/*',
            '@capacitor/*'
          ]
        }
      ]
    }
  },
  {
    files: ['src/input/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@config/*',
            '@core/*',
            '@render/*',
            '@app/*',
            'three',
            'three/*',
            '@dimforge/*'
          ]
        }
      ]
    }
  },
  {
    files: ['src/render/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MethodDefinition[key.name='update'] NewExpression",
          message: 'Аллокации (new ...) запрещены внутри render update() — используйте преаллоцированные буферы.'
        }
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            '@core/*',
            '@input/*',
            '@app/*',
            '@dimforge/*',
            '@capacitor/*'
          ]
        }
      ]
    }
  }
);
