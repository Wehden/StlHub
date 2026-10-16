import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const unavailable = fs.readFileSync(path.join(import.meta.dirname, 'unavailable.html'));
const html = fs.readFileSync(path.join(import.meta.dirname, 'index.html'));
const script = html.toString().match(/<script>([\s\S]*?)<\/script>/)[1];
const scriptHash = createHash('sha256').update(script).digest('base64');
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function createWelcomeServer() {
  return http.createServer({ requestTimeout: 10000, headersTimeout: 10000 }, (req, res) => {
    if (req.url === '/unavailable' && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(503, { ...headers, 'Cache-Control': 'private, no-store', 'Retry-After': '30' });
      res.end(req.method === 'HEAD' ? undefined : unavailable);
      return;
    }
    // Compare the raw target: encoded slashes and dot segments are not roots.
    if (req.url.split('?')[0] !== '/') {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': html.length });
    res.end(req.method === 'HEAD' ? undefined : html);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = createWelcomeServer();
  server.listen(Number(process.env.PORT || 8080), process.env.HOST || '0.0.0.0');
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => server.close());
  }
}
