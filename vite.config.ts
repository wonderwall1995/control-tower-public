import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({ root: 'packages/web', plugins: [react()], build: { outDir: '../../dist', emptyOutDir: true,
    // Fonts stay files: the 4310 CSP (default-src 'self') blocks data: fonts (Key-tagger's small JetBrains Mono subsets).
    assetsInlineLimit: (file: string) => (/\.woff2?$/.test(file) ? false : undefined) },
  server: { host: '127.0.0.1', port: Number(process.env.CONTROL_TOWER_UI_PORT || 5173), strictPort: true,
    proxy: { '/api/': `http://127.0.0.1:${process.env.CONTROL_TOWER_PORT || 4310}` } } });
