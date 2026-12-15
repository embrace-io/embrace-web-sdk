import { defineConfig } from 'vite';

// A build of its own, rather than a second input to vite.config.ts, which
// would split a chunk shared with index.html and change the shared runner's
// page-load spans and the Sonda-tracked bundle size. golden-public holds
// scripts and images that tests load at fixed, unhashed URLs.
export default defineConfig({
  base: './',
  publicDir: 'golden-public',
  build: {
    target: 'es2015',
    outDir: 'dist/golden',
    sourcemap: true,
    rollupOptions: { input: 'golden.html' },
  },
});
