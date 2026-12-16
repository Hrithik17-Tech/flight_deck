/// <reference types="vitest" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { openWebUIRelay, type OpenWebUIEnv, type ProjectMemoryEnv } from './openwebui-relay';

/** Open WebUI settings from .env, read on the server only (no VITE_ prefix, so never sent to the page). */
function openWebUIEnv(mode: string): OpenWebUIEnv | undefined {
  const env = loadEnv(mode, '.', 'OPENWEBUI_');
  const base = (env.OPENWEBUI_BASE_URL ?? '').replace(/\/+$/, '');
  const key = env.OPENWEBUI_API_KEY ?? '';
  return /^https:\/\//.test(base) && key ? { base, key } : undefined;
}

/** The team's project memory from .env, server only like the Open WebUI key. */
function projectMemoryEnv(mode: string): ProjectMemoryEnv | undefined {
  const env = loadEnv(mode, '.', 'PROJECT_MEMORY_');
  const url = (env.PROJECT_MEMORY_URL ?? '').trim();
  const key = (env.PROJECT_MEMORY_KEY ?? '').trim();
  return /^https:\/\//.test(url) && key ? { url, key } : undefined;
}

// `npm run build` makes ONE self-contained dist/index.html (fonts, code and styles inlined),
// so the demo opens by double-click, works offline and can be copied to any laptop.
export default defineConfig(({ mode }) => {
  return {
    base: './',
    plugins: [react(), tailwindcss(), viteSingleFile(), openWebUIRelay(openWebUIEnv(mode), projectMemoryEnv(mode))],
    build: {
      target: 'es2020',
      chunkSizeWarningLimit: 4000,
    },
    server: { port: 5180 },
    preview: { port: 5181 },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      coverage: {
        provider: 'v8',
        include: ['src/domain/**/*.ts', 'src/store/**/*.ts', 'src/integrations/**/*.ts'],
        exclude: ['src/**/*.test.ts', 'src/domain/**/index.ts'],
        reporter: ['text-summary', 'text'],
      },
    },
  };
});
