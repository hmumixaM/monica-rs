import {expect, test, type Page} from '@playwright/test';
import type {FeedMedia} from '../components/feed/types';

const ids = [1, 2, 3].map(n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const event = {
  id: '00000000-0000-4000-8000-000000000004', provider: 'instagram',
  profile_name: '一个名字很长的朋友 Long profile name', title: 'Instagram 动态',
  summary: '这些照片后面是正文，滚动时不应该叠在图片上。', occurred_at: '2026-11-15T08:30:00Z', cursor: 'end',
  media: ids.map((id, i) => ({id, media_type: 'image/jpeg', width: i === 1 ? 1200 : 600, height: i === 1 ? 600 : 1200, ready: true})),
  event_metadata: {event_type: 'story', locations: [], mentions: []},
};

async function feed(page: Page, media: FeedMedia[] = event.media, item = event) {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/timeline') return route.fulfill({json: [{...item, media}]});
    if (path === `/api/v1/timeline/${event.id}`) return route.fulfill({json: {...item, media, content: {caption: item.summary}}});
    if (path.startsWith('/api/v1/media/')) {
      const i = ids.indexOf(path.split('/').at(-1)!);
      if (i < 0) return route.fulfill({status: 404});
      const image = event.media[i];
      return route.fulfill({contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${image.width}" height="${image.height}"><rect width="100%" height="100%" fill="#b0c6d5"/></svg>`});
    }
    return route.fulfill({json: {enabled: false, people: [], faces: []}});
  });
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.goto('/timeline');
}

test('only tapping the video cover starts inline playback, even when a post has a source link', async ({page}) => {
  const item = {...event, shared_link: {url: 'https://example.org/video', title: '视频来源', kind: 'video'},
    interactions: [{id: 'reply', interaction_type: 'comment', media: [{id: ids[1], media_type: 'video/mp4'}]}]};
  await page.addInitScript(() => {
    // Count playback requests independently of codec support in the test browser.
    HTMLMediaElement.prototype.play = async function() { this.dataset.started = 'yes'; };
  });
  await feed(page, [{...event.media[0], media_type: 'video/mp4', thumbnail_id: ids[1]}, event.media[2]], item);
  const thumb = page.locator('article [data-thumb]');
  await expect(thumb).toContainText('1 图 · 1 视频');
  await thumb.click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  const video = dialog.getByLabel('动态视频 1');
  await expect(video).toHaveAttribute('src', '/api/v1/media/' + ids[0]);
  await expect(video).toHaveAttribute('data-started', 'yes');
  expect(await video.evaluate(v => v.playsInline && v.controls && !v.closest('a'))).toBe(true);
  await expect(dialog.getByLabel('评论视频 1')).toHaveAttribute('playsinline', '');
  await expect(dialog.locator('a video')).toHaveCount(0);
  await expect(dialog.getByRole('link', {name: '查看原图 2'})).toBeVisible();
  await expect(dialog.getByRole('link', {name: /视频来源/})).toHaveAttribute('href', item.shared_link.url);
  await dialog.getByRole('button', {name: '关闭动态详情'}).click();
  await page.locator('article').getByText(event.summary).click();
  await expect(video).toBeVisible();
  await expect(video).not.toHaveAttribute('data-started', 'yes');
});

test('mobile detail dismisses on a deliberate pull from the top or the bottom action', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await feed(page);
  const thumb = page.locator('article [data-thumb]');
  await expect(thumb).toContainText('3 张');
  await thumb.click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  await expect(dialog.locator('figcaption')).toHaveText(['1 / 3', '2 / 3', '3 / 3']);
  const pull = (distance: number) => dialog.getByAltText('动态照片 1').evaluate((image, dy) => {
    const start = {clientX: 100, clientY: 190};
    image.dispatchEvent(Object.assign(new Event('touchstart', {bubbles: true}), {touches: [start]}));
    image.dispatchEvent(Object.assign(new Event('touchend', {bubbles: true}), {
      touches: [], changedTouches: [{...start, clientY: start.clientY + dy}],
    }));
  }, distance);
  await pull(20);
  await expect(dialog).toBeVisible();
  await dialog.evaluate(d => { d.scrollTop = d.scrollHeight; });
  await pull(140);
  const dismiss = dialog.getByRole('button', {name: '收起动态'});
  await expect(dismiss).toBeInViewport();
  await dismiss.click();
  await expect(dialog).toHaveCount(0);
  await thumb.click();
  await pull(140);
  await expect(dialog).toHaveCount(0);
});

