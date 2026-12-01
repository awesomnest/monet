import { fileURLToPath } from 'node:url'
import { mergeConfig, defineConfig, configDefaults } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      pool: 'vmThreads',
      setupFiles: ['./src/test/setup.ts'],
      exclude: [...configDefaults.exclude, 'e2e/**'],
      root: fileURLToPath(new URL('./', import.meta.url)),
      coverage: {
        provider: 'v8',
        reporter: ['text', 'lcov'],
        include: ['src/utils/**/*.ts', 'src/stores/**/*.ts', 'src/router/**/*.ts', 'src/api/client.ts'],
        exclude: ['**/__tests__/**', '**/*.spec.ts', 'src/utils/photoQr.ts', 'src/utils/*.worker.ts'],
        thresholds: {
          statements: 65,
          branches: 70,
          functions: 58,
          lines: 65,
        },
      },
    },
  }),
)
