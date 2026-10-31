// Keep the test-worker limit identical on POSIX and Windows npm shells.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const workers = process.env.STLHUB_NODE_TEST_WORKERS ?? '2';
if (!['1', '2'].includes(workers)) {
  console.error('STLHUB_NODE_TEST_WORKERS must be 1 or 2');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const files = fs.readdirSync(path.join(root, 'tests'))
  .filter(name => /\.test\.(cjs|mjs)$/.test(name))
  .sort().map(name => path.join('tests', name));
if (files.length === 0) {
  console.error('No Node test files found');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${workers}`, ...files],
  { cwd: root, stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
