import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        career: fileURLToPath(new URL('./career.html', import.meta.url)),
      },
      output: {
        manualChunks: {
          three: ['three'],
          gltf: ['three/addons/loaders/GLTFLoader.js'],
        },
      },
    },
  },
});
