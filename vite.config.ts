import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import wasm from 'vite-plugin-wasm';
import topLevelAwait from 'vite-plugin-top-level-await';
import dts from 'vite-plugin-dts';

/**
 * Writes the relative imports of a declaration file as moduleResolution NodeNext wants
 * them. Without the extension it finds nothing there, and with skipLibCheck it does not
 * say so: every type of the package is `any`.
 */
export function withExtensions(file: string, content: string): string {
  const folder = resolve(__dirname, 'src', relative(resolve(__dirname, 'dist'), dirname(file)));
  return content.replace(
    /(\bfrom |\bimport\()(['"])(\.\.?\/[^'"]+)\2/g,
    (all, how, quote, path) => {
      const ending = ['.ts', '/index.ts'].find((e) => existsSync(resolve(folder, path + e)));
      return ending ? `${how}${quote}${path}${ending.replace('.ts', '.js')}${quote}` : all;
    },
  );
}

export default defineConfig({
  // Relative base so the worker asset URL emitted into dist/index.js stays
  // relative to the module ("assets/worker-*.js"), not root-absolute
  // ("/assets/worker-*.js") — consumers bundling the lib (Typeward app)
  // can't resolve a root-absolute asset path inside node_modules.
  base: './',
  plugins: [
    wasm(),
    topLevelAwait(),
    dts({
      entryRoot: 'src',
      outDir: 'dist',
      insertTypesEntry: true,
      rollupTypes: false,
      exclude: ['**/*.test.ts', 'test/**'],
      beforeWriteFile: (filePath, content) => ({ content: withExtensions(filePath, content) }),
    }),
  ],
  build: {
    target: 'es2022',
    lib: {
      entry: {
        index: resolve(__dirname, 'src/index.ts'),
        tauri: resolve(__dirname, 'src/tauri.ts'),
        worker: resolve(__dirname, 'src/core/worker.ts'),
        manifest: resolve(__dirname, 'src/core/manifest.ts'),
      },
      formats: ['es', 'cjs'],
      fileName: (format, entry) => `${entry}.${format === 'es' ? 'js' : 'cjs'}`,
    },
    rollupOptions: {
      external: ['comlink', '@tauri-apps/plugin-fs', 'node:fs', 'node:path', 'node:url'],
      output: {
        preserveModules: false,
      },
    },
    sourcemap: true,
    minify: false,
  },
  worker: {
    format: 'es',
    plugins: () => [wasm(), topLevelAwait()],
  },
  // Test config lives in vitest.config.ts (vitest does not merge this file
  // when a dedicated config exists).
});
