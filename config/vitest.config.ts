import {resolve} from 'node:path';
import {defineConfig} from 'vitest/config';

// The tests import workspace sources, not dist/, so `pnpm test` needs no build first.
const source = (path: string) => resolve(__dirname, '..', path);

export default defineConfig({
  root: resolve(__dirname, '..'),
  esbuild: {jsx: 'automatic'},
  resolve: {
    // Subpaths come before their package root, so the root alias does not swallow them.
    alias: {
      '@amphionlive/core/cloud-notices': source('harness/core/src/cloud-notices.ts'),
      '@amphionlive/core/user-input': source('harness/core/src/user-input.ts'),
      '@amphionlive/core/host-support': source('harness/core/src/host-support.ts'),
      '@amphionlive/core/voice-delegation': source('harness/core/src/voice-delegation.ts'),
      '@amphionlive/core/task-reporter': source('harness/core/src/task-reporter.ts'),
      '@amphionlive/core/codex-auth': source('harness/core/src/codex-auth.ts'),
      '@amphionlive/core/locale': source('harness/core/src/locale.ts'),
      '@amphionlive/core/local-config': source('harness/core/src/local-config.mjs'),
      '@amphionlive/core': source('harness/core/src/index.ts'),
      '@amphionlive/controller': source('harness/controller/src/index.ts'),
      '@amphionlive/audio-io': source('harness/audio-io/src/index.ts'),
      '@amphionlive/recording/voice-log': source('harness/recording/src/voice-log.ts'),
      '@amphionlive/recording/export-format': source('harness/recording/src/export-format.ts'),
      '@amphionlive/recording/live-recording': source('harness/recording/src/live-recording.ts'),
      '@amphionlive/recording/delegation-tracker': source(
        'harness/recording/src/delegation-tracker.ts'
      ),
      '@amphionlive/recording': source('harness/recording/src/index.ts'),
      '@amphionlive/provider-realtime/config': source('harness/provider/realtime/src/config.ts'),
      '@amphionlive/provider-realtime': source('harness/provider/realtime/src/index.ts'),
      '@amphionlive/provider-codex': source('harness/provider/codex/src/index.ts'),
      '@amphionlive/provider-amphionlive1/contract': source(
        'harness/provider/amphionlive1/src/flexislm-contract.ts'
      ),
      '@amphionlive/provider-amphionlive1': source('harness/provider/amphionlive1/src/index.ts'),
      '@amphionlive/host-pi': source('harness/hosts/pi/src/index.ts'),
      '@amphionlive/host-claude-code': source('harness/hosts/claude-code/src/index.ts'),
      '@amphionlive/host-dsh': source('harness/hosts/dsh/src/index.ts'),
      '@amphionlive/host-codex-cli': source('harness/hosts/codex-cli/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx,mjs}'],
    testTimeout: 10_000,
  },
});
