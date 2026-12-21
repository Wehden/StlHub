const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');

// Exercise the ConfigMap's script, including the online SQLite snapshot and
// archive rotation, with only the container's absolute paths redirected.
const manifest = fs.readFileSync('k8s/backup.yaml', 'utf8');
const script = manifest.split('  backup.sh: |\n')[1].split('\n---')[0].replace(/^    /gm, '');
function backup(t, mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stlhub-restore-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  for (const directory of ['data/originals', 'data/references', 'backups', 'restore']) {
    fs.mkdirSync(path.join(root, directory), {recursive:true});
  }
  function write(name, value) { fs.writeFileSync(path.join(root, name), value); }
  const db = new Database(path.join(root, 'data/app.db'));
  db.exec('CREATE TABLE generations (id TEXT PRIMARY KEY, has_stl INTEGER, has_thumbnail INTEGER, raw_available INTEGER)');
  db.exec("INSERT INTO generations VALUES ('legacy',0,0,1)");
  write('data/originals/legacy.glb', 'legacy');
  write('data/originals/orphan.glb', 'discard');
  write('data/references/upload-temp.png', 'discard');
  if (mode !== 'legacy') {
    db.exec(`
      CREATE TABLE jobs (id TEXT PRIMARY KEY, status TEXT, remote_job_id TEXT, generation_id TEXT);
      INSERT INTO jobs VALUES ('selected','done','selected','framed');
      ALTER TABLE generations ADD COLUMN original_sha256 TEXT;
      ALTER TABLE generations ADD COLUMN stl_frame TEXT;
      INSERT INTO generations VALUES ('oversize',0,0,0,NULL,'trellis-y-up-60mm-v1');
    `);
    write('data/references/selected.png', 'selected');
    if (mode === 'queued' || mode === 'failed') {
      db.prepare("INSERT INTO jobs VALUES ('missing',?,NULL,NULL)").run(mode === 'failed' ? 'error' : 'queued');
    }
    db.prepare("INSERT INTO generations VALUES ('framed',0,0,0,?,'trellis-y-up-60mm-v1')")
      .run(createHash('sha256').update('current').digest('hex'));
    if (mode !== 'missing') write('data/originals/framed.glb', mode === 'empty' ? '' : ['current','wrong'].includes(mode) ? 'wrong' : 'current');
  }
  db.close();
  write('backups/stlhub-20000101T000000Z.tar.gz', 'last known good');
  // Simulate the original being finalized just before the snapshot.
  const local = script.replaceAll('/data', './data').replaceAll('/backups', './backups')
    .replace('/tmp/stlhub-backup.', './stlhub-backup.')
    .replace('BACKUP_DB=', mode === 'current' ? 'printf current >data/originals/framed.glb\nBACKUP_DB=' : 'BACKUP_DB=');
  write('backup.sh', mode === 'deleted' ? local.replace('BACKUP_STAGE=', 'rm data/references/selected.png\nBACKUP_STAGE=') : local);
  const result = spawnSync('/bin/sh', ['backup.sh'], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { PATH:process.env.PATH, NODE_PATH:path.resolve('node_modules'), BACKUP_KEEP:'1' },
  });
  const archives = fs.readdirSync(path.join(root, 'backups'));
  if (!['current', 'legacy', 'failed'].includes(mode)) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, mode === 'deleted' ? /references\/selected\.png/
      : mode === 'queued' ? /references\/missing\.png/ : /originals\/framed\.glb/);
    assert.deepEqual(archives, ['stlhub-20000101T000000Z.tar.gz']);
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  const archive = 'backups/' + archives.find(file => file.endsWith('.tar.gz'));
  execFileSync('sha256sum', ['-c', archive + '.sha256'], {cwd:root});
  execFileSync('tar', ['-C', 'restore', '-xzf', archive], {cwd:root});
  const restore = path.join(root, 'restore');
  const read = name => fs.readFileSync(path.join(restore, name), 'utf8');
  assert.equal(read('originals/legacy.glb'), 'legacy');
  assert.equal(fs.existsSync(path.join(restore, 'originals/orphan.glb')), false);
  assert.equal(fs.existsSync(path.join(restore, 'references/upload-temp.png')), false);
  const receipt = JSON.parse(read('reconcile.json'));
  assert.deepEqual(receipt.missing, mode === 'failed' ? ['references/missing.png'] : []);
  assert.deepEqual(receipt.unstable, []);
  if (mode === 'current') {
    const snapshot = new Database(path.join(restore,'app.db'), {readonly:true});
    const digest = snapshot.prepare("SELECT original_sha256 FROM generations WHERE id='framed'").pluck().get();
    snapshot.close();
    assert.equal(createHash('sha256').update(read('originals/framed.glb')).digest('hex'), digest);
    assert.equal(read('references/selected.png'), 'selected');
  }
}

for (const mode of ['current', 'legacy', 'wrong', 'missing', 'empty', 'queued', 'failed', 'deleted']) {
  test('backup preserves original edits or stops before rotation – ' + mode,
    {skip:process.platform !== 'linux'}, t => backup(t,mode));
}
