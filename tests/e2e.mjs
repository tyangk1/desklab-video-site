import assert from 'node:assert/strict';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { chromium } from '../../excel-lab/node_modules/playwright/index.mjs';
import { dayWindow, shiftDay, vietnamDay } from '../server/lib/dates.mjs';
import { fileURLToPath } from 'node:url';
import { catalog, fakeUmami, fixture, password } from './fixtures.mjs';
import { fakeFacebook } from './fake-facebook.mjs';
import { fakeTikTok, remoteVideo, shareUrl } from './fake-tiktok.mjs';

const key = 'desklab-video-status-v1';
const postedUrl = 'https://www.tiktok.com/@desklab/video/123456';
const localDate = value => value.split('-').reverse().join('/');
const nav = (page, name) => page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('button', { name, exact: true });
const drawerTab = (dialog, name) => dialog.getByRole('tab', { name, exact: true });
const mediaPath = file => '/' + file.split('/').map(encodeURIComponent).join('/');
const voiceFilter = page => page.getByRole('button', { name: /^Có lời đọc/ });
const playerVersion = (dialog, name) => dialog.locator('#dlg-ver').getByRole('button', { name, exact: true });

async function checkPlayer(page, file) {
  const path = mediaPath(file);
  await page.waitForFunction(path => {
    const player = document.getElementById('player');
    const duration = Math.round(player.duration);
    return player.getAttribute('src') === path && player.readyState >= 1 && Number.isFinite(duration) &&
      document.getElementById('dlg-duration').textContent === duration + ' giây';
  }, path);
  assert.equal(await page.locator('#dl').getAttribute('href'), path);
  assert.equal(await page.locator('#dl').getAttribute('download'), file.split('/').pop());
  return page.locator('#dlg-duration').textContent();
}

async function loadCovers(page) {
  await page.locator('#grid .thumb img').evaluateAll(async images => {
    for (const image of images) image.loading = 'eager';
    await Promise.all(images.map(image => image.decode()));
  });
}

async function writeMedia(browser, directory) {
  const page = await browser.newPage();
  let fixtures;
  try {
    fixtures = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 18;
      canvas.height = 32;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0c7d62';
      ctx.fillRect(0, 0, 18, 32);
      async function record(frames) {
        const stream = canvas.captureStream(12);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.42001f' });
        const chunks = [];
        recorder.ondataavailable = event => chunks.push(event.data);
        const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = reject; });
        recorder.start();
        for (let frame = 0; frame < frames; frame++) {
          await new Promise(resolve => setTimeout(resolve, 100));
          ctx.fillStyle = frame % 2 ? '#0c7d62' : '#10201b';
          ctx.fillRect(0, 0, 18, 32);
        }
        recorder.stop();
        await stopped;
        stream.getTracks().forEach(track => track.stop());
        return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
      }
      return {
        '.mp4': await record(4),
        voice: await record(16),
        '.png': canvas.toDataURL('image/png').split(',')[1],
        '.jpg': canvas.toDataURL('image/jpeg').split(',')[1],
      };
    });
  } finally { await page.close(); }
  assert.ok(fixtures['.mp4'].length > 100);
  const paths = new Set(catalog.videos.flatMap(v => [v.silent, v.sfx, v.voice, v.cover]).filter(Boolean));
  await Promise.all([...paths].map(async path => {
    assert.ok(path.startsWith('media/'));
    const file = join(directory, path.slice(6));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(fixtures[path.startsWith('media/cases-voice/') ? 'voice' : extname(file)], 'base64'));
  }));
}

async function signIn(page, base) {
  await page.goto(base);
  assert.equal(new URL(page.url()).pathname, '/login');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL(base + '/');
  await page.getByRole('heading', { name: 'Tổng quan', exact: true }).waitFor();
  assert.equal(await nav(page, 'Tổng quan').getAttribute('aria-current'), 'page');
  await page.locator('.card').last().waitFor({ state: 'attached' });
  assert.equal(await page.locator('.card').count(), 40);
}

async function checkViewport(page) {
  const overflow = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    const root = document.documentElement;
    if (root.scrollWidth <= innerWidth && (!dialog || dialog.scrollWidth <= dialog.clientWidth)) return null;
    return { viewport: innerWidth, document: root.scrollWidth,
      drawer: dialog ? [dialog.clientWidth, dialog.scrollWidth] : null,
      elements: [...document.querySelectorAll('.app-shell *, .drawer *')].filter(element => element.scrollWidth > element.clientWidth + 8 && element.clientWidth > 0).slice(0, 25)
        .map(element => [element.tagName, element.id, String(element.className), element.clientWidth, element.scrollWidth]),
    };
  });
  assert.equal(overflow, null, `${page.viewportSize()?.width}px viewport has no horizontal overflow: ${JSON.stringify(overflow)}`);
}

