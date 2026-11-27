const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
let server;
before(async () => {
  const { createWelcomeServer } = await import('../welcome/server.mjs');
  server = createWelcomeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
after(() => new Promise(resolve => server.close(resolve)));

function request(path = '/', method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('welcome is self-contained with fixed sign-in and request-access destinations', async () => {
  const response = await request();
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /^text\/html/);
  assert.deepEqual([...response.body.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m => [m[1], m[2]]), [
    ['/app', 'Sign in with Google'], ['/onboarding', 'Request access'],
  ]);
  assert.match(response.body, /<a href="\/onboarding" data-enrollment hidden>/);
  assert.match(response.body, /<p class="note" data-enrollment hidden>/);
  assert.match(response.body, /\[hidden\]\s*{\s*display:\s*none;/);
  assert.doesNotMatch(response.body, /<link|<form|\bsrc=|\bon\w+=|http-equiv=/i);
  const scripts = [...response.body.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const hash = createHash('sha256').update(scripts[0][1]).digest('base64');
  assert.ok(response.headers['content-security-policy'].includes(`script-src 'sha256-${hash}'`));
  assert.match(response.headers['content-security-policy'], /default-src 'none'/);
  assert.match(response.headers['content-security-policy'], /form-action 'none'/);
  assert.equal(response.headers['set-cookie'], undefined);
});

test('the protected session probe enters the workspace only for an authorized 204', async () => {
  const { body } = await request();
  const script = body.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const status of [204, 200, 301, 302, 307, 401, 403, 404, 500, 0, 'network-error']) {
    const calls = [], destinations = [];
    await vm.runInNewContext(script, {
      fetch: async (url, options) => {
        if (url === '/onboarding') return { status: 403 };
        calls.push({ url, options });
        if (status === 'network-error') throw new Error('Offline');
        return { status, type: status === 0 ? 'opaqueredirect' : 'basic' };
      },
      URLSearchParams,
      window: { location: { search: '', replace: url => destinations.push(url) } },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/auth/session');
    assert.equal(calls[0].options.credentials, 'same-origin');
    assert.equal(calls[0].options.redirect, 'manual');
    assert.equal(calls[0].options.cache, 'no-store');
    assert.equal(calls[0].options.method, undefined);
    assert.deepEqual(destinations, status === 204 ? ['/app'] : [], String(status));
  }
});

test('signed-out landing suppresses the workspace redirect and shows only confirmed request access', async () => {
  const { body } = await request();
  const script = body.match(/<script>([\s\S]*?)<\/script>/)[1];
  const cases = [
    { status: 200, marker: 'available', expected: true },
    { status: 200, marker: 'available', redirected: true },
    { status: 200, marker: null },
    { status: 200, marker: 'disabled' },
    ...[0, 302, 403, 404, 503, 'network-error'].map(status => ({ status, marker: 'available' })),
  ];
  for (const { status, marker, redirected, expected } of cases) {
    const elements = [{ hidden: true }, { hidden: true }];
    const calls = [];
    await vm.runInNewContext(script, {
      fetch: async (url, options) => {
        calls.push(url);
        assert.equal(options.method, 'HEAD');
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'manual');
        assert.equal(options.cache, 'no-store');
        if (status === 'network-error') throw new Error('Offline');
        return { status, redirected, headers: { get(name) {
          assert.equal(name, 'X-LaminarAuth-Enrollment');
          return marker;
        } } };
      },
      document: { querySelectorAll(selector) {
        assert.equal(selector, '[data-enrollment]');
        return elements;
      } },
      URLSearchParams,
      window: { location: { search: '?signed_out=1', replace() {
        assert.fail('signed-out landing tried to enter the workspace');
      } } },
    });
    assert.deepEqual(calls, ['/onboarding']);
    assert.deepEqual(elements.map(element => element.hidden), [!expected, !expected]);
  }
});

test('the session endpoint has an empty response and forbids cached authorization', () => {
  const Module = require('node:module');
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function(id, ...args) {
    return originalResolve.call(this, id.startsWith('@/') ? require('node:path').join(__dirname, '../.test-build', id.slice(2)) : id, ...args);
  };
  const { GET, dynamic } = require('../.test-build/app/api/auth/session/route');
  Module._resolveFilename = originalResolve;
  const response = GET(new Request('http://local/api/auth/session', { headers: {
    'X-Laminarauth-Identity': 'karl@wehden.com',
    'X-Laminarauth-Identity-Kind': 'email', 'X-Laminarauth-Route': 'stlhub-main',
  } }));
  assert.equal(dynamic, 'force-dynamic');
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
  assert.match(response.headers.get('Cache-Control'), /private, no-store/);
  assert.equal(response.headers.get('Vary'), 'Cookie, Authorization, X-Laminarauth-Identity');
});

test('HEAD, query strings, prefetch and RSC headers reveal only the same static page', async () => {
  const ordinary = await request();
  const head = await request('/', 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], ordinary.headers['content-length']);
  const prefetch = await request('/?_rsc=private&next=/api/projects', 'GET', {
    RSC: '1', 'Next-Router-Prefetch': '1', 'Next-Url': '/app',
    'X-Forwarded-Uri': '/api/projects', 'X-Laminarauth-Identity': 'operator@example.com',
  });
  assert.equal(prefetch.status, 200);
  assert.equal(prefetch.body, ordinary.body);
  assert.equal(prefetch.headers.location, undefined);
});

test('private paths and framework routes are unavailable on the static backend', async () => {
  for (const path of ['/app', '/app/', '/project/example', '/api/auth/session', '/api/projects', '/api/files/example/stl', '/onboarding', '/_next/static/test.js', '/_next/image?url=/api/files/private', '/index.html', '/server.mjs']) {
    const response = await request(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.body, 'Not found');
  }
});

test('raw alternate roots, encoded separators and traversal are rejected', async () => {
  for (const path of ['//', '/%2f', '/%2F', '/%2e', '/./', '/app/..', '/app/../', '/%2e%2e/', '/%5c', '/;x', 'http://stl.wehden.com/']) {
    assert.equal((await request(path)).status, 404, path);
  }
});

test('the welcome handler accepts no mutations', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']) {
    const response = await request('/', method);
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET, HEAD');
  }
});

test('service outage page works independently and never claims a build completed', async () => {
  const response = await request('/unavailable');
  assert.equal(response.status,503);
  assert.match(response.headers['cache-control'],/private, no-store/);
  assert.equal(response.headers['retry-after'],'30');
  assert.match(response.body,/cannot confirm whether your build has finished/);
  assert.equal((await request('/unavailable','POST')).status,404);
});
