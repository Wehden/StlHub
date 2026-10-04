// IPC barrier makes all workers import the real application DB module together.
process.once('message', () => {
  try {
    const { db } = require('../../.test-build/lib/db');
    if (db.pragma('journal_mode', { simple: true }) !== 'wal') throw new Error('not WAL');
    if (db.pragma('foreign_keys', { simple: true }) !== 1) throw new Error('foreign keys disabled');
    db.prepare('SELECT * FROM design_runs LIMIT 1').all();
    db.close();
    process.disconnect();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
});
process.send('ready');
