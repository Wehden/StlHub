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

test('ESLint compatibility preserves React, accessibility, and TypeScript rules', async () => {
  const { ESLint } = require('eslint');
  const lint = new ESLint({ overrideConfig: { rules: { 'import/no-internal-modules': ['error', { forbid: ['some-package/**'] }] } } });
  const [result] = await lint.lintText("import value from 'some-package/internal';\nexport default () => <img />;\nconst unused: number = 1;\n", { filePath: 'src/components/ToolchainProbe.tsx' });
  const rules = result.messages.map(message => message.ruleId);
  assert.ok(rules.includes('import/no-internal-modules'), JSON.stringify(result.messages));
  assert.ok(rules.includes('react/display-name'), JSON.stringify(result.messages));
  assert.ok(rules.includes('jsx-a11y/alt-text'), JSON.stringify(result.messages));
  assert.ok(rules.includes('@typescript-eslint/no-unused-vars'), JSON.stringify(result.messages));
});

test('patched minimatch retains callable and object APIs for lint consumers', () => {
  const mm = require('minimatch');
  assert.equal(mm('src/a.ts', '**/*.ts'), true);
  assert.equal(mm('src/a.js', '**/*.ts'), false);
  assert.equal(mm.defaults({ nocase: true })('A.TS', '*.ts'), true);
  assert.equal(new mm.Minimatch('src/{a,b}.ts').match('src/a.ts'), true);
  assert.deepEqual(mm.match(['a.ts', 'b.js'], '*.ts'), ['a.ts']);
  assert.equal(typeof mm.makeRe('*.ts').test, 'function');
  const modernPackage = require('minimatch-modern/package.json');
  assert.ok(Number(modernPackage.version.split('.')[0]) >= 11);
});
