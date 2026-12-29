import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 让 Vite dev / preview 对无扩展名的 History API 路径（/overview、/production/ledger…）
 * 回退到 v4.html（vite preview 默认只回退 index.html，而 V4 的入口是 v4.html）。
 */
function v4SpaFallback(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    const url = req.url || '/';
    const path = url.split('?')[0];
    const isAsset =
      path.startsWith('/assets/') ||
      path.startsWith('/@') ||
      path.startsWith('/src/') ||
      path.startsWith('/node_modules/') ||
      path === '/v4.html' ||
      /\.[a-zA-Z0-9]+$/.test(path);
    if (!isAsset) req.url = '/v4.html';
    next();
  };
  return {
    name: 'v4-spa-fallback',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

/** V4.0 独立演示入口：仅前端 + 隔离 Mock，不代理任何后端接口。 */
export default defineConfig({
  plugins: [react(), v4SpaFallback()],
  appType: 'spa',
  base: '/',
  build: {
    outDir: 'dist-v4',
    emptyOutDir: true,
    rollupOptions: {
      input: 'v4.html',
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 18390,
    strictPort: true,
  },
});