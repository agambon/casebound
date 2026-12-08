import { defineConfig, type Plugin } from 'vite';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/** Copies the standalone widget stylesheet into dist/ for strict-CSP consumers. */
function emitLibraryCssPlugin(): Plugin {
  return {
    name: 'casebound-emit-css',
    writeBundle() {
      const distDir = resolve(__dirname, 'dist');
      mkdirSync(distDir, { recursive: true });
      copyFileSync(resolve(__dirname, 'src/lib/styles.css'), resolve(distDir, 'casebound.css'));
    },
  };
}

export default defineConfig(({ mode }) => {
  if (mode === 'lib') {
    return {
      publicDir: false,
      plugins: [emitLibraryCssPlugin()],
      build: {
        outDir: 'dist',
        emptyOutDir: true,
        sourcemap: true,
        lib: {
          entry: {
            'casebound': resolve(__dirname, 'src/lib/index.ts'),
            element: resolve(__dirname, 'src/lib/element-entry.ts'),
            pdf: resolve(__dirname, 'src/lib/pdf-source.ts'),
          },
          formats: ['es'],
          fileName: (_format, entryName) => `${entryName}.es.js`,
        },
        rollupOptions: {
          external: [/^three(\/.*)?$/, /^pdfjs-dist(\/.*)?$/],
          output: {
            chunkFileNames: 'core-[hash].js',
          },
        },
      },
    };
  }

  return {
    base: './',
    build: {
      outDir: 'dist-demo',
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/three')) return 'vendor-three';
            if (id.includes('node_modules/pdfjs-dist')) return 'vendor-pdfjs';
            return undefined;
          },
        },
      },
    },
  };
});
