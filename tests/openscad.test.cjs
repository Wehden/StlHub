const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openscad-test-'));
const binary = path.join(dir, 'renderer');
process.env.STORAGE_ROOT = dir;
process.env.OPENSCAD_BIN = binary;
process.env.OPENSCAD_TIMEOUT_MS = '1000';
process.env.OPENSCAD_STL_TIMEOUT_MS = '2000';
fs.writeFileSync(binary, `#!${process.execPath}
const fs=require('fs');
const args=process.argv.slice(2);
if(args[0]==='--version'){process.stderr.write('fake OpenSCAD');process.exit(process.env.RENDER_TEST_MODE==='bad-version'?1:0);}
const target=args[args.indexOf('-o')+1];
if(process.env.RENDER_TEST_MODE==='slow'){fs.writeFileSync(target,'partial');process.on('SIGTERM',()=>{});setTimeout(()=>{},10000);return;}
if(process.env.RENDER_TEST_MODE==='solid-slow' && target.endsWith('.stl')){setTimeout(()=>fs.writeFileSync(target,'solid cube'),1200);return;}
if(target.endsWith('.png')) {
 if(process.env.RENDER_TEST_MODE==='no-display'){process.stderr.write('Cannot open display');process.exit(1);}
 fs.writeFileSync(target,process.env.RENDER_TEST_MODE==='bad-png'?'broken':Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(40)]));
} else fs.writeFileSync(target,'solid cube');
`, {mode:0o755});
const storage = require('../.test-build/lib/storage');
storage.ensureStorageDirs();
const renderer = require('../.test-build/lib/openscad');
after(() => fs.rmSync(dir, {recursive:true,force:true}));

test('render failures preserve successful STL and reject invalid or missing previews', async () => {
 for (const mode of ['no-display', 'bad-png']) {
  process.env.RENDER_TEST_MODE=mode;
  const result=await renderer.renderScad(mode,'cube(1);');
  assert.equal(result.stlOk,true); assert.equal(result.thumbnailOk,false); assert.equal(result.error,null);
  assert.ok(fs.existsSync(storage.stlPath(mode)));
 }
 delete process.env.RENDER_TEST_MODE;
 assert.equal((await renderer.renderScad('good','cube(1);')).thumbnailOk,true);
 assert.equal(await renderer.renderStlThumbnail('good'),true);
 assert.equal(fs.existsSync(path.join(storage.SCAD_DIR,'good.preview.scad')),false);
});

test('renderer timeout leaves event loop responsive and health rejects nonzero version exit', async () => {
 process.env.RENDER_TEST_MODE='slow';
 let responsive=false;
 const timer=setTimeout(()=>{responsive=true;},20);
 const result=await renderer.renderScad('slow','cube(1);');
 clearTimeout(timer);
 assert.equal(responsive,true); assert.equal(result.stlOk,false); assert.match(result.error,/2-second render budget/);
 assert.equal(fs.existsSync(storage.stlPath('slow')),false);
 process.env.RENDER_TEST_MODE='bad-version';
 assert.equal(await renderer.openscadVersion(),null);
 delete process.env.RENDER_TEST_MODE;
});

test('preview health starts pending, renders a PNG, and serves the cached result synchronously', async () => {
 assert.equal(renderer.previewStatus().ok,false);
 const deadline=Date.now()+5000;
 while(!renderer.previewStatus().ok && Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
 assert.equal(renderer.previewStatus().ok,true);
 process.env.RENDER_TEST_MODE='no-display';
 assert.equal(renderer.previewStatus().ok,true);
 delete process.env.RENDER_TEST_MODE;
});

 test('STL compilation has a longer budget than preview rendering', async()=>{
 process.env.RENDER_TEST_MODE='solid-slow';
 const result=await renderer.renderScad('long-solid','cube(1);');
 assert.equal(result.stlOk,true);assert.equal(result.thumbnailOk,true);
 delete process.env.RENDER_TEST_MODE;
 });
