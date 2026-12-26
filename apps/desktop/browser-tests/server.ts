import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = join(import.meta.dirname, '..', 'dist-web');
const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

/** The headers `_headers` asks a static host to send with every file. */
async function hostHeaders(): Promise<Record<string, string>> {
  const lines = (await readFile(join(ROOT, '_headers'), 'utf8')).split('\n');
  return Object.fromEntries(
    lines
      .filter((line) => /^\s+\S+:/.test(line))
      .map((line) => {
        const colon = line.indexOf(':');
        return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
      }),
  );
}

/**
 * A static host for `dist-web` that can go away and publish a new build. Like
 * Cloudflare Pages, it redirects /index.html to / and answers a missing file with
 * the start page and status 200.
 */
export class Host {
  readonly origin: string;
  private readonly port: number;
  private server: Server | null = null;
  private build = '';
  private missing = /^$/;

  constructor(port: number) {
    this.port = port;
    this.origin = `http://localhost:${port}`;
  }

  async start(): Promise<void> {
    const headers = await hostHeaders();
    this.server = createServer((request, response) => {
      const path = normalize(new URL(request.url ?? '/', this.origin).pathname);
      const name = path === '/' ? 'index.html' : path.slice(1);
      if (path === '/index.html') {
        response.writeHead(308, { ...headers, Location: '/' }).end();
        return;
      }
      const send = (file: Buffer, type: string) => {
        response.writeHead(200, { ...headers, 'Content-Type': type });
        response.end(
          name === 'sw.js' && this.build
            ? file.toString().replace(/'frilday-[0-9a-f]{16}'/, `'frilday-${this.build}'`)
            : file,
        );
      };
      const found = this.missing.test(name) ? Promise.reject() : readFile(join(ROOT, name));
      found.then(
        (file) => send(file, TYPES[extname(name)] ?? 'application/octet-stream'),
        async () => send(await readFile(join(ROOT, 'index.html')), TYPES['.html']),
      );
    });
    await new Promise<void>((resolve) => this.server?.listen(this.port, resolve));
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }

  /** The same files under a new version, as the next deployment would be. */
  publishNextBuild(missing = /^$/): void {
    this.build = 'feedfacefeedface';
    this.missing = missing;
  }
}
