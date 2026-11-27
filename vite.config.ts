import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: '/anesthesia-chart/',
  plugins: [react(), VitePWA({
    registerType: 'autoUpdate',
    includeAssets: ['icon-180.png', 'ocr/*', 'favicon.ico', 'favicon.svg', 'favicon-32.png', 'icon-maskable-512.png'],
    manifest: { name: 'Анестезиологическая карта', short_name: 'Наркоз', lang: 'ru', display: 'standalone', orientation: 'landscape',
      background_color: '#000000', theme_color: '#000000', start_url: './', scope: './',
      icons: [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }, { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }] },
    workbox: {
      globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest,wasm,gz}'],
      maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
      navigateFallback: 'index.html',
      navigateFallbackDenylist: [/\/ocr\//],
      skipWaiting: true,
      clientsClaim: true,
    },
  })],
  // iPad/iPhone со старым Safari (15): не использовать более новый синтаксис.
  build: { target: ['es2020', 'safari15'] },
  preview: { host: true, allowedHosts: true },
  server: { host: true, allowedHosts: true },
});
