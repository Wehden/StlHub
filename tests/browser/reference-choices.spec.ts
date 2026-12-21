import {test,expect} from '@playwright/test';

test('compare previews, select one, and retain that choice after reload',async({page})=>{
  const set={id:'set',brief:'A sea donkey sculpture',status:'ready',selected_id:null as string|null,job_id:null as string|null,candidates:[
    {id:'a',model:'google/gemini-nano-banana-3',status:'ready',note:'First proposal'},
    {id:'b',model:'openai/gpt-5.4-image-2',status:'error',error:'Provider unavailable'},
    {id:'c',model:'google/gemini-3-pro-image',status:'ready',note:'Third proposal'},
  ]};
  let submissions=0;
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/projects/choices') return route.fulfill({json:{project:{id:'choices',name:'Sea Donkey comparison',brief:set.brief,model:'auto'},referenceSets:[set],messages:[],generations:[],jobs:[],tasks:[],models:[],methods:[]}});
    if(url.pathname.includes('/references/')) return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=','base64')});
    if(url.pathname.endsWith('/generate')) {
      expect(route.request().postDataJSON()).toEqual({method:'generated-image',candidateId:'c'});
      submissions++;
      set.selected_id='c';set.job_id='job';set.status='selected';
      return route.fulfill({status:202,json:{task:{id:'select',kind:'generate',status:'done'}}});
    }
    return route.fulfill({json:{}});
  });
  await page.goto('/project/choices');
  const comparison=page.getByRole('region',{name:'Reference image choices'});
  await expect(comparison.getByRole('img')).toHaveCount(2);
  await expect(comparison.getByText('Provider unavailable')).toBeVisible();
  await expect(comparison.getByRole('button',{name:/Build 3D from image/})).toHaveCount(2);
  const enlarge = comparison.getByRole('button',{name:'Enlarge image 3'});
  await enlarge.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog',{name:'Image preview'});
  await expect(dialog.getByRole('img')).toHaveAttribute('src',/references\/c$/);
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('img')).toHaveAttribute('src',/references\/a$/);
  await dialog.getByRole('button',{name:'Previous image'}).click();
  await expect(dialog.getByRole('img')).toHaveAttribute('src',/references\/c$/);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(enlarge).toBeFocused();
  expect(submissions).toBe(0);
  await comparison.getByRole('button',{name:'Build 3D from image 3'}).click();
  await comparison.getByText(/View references/).click();
  await expect(comparison.getByRole('button',{name:'Selected for 3D build'})).toBeDisabled();
  await page.reload();
  await comparison.getByText(/View references/).click();
  await expect(comparison.getByRole('button',{name:'Selected for 3D build'})).toBeDisabled();
  expect(submissions).toBe(1);
  await expect(page.getByRole('combobox',{name:'Image model',exact:true})).toHaveCount(0);
});

test('show partial results without reload and wait for explicit selection', async ({ page }) => {
  let phase = 0;
  let submissions = 0;
  const candidates = ['a', 'b', 'c'].map(id => ({ id, model: 'provider/' + id }));
  function progress() {
    const finished = phase >= 2;
    return {
      tasks: [{ id: 'images', kind: 'generate', status: finished ? 'done' : 'running' }],
      referenceSets: [{
        id: 'set', brief: 'An owl', status: finished ? 'ready' : 'generating',
        candidates: [
          { ...candidates[0], status: phase ? 'ready' : 'pending' },
          { ...candidates[1], status: phase ? 'error' : 'pending', error: phase ? 'Provider unavailable' : null },
          { ...candidates[2], status: finished ? 'ready' : 'pending' },
        ],
      }],
    };
  }
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/projects/progress') return route.fulfill({ json: {
      project: { id: 'progress', name: 'Owl', brief: 'An owl', model: 'auto' },
      messages: [], generations: [], jobs: [], models: [], methods: [],
      ...progress(), referenceSets: phase ? progress().referenceSets : [],
    } });
    if (path.endsWith('/tasks')) return route.fulfill({ json: progress() });
    if (path.includes('/references/')) return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=', 'base64'),
    });
    if (path.endsWith('/generate')) {
      submissions++;
      expect(route.request().postDataJSON()).toEqual({ method: 'generated-image', candidateId: 'a' });
      return route.fulfill({ status: 202, json: {} });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/project/progress');
  const choices = page.getByRole('region', { name: 'Reference image choices' });
  await expect(choices.getByText('Generating image…')).toHaveCount(3);
  phase = 1;
  await expect(choices.getByRole('img')).toHaveCount(1);
  await expect(choices.getByText('Provider unavailable')).toBeVisible();
  await expect(choices.getByText('Generating image…')).toHaveCount(1);
  const build = choices.getByRole('button', { name: /Build 3D from image/ }).first();
  await expect(build).toBeDisabled();
  phase = 2;
  await expect(choices.getByRole('img')).toHaveCount(2);
  await expect(build).toBeEnabled();
  expect(submissions).toBe(0);
  await build.click();
  await expect.poll(() => submissions).toBe(1);
});

