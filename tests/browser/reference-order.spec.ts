import { expect, test } from '@playwright/test';

const task = { id: 'draw', kind: 'generate', status: 'running' };
const project = { id: 'order', name: 'Fresh project', brief: 'Sea donkeys', model: 'auto' };
const snapshot = {
  project, tasks: [task], referenceSets: [], messages: [], generations: [], jobs: [], models: [], methods: [],
};
const progress = {
  tasks: [task],
  referenceSets: [{
    id: 'set', status: 'generating', brief: project.brief,
    candidates: ['a', 'b', 'c'].map(id => ({ id, model: 'provider/' + id, status: 'pending' })),
  }],
};

test('a restored URL cannot purchase images or erase a fresher snapshot', async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  let submitted = 0;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/generate')) {
      submitted++;
      return route.fulfill({ status: 202, json: { task } });
    }
    if (path.endsWith('/tasks')) return route.fulfill({ json: progress });
    if (path === '/api/projects/order' && route.request().method() === 'GET') {
      if (first) {
        first = false;
        await delayed;
        return route.fulfill({ json: { ...snapshot, project: { ...project, name: 'Stale project' }, tasks: [] } });
      }
      return route.fulfill({ json: snapshot });
    }
    return route.fulfill({ json: { project } });
  });
  await page.goto('/project/order?q=Sea%20donkeys&method=generated-image');
  try {
    await expect.poll(() => first).toBe(false);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('heading', { name: project.name })).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByRole('region', { name: 'Reference image choices' })).toBeVisible();
  await expect(page.getByRole('heading', { name: project.name })).toBeVisible();
  expect(submitted).toBe(0);
});

test('a slow task poll stays single and is cancelled when access is rechecked', async ({ page }) => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  // A Playwright-intercepted request may stay paused after the browser aborts it.
  // Observe the actual fetch signal rather than waiting for the network proxy.
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (String(input).endsWith('/tasks')) {
        init?.signal?.addEventListener('abort', () => { document.body.dataset.taskAborted = 'yes'; });
      }
      return original(input, init);
    };
  });
  let polls = 0;
  let revoked = false;
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/projects/order') {
      return revoked ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: snapshot });
    }
    if (path.endsWith('/tasks')) {
      polls++;
      await delayed;
      return route.fulfill({ json: progress });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/project/order');
  try {
    await expect.poll(() => polls).toBe(1);
    // Keep the response blocked across another two-second interval.
    await page.waitForTimeout(2300);
    expect(polls).toBe(1);
    revoked = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('body')).toHaveAttribute('data-task-aborted', 'yes');
    await expect(page.getByText('This model is unavailable.')).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByRole('heading', { name: project.name })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Reference image choices' })).toHaveCount(0);
});
