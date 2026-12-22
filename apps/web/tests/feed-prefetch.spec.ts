import { expect, test } from '@playwright/test';

test('timeline loads before the bottom, retries the same page and keeps a dismissed deep link closed', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const media = [{id: '00000000-0000-4000-8000-000000000001', media_type: 'image/jpeg', width: 360, height: 360}];
  const posts = Array.from({length: 24}, (_, i) => ({
    id: `post-${i}`, title: `动态 ${i}`, provider: 'instagram', cursor: `cursor-${i}`, media,
  }));
  const cursors: string[] = [];
  await page.route('**/api/v1/**', route => {
    const {pathname, searchParams} = new URL(route.request().url());
    if (pathname === '/api/v1/timeline') {
      const cursor = searchParams.get('cursor');
      if (!cursor) return route.fulfill({json: posts});
      cursors.push(cursor);
      if (cursors.length === 1) return route.fulfill({status: 400});
      // A repeated end cursor must not trigger another round of automatic loading.
      return route.fulfill({json: [{...posts[0], id: 'next', title: '下一页动态'}, ...posts.slice(1)]});
    }
    if (pathname === '/api/v1/timeline/post-0') return route.fulfill({json: posts[0]});
    if (pathname.startsWith('/api/v1/media/')) return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360"/>',
    });
    return route.fulfill({json: {enabled: false, people: [], faces: []}});
  });
  const path = '/timeline?provider=instagram&event_type=post';
  await page.goto(`${path}&event=post-0`);
  await page.getByRole('button', {name: '关闭动态详情'}).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByText('继续下滑加载更多')).toBeAttached();
  expect(cursors).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight * 2.5));
  const retry = page.getByRole('button', {name: '重试加载'});
  await expect(retry).toBeAttached();
  expect(await retry.evaluate(button => button.getBoundingClientRect().top - innerHeight)).toBeGreaterThan(844);
  await retry.click();
  await expect(page.locator('article').getByText('下一页动态')).toBeAttached();
  await expect(page.getByText('继续下滑加载更多')).toHaveCount(0);
  await expect(page.getByRole('dialog', {name: '动态详情'})).toHaveCount(0);
  expect(cursors).toEqual(['cursor-23', 'cursor-23']);
});
