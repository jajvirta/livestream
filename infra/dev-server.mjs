/* Local dev server: serves public/ at /live/ and runs the real Lambda code
 * against an in-memory store. Scorekeeper key: "dev". Nothing touches AWS.
 *   npm run dev                 http://localhost:3400/live/
 *   HOST=0.0.0.0 npm run dev    also reachable from phones on the same Wi-Fi */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeHandler } from './lambda/index.mjs';

export function memoryStore() {
  const items = new Map();
  return {
    async get(match) { return items.get(match); },
    async update(match, change) {
      const old = items.get(match) || {};
      if (change.min && !((old[change.min.field] ?? -1) >= change.min.value)) return null;
      const item = { ...old, ...change.set, updatedAt: new Date().toISOString() };
      for (const [f, v] of Object.entries({ ...change.add, version: 1 })) item[f] = (old[f] || 0) + v;
      items.set(match, item);
      return item;
    },
  };
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

export function createServer() {
  const api = makeHandler(memoryStore(), { API_TOKEN: 'dev', ORIGIN_SECRET: 'dev' });
  return http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname.startsWith('/live/api/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const out = await api({
        rawPath: pathname,
        requestContext: { http: { method: req.method } },
        headers: { ...req.headers, 'x-origin-secret': 'dev' },
        body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined,
      });
      res.writeHead(out.statusCode, out.headers).end(out.body);
      return;
    }
    if (!pathname.startsWith('/live/')) { res.writeHead(302, { location: '/live/' }).end(); return; }
    const file = path.join(ROOT, path.normalize('/' + (pathname.slice(6) || 'index.html')));
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
    } catch (e) { res.writeHead(404).end('not found'); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.HOST || 'localhost', port = Number(process.env.PORT || 3400);
  createServer().listen(port, host, () => console.log(`http://${host}:${port}/live/  (scorekeeper key: dev)`));
}
