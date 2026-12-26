// Each child loads its own synchronous SQLite connection before the barrier.
const fs = require('node:fs');
const path = require('node:path');
const { db } = require('../../.test-build/lib/db');
const q = require('../../.test-build/lib/queries');
const { STL_DIR } = require('../../.test-build/lib/storage');
const { saveMeshPreview } = require('../../.test-build/lib/meshOperations');
const [project, preview, mode, owner] = process.argv.slice(2);

require('../../.test-build/lib/openscad').renderStlThumbnail = async () => {
  if (db.inTransaction) throw Error('Rendering under writer lock');
  if (mode === 'afterCommit') process.exit(72);
  fs.appendFileSync(path.join(process.env.STORAGE_ROOT, 'renders'), '1');
  return false;
};

// Stop at the actual file/SQLite boundary, including a hard exit with no finally.
const add = q.addGeneration;
q.addGeneration = (...args) => {
  if (mode === 'crash') {
    if (!fs.existsSync(path.join(STL_DIR, args[5] + '.stl'))) throw Error('No published file');
    process.exit(71);
  }
  const row = add(...args);
  if (mode === 'race') {
    // Old code commits the child before marking the preview saved. Overlap
    // those reads by holding this process just before the marker is written.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  return row;
};
process.once('message', async () => {
  try {
    const saved = await saveMeshPreview(project, preview, true, owner);
    process.send(saved.id);
  } finally {
    db.close();
    process.disconnect();
  }
});
process.send('ready');
