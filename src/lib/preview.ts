import fs from 'node:fs/promises';
import { renameSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SCAD_DIR, scadPath, previewPath } from './storage';
import { splitColorPreview, type Rgba } from './colorPreview';
import { getGeneration } from './queries';

const exec = promisify(execFile);
export type ColorPreview = { parts: { color: Rgba; stl: string }[] };
const pending = new Map<string, Promise<ColorPreview>>();
// Serialize expensive exports without blocking Next's event loop.
let queue: Promise<unknown> = Promise.resolve();

async function buildPreview(id: string): Promise<ColorPreview> {
  const directory = await fs.mkdtemp(path.join(SCAD_DIR, '.preview-'));
  const deadline = Date.now() + 120_000;
  async function render(input: string, output: string, binary = false) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('Color preview timed out');
    await exec(/*turbopackIgnore: true*/ process.env.OPENSCAD_BIN ?? 'openscad',
      ['-o', output, ...(binary ? ['--export-format=binstl'] : []), input],
      { timeout: Math.min(timeout, Number(process.env.OPENSCAD_TIMEOUT_MS ?? 30_000)), maxBuffer: 1024 * 1024 });
  }
  try {
    const csg = path.join(directory, 'model.csg');
    await render(scadPath(id), csg);
    const groups = splitColorPreview(await fs.readFile(csg, 'utf8'));
    const parts: ColorPreview['parts'] = [];
    for (const [index, group] of groups.entries()) {
      const input = path.join(directory, `${index}.scad`);
      const output = path.join(directory, `${index}.stl`);
      await fs.writeFile(input, group.scad);
      await render(input, output, true);
      const data = await fs.readFile(output);
      if (data.length < 84 || data.length !== 84 + data.readUInt32LE(80) * 50 || !data.readUInt32LE(80)) {
        throw new Error('Invalid preview mesh');
      }
      parts.push({ color: group.color, stl: data.toString('base64') });
    }
    if (!parts.length) throw new Error('Empty color preview');
    const preview = { parts };
    const temporary = path.join(directory, 'preview.json');
    await fs.writeFile(temporary, JSON.stringify(preview));
    // DELETE may have removed this generation while OpenSCAD was running.
    // The app uses one process/replica: keep the check and atomic rename in
    // the same event-loop turn so deletion cannot interleave between them.
    if (!getGeneration(id)) throw new Error('Generation deleted during color preview');
    renameSync(temporary, previewPath(id));
    return preview;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export async function getColorPreview(id: string): Promise<ColorPreview> {
  try { return JSON.parse(await fs.readFile(previewPath(id), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const existing = pending.get(id);
  if (existing) return existing;
  const work = queue.then(() => buildPreview(id));
  pending.set(id, work);
  queue = work.catch(() => {});
  try { return await work; }
  finally { pending.delete(id); }
}