const sampleDay = vietnamDay(new Date());
const sampleStart = dayWindow(sampleDay).startDate;
const fake = await fakeUmami(call => {
  if (call.body.parameters?.startDate === sampleStart) return [200, {
    utm_content: [{ utm: 'tt-02', views: 2 }, { utm: 'fb-02', views: 3 }, { utm: 'tt-bio', views: 4 }],
  }];
});
let app;
let closedApp;
let facebookApp;
let graph;
let tiktokApp;
let tiktokApi;
let browser;
const errors = [];
function monitor(page, base = app.base, allowed = []) {
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText} (${page.viewportSize()?.width}px, ${page.url()})`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  page.on('request', request => {
    if (![base, ...allowed].some(origin => request.url().startsWith(origin + '/'))) errors.push(`External request: ${request.url()}`);
  });
}

async function captureScreenshots(browser) {
  const facebook = await fakeFacebook({ multiple: false, verifyMedia: true });
  const tiktok = await fakeTikTok({ verifyMedia: true });
  let screenshotApp;
  try {
    screenshotApp = await fixture({ ...facebook.env, ...tiktok.env }, { localPublic: true });
    await writeMedia(browser, screenshotApp.MEDIA_DIR);
    const mediaSource = fileURLToPath(new URL('../media-stage/', import.meta.url));
    await Promise.all(catalog.videos.filter(video => video.cover).map(video => {
      const relative = video.cover.slice('media/'.length);
      return copyFile(join(mediaSource, relative), join(screenshotApp.MEDIA_DIR, relative));
    }));

    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    monitor(desktop, screenshotApp.base, [facebook.base, tiktok.base]);
    await signIn(desktop, screenshotApp.base);
    await nav(desktop, 'Kết nối').click();
    await desktop.locator('#facebook-connect').click();
    await desktop.locator('#facebook-page').getByText('DeskLab Page', { exact: true }).waitFor();
    await desktop.locator('#tiktok-connect').click();
    await desktop.locator('#tiktok-account').getByText('DeskLab TikTok', { exact: true }).waitFor();
    await desktop.locator('#tiktok-verified').check();
    await desktop.locator('#tiktok-state').getByText('Đã lưu xác nhận tiền tố URL.', { exact: true }).waitFor();
    for (const provider of ['facebook', 'tiktok']) {
      await desktop.locator(`#${provider}-sync`).click();
      await desktop.locator(`#${provider}-state`).getByText('Đã đồng bộ.', { exact: true }).waitFor();
    }

    const post = async (path, data) => {
      const response = await desktop.request.post(screenshotApp.base + '/api/' + path, {
        data, headers: { 'X-DLV': '1' },
      });
      assert.ok(response.ok(), `Screenshot fixture failed: ${path} ${response.status()}`);
      return response.json();
    };
    for (const [video, platform, views] of [['00', 'tiktok', 12840], ['00', 'facebook', 8100], ['01', 'tiktok', 9460], ['02', 'facebook', 7200]]) {
      const age = Number(video) + 11;
      const item = await post(`videos/${video}/posts`, { platform, posted_at: shiftDay(sampleDay, -age) });
      for (const [daysAgo, scale] of [[10, .54], [7, .67], [4, .8], [1, 1]]) {
        const count = Math.round(views * scale);
        await post(`posts/${item.id}/stats`, {
          taken_at: shiftDay(sampleDay, -daysAgo), views: count,
          likes: Math.round(count / 27), comments: Math.round(count / 174), shares: Math.round(count / 240),
        });
      }
    }

    const output = fileURLToPath(new URL('../docs/mockups/after/', import.meta.url));
    await mkdir(output, { recursive: true });
    const capture = async (page, name) => {
      await page.evaluate(async () => {
        const images = [...document.images].filter(image => {
          const rect = image.getBoundingClientRect();
          return rect.height && rect.top < innerHeight && rect.bottom > 0;
        });
        await Promise.all(images.map(image => image.decode()));
        const dialog = document.querySelector('dialog[open] video[poster]');
        if (dialog) {
          const poster = new Image();
          poster.src = dialog.poster;
          await poster.decode();
        }
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await checkViewport(page);
      await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    };

    await desktop.evaluate(() => history.replaceState(null, '', '/'));
    await desktop.reload();
    await desktop.locator('.activity-row').first().waitFor();
    await desktop.getByText('Ghi nhận số liệu', { exact: false }).first().waitFor();
    await capture(desktop, 'desktop-overview');
    await nav(desktop, 'Video').click();
    await desktop.locator('.card').first().waitFor();
    await loadCovers(desktop);
    await capture(desktop, 'desktop-video-list');
    const drawer = desktop.getByRole('dialog');
    await desktop.locator('.card[data-i="2"]').click();
    await drawer.getByRole('button', { name: 'Đăng ngay', exact: true }).waitFor();
    await capture(desktop, 'desktop-drawer-dang-bai');
    await desktop.keyboard.press('Escape');
    await desktop.locator('.card[data-i="0"]').click();
    await drawerTab(drawer, 'Số liệu').click();
    await drawer.getByText('Lịch sử số liệu', { exact: true }).first().waitFor();
    await capture(desktop, 'desktop-drawer-so-lieu');
    await desktop.keyboard.press('Escape');
    await nav(desktop, 'Thống kê').click();
    await desktop.getByRole('img', { name: /^Lượt xem từ/ }).waitFor();
    await capture(desktop, 'desktop-thong-ke');
    await nav(desktop, 'Kết nối').click();
    await desktop.locator('#tiktok-card').getByText('DeskLab TikTok', { exact: true }).waitFor();
    await capture(desktop, 'desktop-ket-noi');

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
    monitor(phone, screenshotApp.base);
    await signIn(phone, screenshotApp.base);
    await nav(phone, 'Video').click();
    await loadCovers(phone);
    await capture(phone, 'mobile-video-list');
    await phone.locator('.card[data-i="2"]').click();
    await phone.getByRole('dialog').getByRole('button', { name: 'Đăng ngay', exact: true }).waitFor();
    await capture(phone, 'mobile-sheet');
    await Promise.all([desktop.close(), phone.close()]);
  } finally {
    await screenshotApp?.close();
    await Promise.all([facebook.close(), tiktok.close()]);
  }
}

