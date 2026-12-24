// 로컬 확인용 정적 서버 (gzip). 사용: node scripts/serve.mjs [포트]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'web');
const ROOT_REAL = fs.realpathSync(ROOT);
const PORT = Number(process.argv[2] || process.env.PORT || 8787);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

http
  .createServer((req, res) => {
    let rel;
    try {
      const url = new URL(req.url, 'http://localhost');
      rel = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.resolve(ROOT, '.' + rel);
    try {
      file = fs.realpathSync(file);
    } catch {
      res.writeHead(404).end('not found');
      return;
    }
    const inside = path.relative(ROOT_REAL, file);
    if (inside.startsWith('..') || path.isAbsolute(inside) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end('not found');
      return;
    }
    const p = rel;
    const type = TYPES[path.extname(file)] || 'application/octet-stream';
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache' };
    if (/gzip/.test(req.headers['accept-encoding'] || '') && /json|javascript|html|css|svg/.test(type)) {
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
      fs.createReadStream(file).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    } else {
      res.writeHead(200, headers);
      fs.createReadStream(file).pipe(res);
    }
  })
  .listen(PORT, '127.0.0.1', () => console.log(`혼잡 지도: http://localhost:${PORT}`));
