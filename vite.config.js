import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  server: {
    port: 5173,
    // `npm run dev` serves the SPA with HMR; API calls go to the Express server (npm run dev:server).
    proxy: { '/api': 'http://localhost:3080' },
  },
});
