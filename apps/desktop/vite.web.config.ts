import { createHash } from 'node:crypto';
import { cpSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const OUT_DIR = 'dist-web';
// Host configuration, not part of the app shell.
const NOT_CACHED = new Set(['_headers', 'sw.js']);

function listFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

function installableApp(): Plugin {
  return {
    name: 'frilday-installable-app',
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: './manifest.webmanifest' } },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', sizes: '180x180', href: './apple-touch-icon.png' } },
      { tag: 'link', attrs: { rel: 'icon', type: 'image/png', href: './icon-192.png' } },
      { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: 'FrilDay' } },
      // Standalone even if the manifest could not be read when it was added.
      { tag: 'meta', attrs: { name: 'mobile-web-app-capable', content: 'yes' } },
      { tag: 'meta', attrs: { name: 'apple-mobile-web-app-capable', content: 'yes' } },
      // The translucent style forces white text, unreadable on the light theme.
      { tag: 'meta', attrs: { name: 'apple-mobile-web-app-status-bar-style', content: 'default' } },
      // Dates and durations are not phone numbers.
      { tag: 'meta', attrs: { name: 'format-detection', content: 'telephone=no' } },
      { tag: 'meta', attrs: { name: 'theme-color', content: '#111113', media: '(prefers-color-scheme: dark)' } },
      { tag: 'meta', attrs: { name: 'theme-color', content: '#ffffff', media: '(prefers-color-scheme: light)' } },
    ],
    closeBundle() {
      cpSync('web/static', OUT_DIR, { recursive: true });
      // Safari also requests these conventional paths while preparing the share sheet.
      for (const name of ['apple-touch-icon.png', 'apple-touch-icon-precomposed.png']) {
        cpSync(join(OUT_DIR, 'icon-180.png'), join(OUT_DIR, name));
      }
      cpSync('web/wasm', join(OUT_DIR, 'wasm'), { recursive: true });
      const files = listFiles(OUT_DIR)
        .map((path) => relative(OUT_DIR, path).split(sep).join('/'))
        .filter((path) => !NOT_CACHED.has(path))
        .sort();
      const hash = createHash('sha256');
      const hashed = files.map((file) => {
        const contents = readFileSync(join(OUT_DIR, file));
        hash.update(file).update(contents);
        return [`./${file}`, createHash('sha256').update(contents).digest('hex')];
      });
      const worker = readFileSync('web/sw.js', 'utf8');
      hash.update(worker);
      writeFileSync(
        join(OUT_DIR, 'sw.js'),
        worker
          .replace('frilday-__VERSION__', `frilday-${hash.digest('hex').slice(0, 16)}`)
          .replace('__FILES__', JSON.stringify(hashed)),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), installableApp()],
  base: './',
  define: { 'import.meta.env.VITE_FRILDAY_TARGET': JSON.stringify('web') },
  build: { outDir: OUT_DIR, target: 'safari16.4' },
});
