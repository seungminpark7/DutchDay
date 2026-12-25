import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { 'virtual:pwa-register/react': '/src/app/__tests__/pwa-register-stub.ts' },
  },
  test: {
    environment: 'node',
    setupFiles: ['src/app/__tests__/setup.ts'],
    include: ['src/**/__tests__/**/*.test.{ts,tsx}', 'admin/src/**/__tests__/**/*.test.ts'],
  },
});
