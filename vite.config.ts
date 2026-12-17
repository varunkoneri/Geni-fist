import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_SITE_BASE || './',
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
  },
});
