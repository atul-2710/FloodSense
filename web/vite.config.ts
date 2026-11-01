import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The browser only ever calls /api/*; the dev server forwards it to the backend, so no keys or ThingSpeak URLs reach the frontend.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
});