test('source slots remain visible and a failed thumbnail falls back to its registered original', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await feed(page, [{media_type: 'image', ready: false}, {...event.media[0], thumbnail_id: '00000000-0000-4000-8000-999999999999'}]);
  await expect(page.locator('article [data-thumb]')).toContainText('暂时无法读取');
  await page.locator('article [data-thumb]').click();
  const image = page.getByRole('dialog', {name: '动态详情'}).getByAltText('动态照片 2');
  await expect(image).toHaveAttribute('src', `/api/v1/media/${ids[0]}`);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(await page.getByRole('group', {name: '动态来源'}).getByRole('button').evaluateAll(buttons =>
    buttons.every(button => button.getBoundingClientRect().height >= 44))).toBeTruthy();
});

test('detail preserves missing and failed slots in their original order alongside real photos', async ({page}) => {
  await feed(page, [{media_type: 'image', ready: false}, {id: '00000000-0000-4000-8000-999999999999', media_type: 'image', ready: true}, ...event.media]);
  await page.locator('article [data-thumb]').click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  await expect(dialog.getByAltText(/^动态照片/)).toHaveCount(3);
  await expect(dialog.getByText('动态照片 1 · 暂时无法读取', {exact: true})).toBeVisible();
  await expect(dialog.getByText('动态照片 2 · 暂时无法读取', {exact: true})).toBeVisible();
  await expect(dialog.getByText(/已从图片列表隐藏/)).toHaveCount(0);
  await expect(dialog.getByAltText('动态照片 3')).toHaveAttribute('src', `/api/v1/media/${ids[0]}`);
});

test('mobile photos and text never overlap and the close button stays reachable', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({width: 390, height: 844});
  await feed(page);
  await page.locator('article [data-thumb]').click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  const photos = dialog.getByAltText(/^动态照片/);
  await expect(photos).toHaveCount(3);
  await expect.poll(() => photos.evaluateAll(images => images.every(img => (img as HTMLImageElement).naturalWidth > 0))).toBeTruthy();
  expect(await dialog.evaluate(d => d.scrollTop)).toBe(0);
  await expect(dialog.getByRole('button', {name: '关闭动态详情'})).toBeInViewport();
  for (const [width, height] of [[390, 844], [320, 568], [667, 375]]) {
    await page.setViewportSize({width, height});
    const layout = await dialog.evaluate(d => {
      const rect = (e: Element) => {const r = e.getBoundingClientRect(); return {x: r.x, right: r.right, y: r.y, bottom: r.bottom};};
      return {dialog: rect(d), header: rect(d.querySelector('header')!), images: [...d.querySelectorAll('img')].map(rect), body: rect(d.querySelector('[data-post-body]')!), overflow: d.scrollWidth - d.clientWidth};
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.header.bottom).toBeLessThanOrEqual(layout.images[0].y);
    for (const [i, image] of layout.images.entries()) {
      expect(image.x).toBeGreaterThanOrEqual(layout.dialog.x);
      expect(image.right).toBeLessThanOrEqual(layout.dialog.right);
      if (i) expect(image.y).toBeGreaterThanOrEqual(layout.images[i - 1].bottom);
    }
    expect(layout.body.y).toBeGreaterThanOrEqual(layout.images.at(-1)!.bottom);
    await dialog.evaluate(d => {d.scrollTop = d.scrollHeight;});
    await expect(dialog.getByRole('button', {name: '关闭动态详情'})).toBeInViewport();
    await dialog.evaluate(d => {d.scrollTop = 0;});
  }
  await dialog.getByRole('button', {name: '关闭动态详情'}).click();
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({width: 1440, height: 1000});
  await page.locator('article [data-thumb]').click();
  const desktop = await dialog.evaluate(d => {
    const photo = d.querySelector('img')!.getBoundingClientRect();
    const text = d.querySelector('[data-post-body]')!.getBoundingClientRect();
    return {photoRight: photo.right, textLeft: text.left};
  });
  expect(desktop.textLeft).toBeGreaterThanOrEqual(desktop.photoRight);
  expect(errors).toEqual([]);
});

