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
  await expect(comparison.getByRole('button',{name:'Build this image'})).toHaveCount(2);
  await comparison.getByRole('article').filter({hasText:'google/gemini-3-pro-image'}).getByRole('button').click();
  await expect(comparison.getByRole('button',{name:'Selected for 3D build'})).toBeDisabled();
  await page.reload();
  await expect(comparison.getByRole('button',{name:'Selected for 3D build'})).toBeDisabled();
  expect(submissions).toBe(1);
  await expect(page.getByRole('combobox',{name:'Image model',exact:true})).toHaveCount(0);
});
