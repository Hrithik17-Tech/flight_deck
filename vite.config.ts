/// <reference types="vitest" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * Where `npm run dev` and `npm run preview` send /api: FlightDeck's API (flight_deck_backend) on this
 * laptop unless API_PROXY_TARGET says otherwise. A deployed build calls VITE_API_BASE_URL instead.
 */
function apiProxy(mode: string): Record<string, { target: string; changeOrigin: boolean }> {
  const target = (loadEnv(mode, '.', 'API_PROXY_').API_PROXY_TARGET ?? '').trim() || 'http://localhost:8080';
  return { '/api': { target, changeOrigin: true } };
}

// `npm run build` makes ONE self-contained dist/index.html (fonts, code and styles inlined), which any
// static host serves as is (Render static site). Hash routing keeps every screen on that one file.
export default defineConfig(({ mode }) => {
  return {
    base: './',
    plugins: [react(), tailwindcss(), viteSingleFile()],
    build: {
      target: 'es2020',
      chunkSizeWarningLimit: 4000,
    },
    server: { port: 5180, proxy: apiProxy(mode) },
    preview: { port: 5181, proxy: apiProxy(mode) },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      coverage: {
        provider: 'v8',
        include: ['src/domain/**/*.ts', 'src/store/**/*.ts', 'src/integrations/**/*.ts', 'src/auth/**/*.ts'],
        exclude: ['src/**/*.test.ts', 'src/domain/**/index.ts'],
        reporter: ['text-summary', 'text'],
      },
    },
  };
});
