// Checks both builds after `bun run build` and `bun run build:web`: the PWA is
// complete and installable, and the desktop bundle contains none of it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const web = join(root, 'dist-web');
const desktop = join(root, 'dist');
const problems = [];
const check = (ok, problem) => {
  if (!ok) problems.push(problem);
};

const list = (directory) =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? list(path) : [path];
  });
const read = (name) => readFileSync(join(web, name), 'utf8');

for (const [directory, command] of [[desktop, 'build'], [web, 'build:web']]) {
  if (!existsSync(directory)) {
    console.error(`${relative(root, directory)} is missing. Run: bun run ${command}`);
    process.exit(1);
  }
}

const files = list(web).map((path) => relative(web, path).split(sep).join('/'));
const required = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  '_headers',
  'icon-180.png',
  'apple-touch-icon.png',
  'apple-touch-icon-precomposed.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'wasm/frilday_web.js',
  'wasm/frilday_web_bg.wasm',
];
const absent = required.filter((name) => !files.includes(name) || statSync(join(web, name)).size === 0);
if (absent.length > 0) {
  console.error(`dist-web is missing or has empty: ${absent.join(', ')}`);
  process.exit(1);
}

// The worker must name exactly the files that exist, or it can never install.
const worker = read('sw.js');
check(!/__(?:VERSION|FILES)__/.test(worker.replace(/^\/\/.*$/gm, '')), 'sw.js has an unreplaced placeholder');
check(/'frilday-[0-9a-f]{16}'/.test(worker), 'sw.js has no build version');
const cached = JSON.parse(/const FILES = (\[.*\]);/.exec(worker)?.[1] ?? '[]');
const shell = files
  .filter((name) => name !== 'sw.js' && name !== '_headers')
  .map((name) => [`./${name}`, createHash('sha256').update(readFileSync(join(web, name))).digest('hex')]);
check(
  JSON.stringify([...cached].sort()) === JSON.stringify(shell.sort()),
  'sw.js does not list exactly the built files and their hashes',
);

const manifest = JSON.parse(read('manifest.webmanifest'));
check(manifest.display === 'standalone', 'the manifest is not standalone');
const png = (name) => {
  const bytes = readFileSync(join(web, name));
  // Color types 4 and 6 have alpha; tRNS adds it to the others.
  const opaque = (bytes[25] & 4) === 0 && !bytes.includes('tRNS');
  return { size: `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, opaque };
};
check(manifest.icons.some((icon) => icon.purpose === 'maskable' && icon.src === 'icon-maskable-512.png'
  && icon.sizes === '512x512'), 'missing dedicated 512px maskable icon');
for (const icon of manifest.icons) {
  check(files.includes(icon.src) && png(icon.src).size === icon.sizes, `${icon.src} is not ${icon.sizes}`);
}
check(png('icon-180.png').size === '180x180', 'icon-180.png is not 180x180');
check(png('icon-180.png').opaque, 'icon-180.png is transparent, which iOS fills with black');

const html = read('index.html');
check(/<link[^>]*rel="apple-touch-icon"[^>]*href="\.\/apple-touch-icon\.png"/.test(html),
  'iOS Home Screen icon must point to the packaged touch icon');
for (const name of ['apple-touch-icon.png', 'apple-touch-icon-precomposed.png']) {
  check(readFileSync(join(web, name)).equals(readFileSync(join(web, 'icon-180.png'))),
    `${name} differs from the opaque 180px icon`);
}
for (const text of ['viewport-fit=cover', 'apple-touch-icon', 'apple-mobile-web-app-capable', 'manifest.webmanifest']) {
  check(html.includes(text), `index.html has no ${text}`);
}
check(!/(?:src|href)="(?:https?:)?\/\//.test(html), 'index.html loads something from another host');

const headers = read('_headers');
for (const text of [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  'Referrer-Policy: no-referrer',
  'X-Content-Type-Options: nosniff',
  'Permissions-Policy:',
  'Cache-Control: no-cache',
]) {
  check(headers.includes(text), `_headers has no ${text}`);
}

// Text that survives minification. Each must appear in the PWA, so that a
// rename cannot quietly turn the desktop check into one that always passes.
const text = (paths) =>
  paths
    .filter((path) => /\.(?:js|html|css)$/.test(path))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
const webText = text(list(web));
const desktopText = text(list(desktop));
for (const marker of ['frilday_web', 'WebVault', 'startWebClient', 'controllerchange', 'indexedDB', 'sw.js']) {
  check(webText.includes(marker), `dist-web no longer contains ${marker}; update this check`);
  check(!desktopText.includes(marker), `the desktop bundle contains ${marker}`);
}
check(
  !list(desktop).some((path) => path.endsWith('.wasm') || path.endsWith('.webmanifest')),
  'the desktop bundle contains PWA files',
);

if (problems.length > 0) {
  console.error(problems.map((problem) => `- ${problem}`).join('\n'));
  process.exit(1);
}
console.log(`dist-web is complete (${files.length} files) and dist contains no PWA code.`);
