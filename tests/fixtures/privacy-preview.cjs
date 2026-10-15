// Local-only browser fixture; never part of the standalone app or production ingress.
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-privacy-preview-'));
const port = Number(process.env.PRIVACY_PREVIEW_PORT || 3110);
const originPort = port + 1;
const people = { karl: 'karl@wehden.com', other: 'other@example.com', new: 'new@example.com' };
const env = Object.fromEntries(['PATH', 'HOME', 'LANG'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
Object.assign(env, { NODE_ENV: 'production', STORAGE_ROOT: storage, NEXT_TELEMETRY_DISABLED: '1',
  OLLAMA_URL: 'http://127.0.0.1:9', MESH_SERVICE_URL: 'http://127.0.0.1:9', VLM_ENDPOINTS: 'http://127.0.0.1:9',
  OPENAI_API_KEY: '', OPENAI_KEY: '', STL_HUB_KEY: '' });
const seed = spawnSync(process.execPath, ['-e', `
  const q = require('./.test-build/lib/queries');
  q.createProject('karl@wehden.com', 'Karl fixture model', 'qwen', 'Synthetic Karl model');
  q.createProject('other@example.com', 'Other fixture model', 'qwen', 'Synthetic other model');
  require('./.test-build/lib/db').db.close();
`], { cwd: root, env, encoding: 'utf8' });
if (seed.status !== 0) { fs.rmSync(storage, { recursive: true, force: true }); throw new Error(seed.stderr); }
const standalone = path.join(root, '.next/standalone');
fs.cpSync(path.join(root, '.next/static'), path.join(standalone, '.next/static'), { recursive: true });
fs.cpSync(path.join(root, 'public'), path.join(standalone, 'public'), { recursive: true });
const child = spawn(process.execPath, [path.join(standalone, 'server.js')], {
  cwd: standalone, env: { ...env, HOSTNAME: '127.0.0.1', PORT: String(originPort) }, stdio: ['ignore', 'inherit', 'inherit'],
});
const server = http.createServer((req, res) => {
  const choice = req.url.match(/^\/_fixture\/identity\/(karl|other|new|anonymous)$/)?.[1];
  if (choice) {
    res.writeHead(303, { Location: '/_fixture', 'Set-Cookie': `fixture_identity=${choice}; Path=/; HttpOnly; SameSite=Strict`, 'Cache-Control': 'no-store' }); res.end(); return;
  }
  const selected = req.headers.cookie?.match(/(?:^|;\s*)fixture_identity=(karl|other|new|anonymous)(?:;|$)/)?.[1] || 'karl';
  if (req.url === '/_fixture') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><html><head><title>Local privacy fixture</title></head><body style="margin:0;background:#111;color:white;font-family:system-ui"><nav style="padding:12px;background:#373000">LOCAL SYNTHETIC FIXTURE — ${selected} | ${['karl','other','new','anonymous'].map(person => `<a style="color:white;margin:0 8px" href="/_fixture/identity/${person}">${person}</a>`).join('')}</nav><iframe title="Synthetic STL workspace" src="/app" style="width:100%;height:calc(100vh - 52px);border:0"></iframe></body></html>`);
    return;
  }
  if (req.url.match(/^\/api\/projects\/[^/]+\/(chat|generate|image)(?:\?|$)/)) {
    res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Generation is disabled in this synthetic fixture.' })); return;
  }
  const headers = { ...req.headers, host: `127.0.0.1:${originPort}` };
  for (const key of Object.keys(headers)) if (/^(x-laminarauth-|cf-access-)/i.test(key)) delete headers[key];
  delete headers['accept-encoding'];
  if (people[selected]) Object.assign(headers, { 'x-laminarauth-identity': people[selected], 'x-laminarauth-identity-kind': 'email', 'x-laminarauth-route': 'stlhub-main' });
  const upstream = http.request({ hostname: '127.0.0.1', port: originPort, path: req.url, method: req.method, headers }, response => {
    res.writeHead(response.statusCode, response.headers); response.pipe(res);
  });
  upstream.on('error', () => { res.writeHead(503); res.end('Fixture origin starting'); });
  req.pipe(upstream);
});
server.listen(port, '127.0.0.1', () => console.log(`Synthetic privacy preview http://127.0.0.1:${port}/_fixture`));
let closing = false;
function close() {
  if (closing) return; closing = true; server.close(); child.kill('SIGTERM');
  child.once('exit', () => { fs.rmSync(storage, { recursive: true, force: true }); process.exit(0); });
}
process.once('SIGINT', close); process.once('SIGTERM', close);
child.once('exit', code => { if (!closing) { server.close(); fs.rmSync(storage, { recursive: true, force: true }); process.exit(code || 0); } });