try {
  app = await fixture(fake.env);
  browser = await chromium.launch();
  await writeMedia(browser, app.MEDIA_DIR);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  monitor(page);
  await signIn(page, app.base);
  await checkViewport(page);
  assert.equal(await page.locator('#app-nav').evaluate(element => getComputedStyle(element).position), 'fixed');
  assert.equal(await page.locator('#app-nav button').count(), 5);
  assert.ok(await nav(page, 'Video').evaluate(element => element.getBoundingClientRect().height >= 44));
  await nav(page, 'Lịch đăng').click();
  await page.getByText('Chưa có bài đăng, lịch hẹn hoặc bản nháp.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await page.locator('#tiktok-card').getByText('Chưa cấu hình', { exact: true }).waitFor();
  await page.locator('#tiktok-card summary').click();
  await page.locator('#tiktok-prefix').filter({ hasText: /\/media\/$/ }).waitFor();
  await checkViewport(page);
  await page.getByRole('button', { name: 'Thống kê', exact: true }).click();
  await page.getByText('Chưa có video nào được đánh dấu đã đăng.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Video', exact: true }).click();
  await loadCovers(page);

  await page.evaluate(({ key }) => localStorage.setItem(key, JSON.stringify({ '01': {
    facebook: '2026-12-01T05:00:00.000Z', memo: 'Đã nhập từ trình duyệt', caption: 'Caption cũ',
  } })), { key });
  await page.reload();
  const banner = page.getByText('Chuyển trạng thái đã lưu trên trình duyệt này lên máy chủ', { exact: true });
  await banner.waitFor();
  await page.getByRole('button', { name: 'Chuyển trạng thái', exact: true }).click();
  await banner.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null);
  await nav(page, 'Video').click();
  await page.locator('.card[data-i="1"] .pill.on').getByText('Facebook', { exact: true }).waitFor();

  const voiceCount = catalog.videos.filter(video => video.voice).length;
  assert.equal(await voiceFilter(page).textContent(), `Có lời đọc (${voiceCount})`);
  await voiceFilter(page).click();
  assert.equal(await page.locator('.card').count(), voiceCount);
  assert.equal(await page.locator('.card[data-i="0"]').count(), 0);
  await checkViewport(page);
  await page.locator('#filters').getByRole('button', { name: 'Tất cả', exact: true }).click();
  assert.equal(await page.locator('.card').count(), catalog.videos.length);
  assert.equal(await page.locator('#ver [data-v="sfx"]').getAttribute('aria-pressed'), 'true');
  await page.locator('#ver [data-v="voice"]').click();

  const firstCard = page.locator('.card[data-i="0"]');
  const dialog = page.getByRole('dialog');
  await firstCard.click();
  assert.ok(await dialog.locator('.drawer-handle').isVisible());
  assert.ok(await playerVersion(dialog, 'Lời đọc').isDisabled());
  assert.match(await playerVersion(dialog, 'Lời đọc').getAttribute('title'), /chưa có bản lời đọc/);
  assert.ok(await dialog.locator('#tiktok-draft-form option[value="voice"]').evaluate(option => option.disabled));
  assert.ok(await dialog.locator('#publish-form option[value="voice"]').evaluate(option => option.disabled));
  await checkPlayer(page, catalog.videos[0].silent);
  await checkViewport(page);
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
  await dialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).check();
  await dialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).fill(postedUrl);
  await dialog.getByLabel('Ngày đăng TikTok').fill('2026-12-02');
  await dialog.getByLabel('Caption (đã gồm hashtag)', { exact: true }).fill('Caption đã sửa');
  await drawerTab(dialog, 'Ghi chú').click();
  await dialog.getByLabel('Ghi chú (lượt xem, nhạc đã dùng…)', { exact: true }).fill('Ghi chú từ Chromium');
  await dialog.getByText('Đã lưu', { exact: true }).waitFor();
  await drawerTab(dialog, 'Đăng bài').click();
  await dialog.getByRole('button', { name: 'Chép link bio TikTok', exact: true }).click();
  await dialog.getByText('Đã chép link bio', { exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /utm_content=tt-bio$/);
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await loadCovers(page);
  await page.reload();
  await nav(page, 'Video').click();
  assert.equal(await page.locator('#ver [data-v="voice"]').getAttribute('aria-pressed'), 'true');
  await firstCard.locator('.pill.on').getByText('TikTok', { exact: true }).waitFor();
  assert.equal(await banner.isVisible(), false);
  await firstCard.click();
  assert.equal(await dialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).inputValue(), postedUrl);
  assert.equal(await dialog.getByLabel('Ngày đăng TikTok').inputValue(), '2026-12-02');
  assert.equal(await dialog.getByLabel('Caption (đã gồm hashtag)', { exact: true }).inputValue(), 'Caption đã sửa');
  await drawerTab(dialog, 'Ghi chú').click();
  assert.equal(await dialog.getByLabel('Ghi chú (lượt xem, nhạc đã dùng…)', { exact: true }).inputValue(), 'Ghi chú từ Chromium');
  await drawerTab(dialog, 'Số liệu').click();
  await dialog.getByText('Cập nhật số liệu', { exact: true }).click();
  await dialog.getByLabel('Lượt xem', { exact: true }).fill('200');
  await dialog.getByRole('button', { name: 'Lưu số liệu', exact: true }).click();
  await dialog.getByText('Đã lưu số liệu.', { exact: true }).waitFor();
  await dialog.getByRole('img', { name: 'Lượt xem theo thời gian' }).waitFor();
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  await page.locator('.card[data-i="2"]').click();
  const baselineDuration = await checkPlayer(page, catalog.videos[2].voice);
  await playerVersion(dialog, 'Có tiếng nhẹ').click();
  assert.notEqual(await checkPlayer(page, catalog.videos[2].sfx), baselineDuration);
  await playerVersion(dialog, 'Lời đọc').click();
  assert.equal(await checkPlayer(page, catalog.videos[2].voice), baselineDuration);
  assert.equal(await dialog.getByLabel('Phiên bản bài đăng TikTok').inputValue(), 'voice');
  await dialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).check();
  await dialog.getByText('Đã lưu', { exact: true }).waitFor();
  assert.equal(await dialog.locator('[data-posts="tiktok"] .version-badge').textContent(), 'Lời đọc');
  await drawerTab(dialog, 'Số liệu').click();
  await dialog.getByText('Cập nhật số liệu', { exact: true }).click();
  assert.equal(await dialog.getByLabel('Ngày ghi nhận', { exact: true }).inputValue(), sampleDay);
  await dialog.getByLabel('Lượt xem', { exact: true }).fill('1000');
  await dialog.getByLabel('Lượt thích', { exact: true }).fill('25');
  await dialog.getByRole('button', { name: 'Lưu số liệu', exact: true }).click();
  await dialog.getByText('Đã lưu số liệu.', { exact: true }).waitFor();
  await dialog.getByText('Lịch sử số liệu', { exact: true }).waitFor();
  assert.match(await dialog.locator('.post-latest').textContent(), /1\.000 lượt xem · 25 thích/);
  await checkViewport(page);
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  const secondContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const second = await secondContext.newPage();
  monitor(second);
  await signIn(second, app.base);
  await checkViewport(second);
  assert.ok(await second.locator('.sidebar').isVisible());
  assert.equal(await second.locator('.sidebar').evaluate(sidebar => sidebar.getBoundingClientRect().width), 232);
  for (const name of ['Video', 'Lịch đăng', 'Thống kê', 'Kết nối', 'Tổng quan']) {
    await nav(second, name).click();
    await second.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
    assert.equal(await nav(second, name).getAttribute('aria-current'), 'page');
    await checkViewport(second);
  }
  await second.keyboard.press('/');
  assert.equal(await second.locator('#q:focus').count(), 1);
  await second.locator('#q').fill('VLOOKUP');
  await second.getByRole('heading', { name: 'Video', exact: true, level: 1 }).waitFor();
  assert.ok(await second.locator('.card').count() < 40);
  await second.locator('#q').fill('');
  await second.getByRole('button', { name: 'Lưới', exact: true }).click();
  assert.equal(await second.locator('#library').getAttribute('data-view'), 'grid');
  await loadCovers(second);
  await second.reload();
  await nav(second, 'Video').click();
  await second.locator('#library[data-view="grid"] .card').first().waitFor();
  await second.getByRole('button', { name: 'Danh sách', exact: true }).click();
  assert.equal(await second.locator('#library').getAttribute('data-view'), 'list');
  assert.ok(await second.locator('.list-heading').isVisible());
  const secondDialog = second.getByRole('dialog');
  await second.locator('.card[data-i="0"]').focus();
  await second.keyboard.press('ArrowDown');
  assert.equal(await second.locator('.card:focus').getAttribute('data-i'), '1');
  await second.keyboard.press('ArrowUp');
  assert.equal(await second.locator('.card:focus').getAttribute('data-i'), '0');
  await second.keyboard.press('Enter');
  assert.ok(await secondDialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).isChecked());
  assert.equal(await secondDialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).inputValue(), postedUrl);
  await second.waitForFunction(() => document.querySelector('video').readyState >= 1);
  assert.equal(await second.locator('video').evaluate(video => video.paused), true);
  await checkViewport(second);
  await second.locator('#nxt').focus();
  await second.keyboard.press('Shift+Tab');
  assert.equal(await second.locator('[data-bio="facebook"]:focus').count(), 1);
  await second.keyboard.press('Tab');
  assert.equal(await second.locator('#nxt:focus').count(), 1);
  await second.keyboard.press('Escape');
  await secondDialog.waitFor({ state: 'hidden' });
  await second.locator('.card[data-i="0"]:focus').waitFor();
  await second.setViewportSize({ width: 768, height: 900 });
  assert.equal(await second.locator('.sidebar').evaluate(sidebar => sidebar.getBoundingClientRect().width), 64);
  await second.getByRole('button', { name: 'Mở rộng thanh bên', exact: true }).click();
  assert.equal(await second.locator('.sidebar').evaluate(sidebar => sidebar.getBoundingClientRect().width), 176);
  await checkViewport(second);
  await second.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await page.getByText('Đã cấu hình', { exact: true }).waitFor();
  await page.locator('#facebook-card').getByText('Chưa cấu hình', { exact: true }).waitFor();
  await page.locator('#facebook-card summary').click();
  assert.ok(await page.locator('#facebook-callback').isVisible());
  assert.equal(await page.locator('.connection-grid .pill').filter({ hasText: /^Chưa cấu hình$/ }).count(), 2);
  await page.getByRole('button', { name: 'Đồng bộ ngay', exact: true }).click();
  await page.getByText(/Đã đồng bộ\./).waitFor();
  assert.equal(await page.locator('#umami-rows').textContent(), '3');
  assert.notEqual(await page.locator('#umami-time').textContent(), '—');
  await checkViewport(page);

  await page.getByRole('button', { name: 'Thống kê', exact: true }).click();
  await page.getByRole('button', { name: '7 ngày', exact: true }).click();
  await page.getByRole('img', { name: /Lượt vào web từ.*TikTok 6, Facebook 3/ }).waitFor();
  const dataTable = page.getByRole('table', { name: 'Lượt vào web theo ngày' });
  assert.deepEqual(await dataTable.getByRole('row').last().locator('th,td').allTextContents(), [localDate(sampleDay), '6', '3']);
  const kpi = label => page.locator('#stats-kpis .stat').filter({ hasText: label }).locator('b').textContent();
  assert.equal(await kpi('Lượt xem TikTok'), '1.200');
  assert.equal(await kpi('Lượt vào web từ TikTok'), '6');
  assert.equal(await kpi('Lượt vào web từ Facebook'), '3');
  assert.match(await kpi('Video dẫn nhiều lượt vào web nhất'), /^02\./);
  const report = page.getByRole('table', { name: 'Số liệu theo video' });
  const rows = report.locator('tbody tr');
  const row = rows.filter({ has: page.getByRole('cell', { name: '02', exact: true }) });
  assert.deepEqual((await row.getByRole('cell').allTextContents()).slice(5), ['1.000', '—', '25', '2', '3', '5', '—', '—']);
  assert.equal(await row.getByRole('cell', { name: 'Lời đọc', exact: true }).count(), 1);
  assert.equal(await page.locator('#version-kpis [data-version="voice"] b').textContent(), '1.000');
  assert.equal(await page.locator('#version-kpis [data-version="silent"] b').textContent(), '200');
  await page.getByLabel('Phiên bản', { exact: true }).selectOption('voice');
  await rows.nth(1).waitFor({ state: 'detached' });
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.first().getByRole('cell').first().textContent(), '02');
  await page.getByLabel('Phiên bản', { exact: true }).selectOption('');
  await rows.nth(39).waitFor();
  const sort = report.getByRole('button', { name: 'Lượt xem TT', exact: true });
  await sort.click();
  assert.equal(await rows.first().getByRole('cell').first().textContent(), '00');
  await sort.click();
  assert.equal(await rows.first().getByRole('cell').first().textContent(), '02');
  assert.equal(await report.getByRole('columnheader', { name: 'Lượt xem TT' }).getAttribute('aria-sort'), 'descending');
  await checkViewport(page);
  await nav(page, 'Kết nối').click();
  await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
  await page.waitForURL(app.base + '/login');

  graph = await fakeFacebook({ verifyMedia: true, reels: [
    { id: '7010', description: 'https://desklab.yan.io.vn/?utm_content=fb-02' },
    { id: '7011', description: 'Reel sẽ ghép thủ công' },
  ] });
  facebookApp = await fixture(graph.env, { localPublic: true });
  await writeMedia(browser, facebookApp.MEDIA_DIR);
  const fbPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  monitor(fbPage, facebookApp.base, [graph.base]);
  await signIn(fbPage, facebookApp.base);
  const fbCard = fbPage.locator('#facebook-card');
  const tab = name => fbPage.getByRole('button', { name, exact: true });
  await tab('Kết nối').click();
  await fbCard.getByText('Chưa kết nối', { exact: true }).waitFor();
  assert.equal(await fbPage.locator('#umami-card').isVisible(), false);
  await fbCard.getByRole('link', { name: 'Kết nối Facebook' }).click();
  await fbPage.getByLabel('Chọn Trang Facebook').selectOption('101');
  await tab('Kết nối Trang').click();
  await fbCard.getByText('DeskLab Page', { exact: true }).waitFor();
  await fbCard.getByRole('button', { name: 'Đồng bộ ngay' }).click();
  await fbCard.getByText('Đã đồng bộ.', { exact: true }).waitFor();
  await fbCard.getByText('Reel chưa ghép', { exact: true }).waitFor();
  await fbCard.getByLabel('Video để ghép với Reel 7011').selectOption('03');
  await fbCard.getByRole('button', { name: 'Ghép Reel' }).click();
  await fbCard.getByText('Đã ghép Reel.', { exact: true }).waitFor();
  assert.equal(await fbCard.getByText('Reel chưa ghép', { exact: true }).isVisible(), false);
  await checkViewport(fbPage);
  await tab('Thống kê').click();
  await fbPage.getByRole('img', { name: /Lượt xem từ .*Facebook 24\.600/ }).waitFor();
  const fbReport = fbPage.getByRole('table', { name: 'Số liệu theo video' });
  const row02 = fbReport.locator('tbody tr').filter({ has: fbPage.getByRole('cell', { name: '02', exact: true }) });
  assert.ok(await row02.getByRole('cell', { name: '12.300', exact: true }).isVisible());
  assert.equal(await fbReport.getByRole('columnheader', { name: /Lượt vào web/ }).count(), 0);
  assert.equal(await fbPage.getByText(/tt-bio/).isVisible(), false);
  assert.equal(await fbPage.getByText('Lượt vào web từ Facebook', { exact: true }).isVisible(), false);
  await checkViewport(fbPage);
  await tab('Video').click();
  await loadCovers(fbPage);
  await fbPage.getByLabel('Sắp xếp video').selectOption('views');
  assert.equal(await fbPage.locator('.card').first().getAttribute('data-i'), '2');
  assert.equal(await fbPage.locator('.card[data-i="2"] .video-views').textContent(), '12,3 N');
  assert.equal(await fbPage.locator('.card[data-i="2"] .video-likes').textContent(), '32');
  assert.equal(await fbPage.locator('#stats .stat').filter({ hasText: 'Lượt xem Facebook' }).locator('b').textContent(), '24.600');
  const fbDialog = fbPage.getByRole('dialog');
  await fbPage.locator('.card[data-i="0"]').click();
  fbPage.once('dialog', dialog => dialog.accept());
  await fbDialog.getByRole('button', { name: 'Đăng ngay', exact: true }).click();
  await fbDialog.getByText('Reel đã đăng.', { exact: true }).waitFor();
  assert.ok(await fbDialog.getByRole('checkbox', { name: 'Đã đăng Facebook', exact: true }).isChecked());
  assert.equal(graph.calls.filter(call => call.form.upload_phase === 'finish').length, 1);
  assert.ok(graph.calls.some(call => call.query.fields === 'status'));
  await checkViewport(fbPage);
  await fbDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await fbPage.locator('.card[data-i="1"]').click();
  await checkPlayer(fbPage, catalog.videos[1].sfx);
  await playerVersion(fbDialog, 'Lời đọc').click();
  await checkPlayer(fbPage, catalog.videos[1].voice);
  assert.equal(await fbDialog.locator('#publish-form [name="version"]').inputValue(), 'voice');
  await fbDialog.getByLabel('Thời điểm đăng').selectOption('schedule');
  const scheduledDay = shiftDay(sampleDay, 1);
  await fbDialog.locator('[name="scheduled_at"]').fill(scheduledDay + 'T12:00');
  await fbDialog.locator('#publish-schedule .date-value').getByText(localDate(scheduledDay) + ' · 12:00', { exact: true }).waitFor();
  fbPage.once('dialog', dialog => dialog.accept());
  await fbDialog.getByText('Đã hẹn giờ', { exact: true }).waitFor({ state: 'hidden' });
  await fbDialog.getByRole('button', { name: 'Hẹn giờ', exact: true }).click();
  await fbDialog.getByText('Đã hẹn giờ', { exact: true }).waitFor();
  assert.equal(graph.calls.filter(call => call.fileUrl).at(-1).fileUrl, facebookApp.base + mediaPath(catalog.videos[1].voice));
  assert.equal(await fbDialog.locator('#publish-scheduled .version-badge').textContent(), 'Lời đọc');
  await checkViewport(fbPage);
  await fbDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await nav(fbPage, 'Lịch đăng').click();
  await fbPage.locator('.calendar-day').filter({ hasText: localDate(scheduledDay) }).getByText('Đã hẹn giờ', { exact: true }).waitFor();
  await tab('Kết nối').click();
  await fbCard.getByRole('button', { name: 'Ngắt kết nối' }).click();
  await fbCard.getByText('Chưa kết nối', { exact: true }).waitFor();

  const publishedId = '7434567890123456789';
  const draftId = '7434567890123456790';
  const tiktokOptions = { verifyMedia: true, pages: [[remoteVideo(publishedId, {
    video_description: catalog.videos[2].caption, view_count: 7654,
  })]] };
  tiktokApi = await fakeTikTok(tiktokOptions);
  tiktokApp = await fixture(tiktokApi.env, { localPublic: true });
  await writeMedia(browser, tiktokApp.MEDIA_DIR);
  const ttPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  monitor(ttPage, tiktokApp.base, [tiktokApi.base]);
  await signIn(ttPage, tiktokApp.base);
  const ttTab = name => ttPage.getByRole('button', { name, exact: true });
  const ttCard = ttPage.locator('#tiktok-card');
  const ttDialog = ttPage.getByRole('dialog');
  const openDraft = () => ttPage.locator('.card[data-i="1"]').click();
  const closeDraft = () => ttDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  const sendDraft = ttDialog.getByRole('button', { name: 'Gửi vào nháp TikTok', exact: true });
  await ttTab('Video').click();
  await openDraft();
  await ttDialog.getByText('Chưa kết nối', { exact: true }).waitFor();
  assert.ok(await sendDraft.isDisabled());
  await closeDraft();
  await ttTab('Kết nối').click();
  await ttCard.getByText('Chưa kết nối', { exact: true }).waitFor();
  await ttCard.getByRole('link', { name: 'Kết nối TikTok', exact: true }).click();
  await ttCard.getByText('DeskLab TikTok', { exact: true }).waitFor();
  await ttCard.getByRole('button', { name: 'Đồng bộ ngay' }).click();
  await ttCard.getByText('Video TikTok chưa ghép', { exact: true }).waitFor();
  assert.equal(await ttCard.getByLabel(`Video để ghép với TikTok ${publishedId}`).inputValue(), '02');
  await ttCard.getByRole('button', { name: 'Ghép video' }).click();
  await ttCard.getByText('Đã ghép video TikTok.', { exact: true }).waitFor();
  await checkViewport(ttPage);
  await ttTab('Thống kê').click();
  await ttPage.getByRole('table', { name: 'Số liệu theo video' }).getByRole('cell', { name: '7.654', exact: true }).waitFor();
  await checkViewport(ttPage);
  await ttTab('Video').click();
  await openDraft();
  await ttDialog.getByText('Chưa xác minh tiền tố URL trong mục Kết nối.', { exact: true }).waitFor();
  assert.ok(await sendDraft.isDisabled());
  await closeDraft();
  await ttTab('Kết nối').click();
  await ttCard.getByLabel('Đã xác minh tiền tố URL trong TikTok').check();
  await ttCard.getByText('Đã lưu xác nhận tiền tố URL.', { exact: true }).waitFor();
  await ttTab('Video').click();
  await openDraft();
  await checkPlayer(ttPage, catalog.videos[1].sfx);
  await playerVersion(ttDialog, 'Lời đọc').click();
  await checkPlayer(ttPage, catalog.videos[1].voice);
  assert.equal(await ttDialog.getByLabel('Phiên bản TikTok').inputValue(), 'voice');
  await sendDraft.click();
  await ttDialog.getByText('Đã gửi vào Hộp thư TikTok.', { exact: true }).waitFor();
  await ttDialog.getByText('Bản nháp TikTok', { exact: true }).waitFor();
  assert.equal(await ttDialog.locator('#tiktok-drafts .version-badge').textContent(), 'Lời đọc');
  assert.equal(await ttDialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).isChecked(), false);
  await checkViewport(ttPage);
  await closeDraft();
  await nav(ttPage, 'Lịch đăng').click();
  await ttPage.locator('.calendar-row').getByText('Bản nháp', { exact: true }).waitFor();
  await loadCovers(ttPage);
  await ttPage.reload();
  await ttTab('Video').click();
  await openDraft();
  await ttDialog.getByText('Bản nháp TikTok', { exact: true }).waitFor();
  await ttDialog.getByLabel('Link bài đã đăng từ nháp TikTok').fill(shareUrl(draftId));
  await ttDialog.getByRole('button', { name: 'Lưu link bài đã đăng' }).click();
  await ttDialog.getByText('Bản nháp TikTok', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await ttDialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).isChecked(), true);
  await closeDraft();
  tiktokOptions.pages[0].push(remoteVideo(draftId));
  await ttTab('Kết nối').click();
  await ttCard.getByRole('button', { name: 'Đồng bộ ngay' }).click();
  await ttCard.getByText('Đã đồng bộ.', { exact: true }).waitFor();
  await ttTab('Thống kê').click();
  await ttPage.getByRole('table', { name: 'Số liệu theo video' }).getByRole('cell', { name: '3.210', exact: true }).waitFor();
  await ttTab('Kết nối').click();
  await ttCard.getByRole('button', { name: 'Ngắt kết nối' }).click();
  await ttCard.getByText('Chưa kết nối', { exact: true }).waitFor();
  assert.equal(tiktokApi.calls.filter(call => call.path.endsWith('/init/')).length, 1);
  assert.equal(tiktokApi.calls.find(call => call.path.endsWith('/init/')).body.source_info.video_url,
    tiktokApp.base + mediaPath(catalog.videos[1].voice));
  assert.equal(tiktokApi.calls.filter(call => call.path.endsWith('/status/fetch/')).length, 2);
  if (process.argv.includes('--screenshots')) await captureScreenshots(browser);
  assert.deepEqual(errors, []);

  closedApp = await fixture({ MANAGER_PASSWORD: undefined });
  const noPassword = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const response = await noPassword.goto(closedApp.base);
  assert.equal(response.status(), 503);
  await noPassword.getByText('Trang quản lý chưa đặt mật khẩu. Chủ trang cần đặt biến MANAGER_PASSWORD trong Coolify rồi deploy lại.', { exact: true }).waitFor();
  assert.equal(await noPassword.locator('.card').count(), 0);
  await checkViewport(noPassword);
  console.log('E2E passed: legacy workflows, Lời đọc playback and metadata, TikTok and Facebook upload URLs, version filters and KPIs, no horizontal overflow at 390×844 and 1440×900, and zero console errors.');
} finally {
  await browser?.close();
  await Promise.all([app?.close(), closedApp?.close(), facebookApp?.close(), tiktokApp?.close()]);
  await Promise.all([fake.close(), graph?.close(), tiktokApi?.close()]);
}
