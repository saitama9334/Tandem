import { defineConfig } from 'vitest/config';
import { fileURLToPath, URL } from 'node:url';

/**
 * Root app tests. The collaboration server is a separate package with its own
 * configuration and test runner (run `npm test` inside `collaboration-server/`).
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'supabase/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**', 'collaboration-server/**'],
  },
});
