import {resolve} from 'node:path';
import {defineConfig} from 'vitest/config';

// The tests import workspace sources, not dist/, so `pnpm test` needs no build first.
const source = (path: string) => resolve(__dirname, '..', path);

export default defineConfig({
  root: resolve(__dirname, '..'),
  resolve: {
    alias: {
      '@amphionlive/core/host-support': source('harness/core/src/host-support.ts'),
      '@amphionlive/core/task-reporter': source('harness/core/src/task-reporter.ts'),
      '@amphionlive/core/codex-auth': source('harness/core/src/codex-auth.ts'),
      '@amphionlive/core/user-input': source('harness/core/src/user-input.ts'),
      '@amphionlive/core': source('harness/core/src/index.ts'),
      '@amphionlive/provider-realtime': source('harness/provider/realtime/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 10_000,
  },
});
