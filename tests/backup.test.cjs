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
  for (const directory of ['data/originals', 'data/references', 'data/stl', 'backups', 'restore']) {
    fs.mkdirSync(path.join(root, directory), {recursive:true});
  }
  function write(name, value) { fs.writeFileSync(path.join(root, name), value); }
  const db = new Database(path.join(root, 'data/app.db'));
  db.exec('CREATE TABLE generations (id TEXT PRIMARY KEY, has_stl INTEGER, has_thumbnail INTEGER, raw_available INTEGER)');
  db.exec("INSERT INTO generations VALUES ('legacy',0,0,1)");
  db.exec("INSERT INTO generations VALUES ('source',1,0,0)");
  write('data/stl/source.stl', mode === 'stl-source' ? 'damaged' : 'input');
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
  if (mode.startsWith('stl-')) {
    db.exec(`
      ALTER TABLE generations ADD COLUMN operation_report TEXT;
      ALTER TABLE generations ADD COLUMN parent_generation_id TEXT;
      ALTER TABLE generations ADD COLUMN engineering_review TEXT;
      CREATE TABLE mesh_saves(generation_id TEXT UNIQUE, committed INTEGER);
      INSERT INTO mesh_saves VALUES ('child',1), ('pending',0);
    `);
    const hash = text => createHash('sha256').update(text).digest('hex');
    db.prepare(`INSERT INTO generations (id,has_stl,has_thumbnail,parent_generation_id,operation_report,engineering_review)
      VALUES ('child',1,0,'source',?,?)`).run(
        JSON.stringify({operation:'cavities', cavities:{source_sha256:hash('input'),result_sha256:hash('saved')}}),
        JSON.stringify({generationId:'child', facts:{sha256:hash(mode === 'stl-review' ? 'wrong' : 'saved')}}));
    if (mode === 'stl-receipt') db.exec("DELETE FROM generations WHERE id = 'child'");
    write('data/stl/pending.stl', 'not committed');
    if (mode !== 'stl-missing') write('data/stl/child.stl', mode === 'stl-empty' ? '' : mode === 'stl-corrupt' ? 'wrong' : 'saved');
  }
  db.close();
  write('backups/stlhub-20000101T000000Z.tar.gz', 'last known good');
  // Simulate the original being finalized just before the snapshot.
  const local = script.replaceAll('/data', './data').replaceAll('/backups', './backups')
    .replace('/tmp/stlhub-backup.', './stlhub-backup.')
    .replace('BACKUP_DB=', mode === 'current' ? 'printf current >data/originals/framed.glb\nBACKUP_DB=' : 'BACKUP_DB=');
  const unstable = local.replace('const after = fs.statSync(live);',
    "if (live.endsWith('child.stl')) fs.appendFileSync(live, 'x'); const after = fs.statSync(live);");
  write('backup.sh', mode === 'stl-unstable' ? unstable : mode === 'deleted' ? local.replace('BACKUP_STAGE=', 'rm data/references/selected.png\nBACKUP_STAGE=') : local);
  const result = spawnSync('/bin/sh', ['backup.sh'], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: { PATH:process.env.PATH, NODE_PATH:path.resolve('node_modules'), BACKUP_KEEP:'1' },
  });
  const archives = fs.readdirSync(path.join(root, 'backups'));
  if (!['current', 'legacy', 'failed', 'stl-current'].includes(mode)) {
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, mode === 'stl-source' ? /source\.stl/
      : mode.startsWith('stl-') ? /child\.stl/ : mode === 'deleted' ? /references\/selected\.png/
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
  const metadata = JSON.parse(read('manifest.json'));
  assert.equal(metadata.node, null);
  assert.equal(metadata.imageDigest, null);
  assert.equal(metadata.databaseSha256,
    createHash('sha256').update(fs.readFileSync(path.join(restore,'app.db'))).digest('hex'));
  assert.equal(read('stl/source.stl'), 'input');
  if (mode === 'stl-current') {
    assert.equal(read('stl/child.stl'), 'saved');
    assert.equal(fs.existsSync(path.join(restore, 'stl/pending.stl')), false);
    const restored = new Database(path.join(restore,'app.db'), {readonly:true});
    assert.equal(restored.prepare('SELECT generation_id FROM mesh_saves WHERE committed = 1').pluck().get(), 'child');
    restored.close();
  }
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

for (const mode of ['current', 'legacy', 'wrong', 'missing', 'empty', 'queued', 'failed', 'deleted',
  'stl-current', 'stl-missing', 'stl-empty', 'stl-corrupt', 'stl-source', 'stl-review', 'stl-unstable', 'stl-receipt']) {
  test('backup preserves original edits or stops before rotation – ' + mode,
    {skip:process.platform !== 'linux'}, t => backup(t,mode));
}
