import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const FRONTEND_ROOT = import.meta.dirname;
const WORKSPACE_ROOT = path.resolve(FRONTEND_ROOT, '..');
const RESOLVED_ENV_DIR = existsSync(path.join(FRONTEND_ROOT, '.env'))
  ? FRONTEND_ROOT
  : WORKSPACE_ROOT;

function createVersionManifestPlugin(buildId: string, builtAt: string): Plugin {
  return {
    name: 'barely-junk-version-manifest',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId, builtAt }, null, 2),
      });
    },
  };
}

export default defineConfig(() => {
  const builtAt = new Date().toISOString();
  const buildId = `${builtAt.replace(/[^0-9]/g, '').slice(0, 14)}-${crypto.randomBytes(4).toString('hex')}`;

  return {
    root: FRONTEND_ROOT,
    envDir: RESOLVED_ENV_DIR,
    publicDir: path.join(FRONTEND_ROOT, 'public'),
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [
      react(),
      tailwindcss(),
      createVersionManifestPlugin(buildId, builtAt),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.ico',
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'offline.html',
        ],
        manifest: {
          id: '/',
          name: 'Barely Junk — Clean Snacks',
          short_name: 'Barely Junk',
          description:
            'Roasted makhana chips, wholesome namkeen mixes, and clean-ingredient Indian snacks with zero maida and zero palm oil.',
          theme_color: '#1D3F1E',
          background_color: '#FBF9F4',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,css,html,ico,png,jpg,webp,svg,woff,woff2}'],
          globIgnores: ['**/assets/aistudio/**', '**/google*.html', '**/version.json'],
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname === '/version.json',
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ url, request }) =>
                request.method === 'GET' && url.pathname === '/api/products',
              handler: 'NetworkFirst',
              options: {
                cacheName: 'barely-junk-public-catalog',
                networkTimeoutSeconds: 4,
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 7,
                },
                cacheableResponse: {
                  statuses: [200],
                },
              },
            },
            {
              urlPattern: /^https?:\/\/[^/]+\/api\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' &&
                /^\/(auth|checkout|orders|admin|order-success|cart|addresses|account|reviews)(\/|$)/.test(
                  url.pathname
                ),
              handler: 'NetworkOnly',
              options: {
                precacheFallback: {
                  fallbackURL: '/offline.html',
                },
              },
            },
            {
              urlPattern: ({ request, url }) =>
                request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
              handler: 'NetworkFirst',
              options: {
                cacheName: 'barely-junk-pages',
                networkTimeoutSeconds: 6,
                expiration: {
                  maxEntries: 15,
                  maxAgeSeconds: 60 * 60 * 2,
                },
                cacheableResponse: {
                  statuses: [200],
                },
                precacheFallback: {
                  fallbackURL: '/offline.html',
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 15,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/assets\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'barely-junk-product-images',
                expiration: {
                  maxEntries: 80,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],
    build: {
      outDir: path.join(FRONTEND_ROOT, 'dist'),
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/firebase')) {
              return 'vendor-firebase';
            }
            if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/motion') || id.includes('node_modules/framer-motion')) {
              return 'vendor-motion';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
          },
        },
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': FRONTEND_ROOT,
      },
    },
    optimizeDeps: {
      entries: ['index.html', 'src/**/*.tsx', 'src/**/*.ts'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'lucide-react',
        'motion/react',
        'clsx',
        'tailwind-merge',
        'class-variance-authority',
        '@radix-ui/react-slot',
        'firebase/app',
        'firebase/auth',
      ],
    },
    server: {
      port: 5173,
      allowedHosts: [
  'barelyjunk.tech',
  'www.barelyjunk.tech',
],
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      proxy: {
        '/api': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
        '/healthz': {
          target: 'http://localhost:3000',
          changeOrigin: true,
        },
      },
    },
  };
});
