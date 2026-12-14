import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { farmbotSeed } from './scripts/vite-plugin-farmbot-seed.mjs';
import { odsAssets } from './scripts/vite-plugin-ods-assets.mjs';

// Relative base so the built dist/ works on Cloudflare Workers Assets (and any static sub-path).
// Three entries: the desk-fan app at dist/index.html, the FarmBot screen at
// dist/farmbot/index.html, and the /ods/ web showcase at dist/ods/index.html.
export default defineConfig({
  base: './',
  plugins: [react(), farmbotSeed(), odsAssets()],
  build: {
    rollupOptions: {
      input: {
        index: 'index.html',
        farmbot: 'farmbot/index.html',
        ods: 'ods/index.html',
      },
    },
  },
});
