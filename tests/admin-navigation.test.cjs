const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { renderToStaticMarkup } = require('react-dom/server');
const resolve = Module._resolveFilename, load = Module._load;
let requestHeaders = new Headers();
Module._resolveFilename = function (id, ...args) {
  return resolve.call(this, id.startsWith('@/') ? path.resolve(__dirname, '../.test-build', id.slice(2)) : id, ...args);
};
Module._load = function (id, ...args) {
  if (id === 'next/headers') return { headers: async () => requestHeaders };
  return load.call(this, id, ...args);
};
const AdminNavLink = require('../.test-build/components/AdminNavLink').default;
const previousAllowlist = process.env.ADMIN_IDENTITIES;
after(() => {
  Module._resolveFilename = resolve; Module._load = load;
  if (previousAllowlist === undefined) delete process.env.ADMIN_IDENTITIES;
  else process.env.ADMIN_IDENTITIES = previousAllowlist;
});
const trusted = identity => ({'X-Laminarauth-Identity':identity,'X-Laminarauth-Identity-Kind':'email','X-Laminarauth-Route':'stlhub-main'});
async function render(headers) {
  requestHeaders = new Headers(headers);
  return renderToStaticMarkup(await AdminNavLink());
}
test('navigation only renders Admin for trusted allowlisted identities, without caching across users', async () => {
  process.env.ADMIN_IDENTITIES = 'henrik@wehden.com, karl@wehden.com';
  for (const identity of ['karl@wehden.com','henrik@wehden.com','Karl@Wehden.com']) {
    const html = await render(trusted(identity));
    assert.match(html, /href="\/admin"/);
    assert.match(html, />Admin<\/a>/);
    assert.ok(!html.includes('@wehden.com'), 'the allowlist stays on the server');
    assert.equal(await render(trusted('other@example.com')), '');
    assert.equal(await render({}), '');
  }
});
test('navigation hides Admin for missing trust headers, malformed identities, and an empty allowlist', async () => {
  process.env.ADMIN_IDENTITIES = 'karl@wehden.com';
  assert.equal(await render({'X-Laminarauth-Identity':'karl@wehden.com'}), '');
  assert.equal(await render({...trusted('karl@wehden.com'),'X-Laminarauth-Route':'other'}), '');
  assert.equal(await render(trusted('karl@wehden.com.invalid')), '');
  delete process.env.ADMIN_IDENTITIES;
  assert.equal(await render(trusted('karl@wehden.com')), '');
});
