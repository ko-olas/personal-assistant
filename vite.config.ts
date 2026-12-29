import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages 등 하위 경로에 배포할 때는 BASE_PATH 환경변수로 경로를 지정합니다. (예: /my-assistant/)
const base = process.env.BASE_PATH ?? '/';

// 안드로이드 앱용 빌드(npm run build:app)는 --mode app: 주소는 항상 '/', 서비스 워커 없음
export default defineConfig(({ mode }) => ({
  base: mode === 'app' ? '/' : base,
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16)),
  },
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 1000 },
  plugins: [
    react(),
    VitePWA({
      disable: mode === 'app',
      registerType: 'autoUpdate',
      includeAssets: ['icons/*.png'],
      manifest: {
        name: '개인 일정 비서',
        short_name: '일정 비서',
        description: '개인 일정·할 일 관리 비서 (구글 캘린더 동기화)',
        lang: 'ko',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#3f51b5',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      devOptions: { enabled: true, type: 'module' },
    }),
  ],
}));
