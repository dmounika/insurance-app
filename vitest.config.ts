import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const mockReactWindow = fileURLToPath(new URL('./src/test/mocks/react-window.tsx', import.meta.url));

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      globals: true,
      coverage: {
        provider: 'v8',
        include: ['src/components/documents/DocumentEditor.tsx'],
        thresholds: {
          lines: 100,
          functions: 100,
          statements: 100,
          branches: 100,
        },
      },
    },
    resolve: {
      alias: {
        'react-window': path.normalize(mockReactWindow),
      },
    },
  }),
);
