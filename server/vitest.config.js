import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 15000,
    hookTimeout: 20000,
    env: { NODE_ENV: 'test' },
    fileParallelism: false,
  },
});
