import { defineConfig } from 'vitest/config';

/**
 * The Vitest projects (spec 12.2). Later sub-plans add projects after these four and
 * never rename them: 1c adds engine-workerd and engine-webkit, 1d moves `worker` into
 * workerd with cloudflareTest(), 1e adds app-browser.
 */
export default defineConfig({
  test: {
    allowOnly: false,
    projects: [
      {
        extends: true,
        test: { name: 'scripts', include: ['scripts/test/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: {
          name: 'engine-node',
          include: ['packages/engine/test/**/*.test.ts', 'packages/testkit/test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: { name: 'worker', include: ['apps/worker/test/**/*.test.ts'], environment: 'node' },
      },
      {
        extends: true,
        test: {
          name: 'app-node',
          include: ['apps/web/test/node/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
