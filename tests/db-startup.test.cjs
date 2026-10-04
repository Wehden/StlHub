const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const { enableWal } = require('../.test-build/lib/sqliteStartup');
const root = path.resolve(__dirname, '..');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-startup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function worker(t, dir) {
  const child = fork(path.join(__dirname, 'fixtures/db-startup-worker.cjs'), [], {
    cwd: root, env: { ...process.env, STORAGE_ROOT: dir }, silent: true,
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const finished = once(child, 'exit').then(([code]) => { assert.equal(code, 0, stderr); });
  // Register rejection handling before readiness waits so early failures cannot leak.
  finished.catch(() => {});
  const ready = Promise.race([
    once(child, 'message'),
    finished.then(() => { throw new Error('worker exited before readiness'); }),
  ]);
  return { child, finished, ready };
}

test('WAL startup waits for a held rollback-journal reader then migrates', { timeout: 10000 }, async t => {
  const dir = scratch(t);
  const holder = new Database(path.join(dir, 'app.db'));
  t.after(() => holder.close());
  holder.exec('CREATE TABLE sentinel(value TEXT); INSERT INTO sentinel VALUES (\'preserved\'); BEGIN; SELECT * FROM sentinel');
  // Concrete reproduction: the old one-shot pragma fails even with
  // the normal 5-second busy timeout, while another connection retains a read lock.
  const old = new Database(path.join(dir, 'app.db'));
  assert.throws(() => old.pragma('journal_mode = WAL'), { code: 'SQLITE_BUSY' });
  old.close();
  const run = worker(t, dir);
  await run.ready;
  run.child.send('start');
  const release = setTimeout(() => holder.exec('ROLLBACK'), 250);
  t.after(() => clearTimeout(release));
  await run.finished;
  assert.equal(holder.prepare('SELECT value FROM sentinel').get().value, 'preserved');
});

test('17 build workers initialize and migrate one fresh database concurrently', { timeout: 15000 }, async t => {
  const dir = scratch(t);
  const runs = Array.from({ length: 17 }, () => worker(t, dir));
  await Promise.all(runs.map(run => run.ready));
  for (const run of runs) run.child.send('start');
  await Promise.all(runs.map(run => run.finished));
  const db = new Database(path.join(dir, 'app.db'));
  try {
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.ok(db.prepare('PRAGMA table_info(projects)').all().some(column => column.name === 'model_policy'));
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'design_runs'").get());
  } finally { db.close(); }
});

test('WAL retries expire, restore busy timeout and do not swallow other failures', t => {
  const dir = scratch(t);
  const filename = path.join(dir, 'app.db');
  const holder = new Database(filename);
  const contender = new Database(filename, { timeout: 1234 });
  try {
    holder.exec('CREATE TABLE sentinel(value TEXT); BEGIN; SELECT * FROM sentinel');
    const started = performance.now();
    assert.throws(() => enableWal(contender, 100), { code: 'SQLITE_BUSY' });
    assert.ok(performance.now() - started >= 90);
    assert.ok(performance.now() - started < 1500);
    assert.equal(contender.pragma('busy_timeout', { simple: true }), 1234);
    holder.exec('ROLLBACK');
    enableWal(contender);
    assert.equal(contender.pragma('busy_timeout', { simple: true }), 1234);
  } finally { contender.close(); holder.close(); }
  const rollbackFile = path.join(dir, 'readonly.db');
  const rollback = new Database(rollbackFile);
  rollback.exec('CREATE TABLE sentinel(value TEXT)');
  rollback.close();
  const readonly = new Database(rollbackFile, { readonly: true });
  // A memory database cannot use WAL: a returned non-WAL mode must not pass.
  const memory = new Database(':memory:');
  try {
    assert.throws(() => enableWal(readonly), { code: 'SQLITE_READONLY' });
    assert.throws(() => enableWal(memory), /refused WAL/);
    assert.equal(memory.pragma('busy_timeout', { simple: true }), 5000);
  } finally { memory.close(); readonly.close(); }
});
