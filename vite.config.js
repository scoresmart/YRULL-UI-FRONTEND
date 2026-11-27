import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
// Vite only exposes env vars prefixed with VITE_ to the client by default.
// Many hosts (e.g. Vercel) use SUPABASE_URL / SUPABASE_ANON_KEY without the prefix.
// We map those at build time so auth works when names match Supabase docs.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  const supabaseUrl = (
    env.VITE_SUPABASE_URL ||
    env.SUPABASE_URL ||
    env.NEXT_PUBLIC_SUPABASE_URL ||
    ''
  ).trim();

  const supabaseAnon = (
    env.VITE_SUPABASE_ANON_KEY ||
    env.SUPABASE_ANON_KEY ||
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  const useMockRaw = env.VITE_USE_MOCK ?? env.USE_MOCK ?? 'false';
  const useMock = String(useMockRaw).toLowerCase() === 'true' ? 'true' : 'false';

  const apiBaseUrl = (
    env.VITE_API_BASE_URL ||
    env.API_BASE_URL ||
    ''
  ).trim();

  return {
    plugins: [react()],
    server: {
      // Free Assessment talks to the PrepSmart backend through the same path the
      // Vercel rewrite uses in production (vercel.json), so the browser never makes
      // a cross-origin call.
      proxy: {
        '/prepsmart-api': {
          target: 'https://backend.prepsmart.au',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/prepsmart-api/, '/api/v1'),
        },
      },
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/tests/setup.js',
      css: false,
      // jsdom page tests take 3-6 s when all 18 files run in parallel; the
      // default 5 s made the slowest ones fail at random.
      testTimeout: 15000,
    },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(supabaseUrl),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(supabaseAnon),
      'import.meta.env.VITE_USE_MOCK': JSON.stringify(useMock),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiBaseUrl),
    },
  };
});
