import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, process.cwd(), ['VITE_', 'GOOGLE_MAPS_API_KEY']);
  return {
    base: '/swiftroute/',
    plugins: [react(), tailwindcss()],
    define: {
      __MAPS_API_KEY__: JSON.stringify(
        env.VITE_GOOGLE_MAPS_API_KEY ||
          env.GOOGLE_MAPS_API_KEY ||
          '',
      ),
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        '@vis.gl/react-google-maps',
        '@vis.gl/react-google-maps/3d',
      ],
    },
    server: {
      ws: {
        port: 24679,
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