test('photo details keep a usable viewport while the original loads and the mobile viewport changes', async ({page}) => {
  const profile = {id: ids[2], profile_type: 'person', display_name: '照片布局测试', fields: [], identities: []};
  const photo = {media_id: ids[0], occurred_at: event.occurred_at, width: null, height: null, score: 0.9,
    pending: true, confirmed: false, sources: [],
    faces: [{id: ids[1], media_id: ids[0], box: [0.2, 0.1, 0.3, 0.3], status: 'pending', score: 0.9, profile_id: profile.id, name: profile.display_name}]};
  let release!: () => void;
  const original = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/api/v1/profiles/${profile.id}/summary`) return route.fulfill({json: {profile, overview: {}, has_posts: false}});
    if (path === `/api/v1/profiles/${profile.id}`) return route.fulfill({json: profile});
    if (path.endsWith('/photos') || path.endsWith('/photos/status')) return route.fulfill({json: {items: [photo], next_cursor: null, counts: {all: 1, pending: 1, confirmed: 0}, revision: 'one'}});
    if (path.startsWith('/api/v1/media/')) {
      if (path === `/api/v1/media/${ids[0]}`) await original;
      return route.fulfill({contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1200"><rect width="100%" height="100%" fill="#b0c6d5"/></svg>'});
    }
    return route.fulfill({json: {enabled: false, people: [], readings: []}});
  });
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.setViewportSize({width: 390, height: 844});
  try {
    await page.goto(`/profiles/${profile.id}?tab=photos`);
    await page.getByRole('button', {name: /^查看人脸/}).click();
    const dialog = page.getByRole('dialog', {name: '照片详情', exact: true});
    await expect(dialog).toBeVisible();
    expect((await dialog.boundingBox())!.height).toBeGreaterThan(844 * 0.65);
    release();
    await expect.poll(() => dialog.getByAltText('完整照片').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    for (const height of [650, 844]) {
      await page.setViewportSize({width: 390, height});
      expect((await dialog.boundingBox())!.height).toBeGreaterThan(height * 0.65);
      await expect(dialog.getByAltText('完整照片')).toBeInViewport();
      await dialog.getByRole('heading', {name: '照片来源'}).scrollIntoViewIfNeeded();
      await expect(dialog.getByRole('button', {name: '关闭', exact: true})).toBeInViewport();
    }
    await dialog.getByRole('button', {name: '关闭', exact: true}).click();
    await expect(dialog).toHaveCount(0);
  } finally { release(); }
});

test('a shared video keeps its cover label and opens the original video link', async ({page}) => {
  const shared = {url: 'https://www.xiaohongshu.com/explore/synthetic-video', title: 'Source video title', kind: 'video'};
  const media: FeedMedia[] = [{...event.media[0], source_media_type: 'video', source_kind: 'wechat_video_share'}];
  const item = {...event, provider: 'wechat', shared_link: shared, media, event_metadata: {event_type: 'post', locations: [], mentions: []}};
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/timeline') return route.fulfill({json: [item]});
    if (path === '/api/v1/timeline/'+event.id) return route.fulfill({json: {...item, content: {shared_link: shared}}});
    if (path.startsWith('/api/v1/media/')) return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="360" height="270"><rect width="360" height="270" fill="gray"/></svg>'});
    return route.fulfill({json: {enabled:false,people:[],faces:[]}});
  });
  await page.goto('/timeline');
  await expect(page.locator('article')).toContainText('视频分享 · 朋友圈');
  await expect(page.locator('article')).toContainText('视频封面');
  await page.locator('article [data-thumb]').click();
  const dialog=page.getByRole('dialog',{name:'动态详情'});
  await expect(dialog.getByRole('link',{name:/Source video title/})).toHaveAttribute('href',shared.url);
  await expect(dialog).toContainText('视频封面');
  await expect(dialog.locator('video')).toHaveCount(0);
  await expect(dialog.locator('figure a')).toHaveCount(0);
  media[0] = {media_type:'image',source_media_type:'video',source_kind:'wechat_video_share',ready:false};
  await page.reload();
  await expect(page.locator('article')).toContainText('视频封面 · 暂时无法读取');
});

test('Next-style reading lists one paragraph for each actual image, including pending images', async ({page}) => {
  await feed(page);
  await page.route(`**/api/v1/timeline/${event.id}`, route => route.fulfill({json: {
    ...event, content: {caption: event.summary},
    media_reading: {summary: '旧的整条摘要不应冒充第一张图片识别', items: [
      {index: 1, media_id: ids[0], kind: 'photo', status: 'pending'},
      {index: 2, media_id: ids[1], kind: 'photo', status: 'pending'},
      {index: 3, media_id: ids[2], kind: 'photo', status: 'complete', description: '两只青花茶壶', text: '菜单\n茶 25'},
    ]},
  }}));
  await page.locator('article [data-thumb]').click();
  const dialog=page.getByRole('dialog',{name:'动态详情'});
  const figures=dialog.locator('figure');
  await expect(figures).toHaveCount(3);
  const first=dialog.getByRole('region',{name:'图片 1 识别'});
  const third=dialog.getByRole('region',{name:'图片 3 识别'});
  await expect(first).toContainText('这张图片尚未完成识别');
  await expect(first).not.toContainText('茶壶');
  await expect(third).toContainText('图片 3 · 图片识别');
  await expect(third).toContainText('两只青花茶壶');
  await expect(third).toContainText('菜单\n茶 25');
  await expect(first).not.toContainText('旧的整条摘要');
  await expect(dialog.getByText('旧的整条摘要不应冒充第一张图片识别')).toBeVisible();
});

test('Moments details fill the media pane for photos and genuine Channels covers', async ({page}) => {
  const item = {...event, provider: 'wechat', event_metadata: {...event.event_metadata, event_type: 'post'}};
  await page.setViewportSize({width: 1440, height: 1000});
  await feed(page, [{...event.media[0], live_media_id: ids[1]},
    {...event.media[2], source_kind: 'wechat_channels', source_media_type: 'video'}], item);
  await page.locator('article [data-thumb]').click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  await expect(dialog.locator('figure')).toHaveCount(2);
  for (const alt of ['动态照片 1', '视频缩略图']) {
    const image = dialog.getByAltText(alt);
    expect((await image.boundingBox())!.width).toBeGreaterThan(500);
    expect((await image.boundingBox())!.height).toBeGreaterThan(600);
  }
  await dialog.getByRole('button', {name: '播放实况'}).click();
  await expect(dialog.getByLabel('实况照片 1')).toHaveAttribute('src', `/api/v1/media/${ids[1]}`);
  await dialog.getByRole('button', {name: '查看静态图'}).click();
  await expect(dialog.getByAltText('动态照片 1')).toBeVisible();
});

test('reopening an edited post uses the new video cover and refreshes its detail', async ({page}) => {
  await feed(page, [event.media[0]], {...event, provider: 'manual'});
  const thumb = page.locator('article [data-thumb]');
  await expect(thumb).toContainText('单图');
  await thumb.click();
  const dialog = page.getByRole('dialog', {name: '动态详情'});
  await expect(dialog.locator('[data-post-body]')).toHaveText(event.summary);
  await dialog.getByRole('button', {name: '关闭动态详情'}).click();

  const updated = {...event, provider: 'manual', summary: '新视频', media: [{id: ids[1], media_type: 'video/mp4'}]};
  await page.route('**/api/v1/timeline**', route => route.fulfill({json:
    new URL(route.request().url()).pathname.endsWith('/timeline') ? [updated] : {...updated, content: {caption: '更新后的正文'}},
  }));
  await page.getByRole('group', {name: '动态来源'}).getByRole('button', {name: '活动'}).click();
  await page.getByRole('button', {name: /^播放视频/}).click();
  await expect(dialog.getByLabel('动态视频 1')).toHaveAttribute('src', '/api/v1/media/' + ids[1]);
  await expect(dialog.locator('[data-post-body]')).toHaveText('更新后的正文');
});

test('Instagram type filters survive reload, keep the month and clear on source change', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await feed(page);
  await page.goto('/timeline?provider=instagram&month=2026-12');
  const type = page.getByRole('group', {name: 'Instagram 内容类型'});
  await expect(type.getByRole('button', {name: '全部'})).toHaveAttribute('aria-pressed', 'true');
  for (const [label, kind] of [['Posts', 'post'], ['Stories', 'story']]) {
    const request = page.waitForRequest(req => {
      const url = new URL(req.url());
      return url.pathname === '/api/v1/timeline' && url.searchParams.get('event_type') === kind;
    });
    await type.getByRole('button', {name: label}).click();
    const params = new URL((await request).url()).searchParams;
    expect(params.get('provider')).toBe('instagram');
    expect(params.get('after')).toMatch(/^2026-12-01/);
    await page.reload();
    await expect(type.getByRole('button', {name: label})).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('group', {name: '动态来源'}).getByRole('button', {name: '微信'}).click();
  await expect(type).toHaveCount(0);
  await expect(page).not.toHaveURL(/event_type=/);
  await expect(page).toHaveURL(/month=2026-12/);
});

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