test('older proposals stay accessible without paying for an unrelated brief', async ({ page }) => {
  const posts: unknown[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    if(req.url().includes('/references/')) return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')});
    if (req.method() === 'POST') {
      posts.push(req.postDataJSON());
      return route.fulfill({ json: {} });
    }
    if (req.url().includes('/references/')) return route.fulfill({ status: 404 });
    return route.fulfill({ json: {
      project: { id: 'prior', name: 'Prior images', model: 'auto', brief: 'Current birdhouse' },
      methods: [{value: 'generated-image', available: true}], tasks: [], messages: [], jobs: [], generations: [],
      referenceSets: [
        { id: 'latest', status: 'ready', brief: 'New attempt', candidates: [{ id: 'x', model: 'A', status: 'error', error: 'No result' }] },
        { id: 'used', status: 'selected', selected_id:'z', brief:'Old selection', candidates:[{id:'z',model:'C',status:'ready'}] },
        { id: 'old', status: 'ready', brief: 'Previous design', candidates: [{ id: 'y', model: 'B', status: 'ready' }] },
      ],
    } });
  });
  await page.goto('/project/prior');
  const reroll = page.getByRole('button', {name: 'Generate 3 more paid images'});
  await expect(page.getByText(/Current brief · Current birdhouse/)).toBeVisible();
  const history = page.getByLabel('Recent proposals');
  await history.focus();
  await history.selectOption('used');
  await expect(history).toBeFocused();
  await expect(page.getByText(/Earlier images · View references/)).toBeVisible();
  await history.selectOption('old');
  await expect(history).toBeFocused();
  await expect(page.getByText('Previous design')).toBeVisible();
  await expect(reroll).toHaveCount(0);
  await expect(page.getByRole('button', {name:/Build 3D from image/})).toBeEnabled();
  await page.getByLabel('Recent proposals').selectOption('latest');
  await reroll.click();
  await expect.poll(() => posts).toEqual([{method: 'generated-image', message: 'Current birdhouse', model: 'auto'}]);
});

test('a chat suggestion requires a separate paid action for the displayed draft', async ({page}) => {
  const posts: unknown[] = [];
  await page.route('**/api/**', route => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    }
    return route.fulfill({json:{
      project:{id:'draft',name:'Draft',model:'auto',brief:'A jar'}, messages:[],generations:[],jobs:[],
      tasks:[{id:'chat',kind:'chat',status:'done',result:JSON.stringify({proposedBrief:'A jar with two donkeys'})}],
      methods:[{value:'generated-image',available:true}],
    }});
  });
  await page.goto('/project/draft');
  const draft = page.getByRole('region',{name:'Review image brief'});
  await expect(draft.getByText('A jar with two donkeys')).toBeVisible();
  expect(posts).toEqual([]);
  await draft.getByRole('button',{name:'Generate 3 paid images'}).click();
  await expect.poll(()=>posts).toEqual([{method:'generated-image',message:'A jar with two donkeys',draftTaskId:'chat',model:'auto'}]);
});

test('a queued selection from an older set stays identifiable on reload', async ({page}) => {
  let posts = 0;
  const task = { id: 'choose', kind: 'generate', status: 'queued', candidateId: 'b', created_at: Date.now() - 180000 };
  const current = {
    project: {id:'queued', name:'Selection', model:'auto', brief:'New subject'},
    methods: [{value:'generated-image', available:true}], tasks: [task], jobs: [], generations: [], messages: [],
    referenceSets: [
      {id:'new', brief:'New subject', status:'ready', candidates:[{id:'x',model:'X',status:'ready'}]},
      {id:'prior', brief:'Old subject', status:'ready', candidates:[{id:'a',model:'A',status:'ready'}, {id:'b',model:'B',status:'ready'}]},
    ],
  };
  await page.route('**/api/**', route => {
    if (route.request().method() === 'POST') posts++;
    if (route.request().url().includes('/references/')) return route.fulfill({ status: 404 });
    return route.fulfill({json:current});
  });
  await page.goto('/project/queued');
  for (let visit=0; visit<2; visit++) {
    if (visit) await page.reload();
    const choices = page.getByRole('region', {name:'Reference image choices'});
    await expect(choices.getByText(/Image 2 · Selection queued.*Elapsed 3m/)).toBeVisible();
    await expect(choices.getByRole('img',{name:'Selected image 2 from B'})).toHaveAttribute('src', '/api/projects/queued/references/b');
    await expect(choices.getByRole('button',{name:/Build 3D from image/})).toHaveCount(0);
  }
  expect(posts).toBe(0);
});

test('a dismissed draft stays dismissed on reload and regeneration names the actual brief', async ({page}) => {
  const snapshot = {
    project:{id:'discard', name:'Fresh', model:'auto',brief:'Current brief text'}, messages:[],generations:[],jobs:[],
    tasks:[{id:'suggestion',kind:'chat',status:'done',result:JSON.stringify({proposedBrief:'Outdated offer'})}],
    methods:[{value:'generated-image', available:true}],
    referenceSets:[{id:'set',status:'selected',selected_id:'a',brief:'Current brief text',candidates:[{id:'a',model:'A',status:'ready'}]}],
  };
  await page.route('**/api/**', route => route.request().url().includes('/references/') ?
    route.fulfill({ status:404 }) : route.fulfill({json:snapshot}));
  await page.goto('/project/discard');
  await page.getByRole('button',{name:'Dismiss'}).click();
  await page.reload();
  const section = page.getByRole('region',{name:'Reference image choices'});
  await expect(section.getByRole('button',{name:'Generate 3 more paid images'})).toHaveCount(0);
  await section.getByText(/View references/).press('Enter');
  await expect(section.getByText('Current brief text', {exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Generate 3 more paid images'})).toBeEnabled();
  await expect(page.getByRole('region',{name:'Review image brief'})).toHaveCount(0);
});
