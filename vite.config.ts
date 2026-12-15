import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: { target: 'es2020' },
  server: { proxy: { '/api/server': { target: 'ws://localhost:8787', ws: true } } },
  test: { globals: true, include: ['tests/**/*.test.ts'], testTimeout: 60_000 },
});
