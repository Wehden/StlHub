const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('native TypeScript checks code while the compatibility API remains available', () => {
  const api = require('typescript');
  assert.equal(Number(api.version.split('.')[0]), 6);
  assert.equal(typeof api.createProgram, 'function');
  const compiler = path.resolve('node_modules/@typescript/native/bin/tsc');
  const version = spawnSync(process.execPath, [compiler, '--version'], { encoding: 'utf8' });
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /Version 7\./);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-ts-'));
  try {
    const file = path.join(dir, 'invalid.ts');
    fs.writeFileSync(file, 'const value: number = "invalid";\n');
    const result = spawnSync(process.execPath, [compiler, '--ignoreConfig', '--noEmit', '--skipLibCheck', '--types', 'node', file], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /TS2322/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
