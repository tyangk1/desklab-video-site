import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { chromium } from '../../excel-lab/node_modules/playwright/index.mjs';
import { catalog, fixture, password } from './fixtures.mjs';

const key = 'desklab-video-status-v1';
const postedUrl = 'https://www.tiktok.com/@desklab/video/123456';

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
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.42001f' });
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = reject; });
      recorder.start();
      for (let frame = 0; frame < 4; frame++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        ctx.fillStyle = frame % 2 ? '#0c7d62' : '#10201b';
        ctx.fillRect(0, 0, 18, 32);
      }
      recorder.stop();
      await stopped;
      stream.getTracks().forEach(track => track.stop());
      return {
        '.mp4': [...new Uint8Array(await new Blob(chunks).arrayBuffer())],
        '.png': canvas.toDataURL('image/png').split(',')[1],
        '.jpg': canvas.toDataURL('image/jpeg').split(',')[1],
      };
    });
  } finally { await page.close(); }
  assert.ok(fixtures['.mp4'].length > 100);
  const paths = new Set(catalog.videos.flatMap(v => [v.silent, v.sfx, v.cover]).filter(Boolean));
  await Promise.all([...paths].map(async path => {
    assert.ok(path.startsWith('media/'));
    const file = join(directory, path.slice(6));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(fixtures[extname(file)], 'base64'));
  }));
}

async function signIn(page, base) {
  await page.goto(base);
  assert.equal(new URL(page.url()).pathname, '/login');
  await page.getByLabel('Mật khẩu', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL(base + '/');
  await page.locator('.card').last().waitFor({ state: 'attached' });
  assert.equal(await page.locator('.card').count(), 40);
}

async function checkViewport(page) {
  const overflow = await page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    return document.documentElement.scrollWidth > innerWidth || Boolean(dialog && dialog.scrollWidth > dialog.clientWidth);
  });
  assert.equal(overflow, false, '390px viewport has no horizontal overflow');
}

const app = await fixture({ UMAMI_USERNAME: 'test-user' });
let closedApp;
let browser;
const errors = [];
function monitor(page) {
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  page.on('request', request => { if (!request.url().startsWith(app.base + '/')) errors.push(`External request: ${request.url()}`); });
}

try {
  browser = await chromium.launch();
  await writeMedia(browser, app.MEDIA_DIR);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  monitor(page);
  await signIn(page, app.base);
  await checkViewport(page);

  await page.evaluate(({ key }) => localStorage.setItem(key, JSON.stringify({ '01': {
    facebook: '2026-12-01T05:00:00.000Z', memo: 'Đã nhập từ trình duyệt', caption: 'Caption cũ',
  } })), { key });
  await page.reload();
  const banner = page.getByText('Chuyển trạng thái đã lưu trên trình duyệt này lên máy chủ', { exact: true });
  await banner.waitFor();
  await page.getByRole('button', { name: 'Chuyển trạng thái', exact: true }).click();
  await banner.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(key => localStorage.getItem(key), key), null);
  await page.locator('.card[data-i="1"]').getByText('Facebook ✓', { exact: true }).waitFor();

  const firstCard = page.locator('.card[data-i="0"]');
  const dialog = page.getByRole('dialog');
  await firstCard.click();
  await checkViewport(page);
  await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
  await dialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).check();
  await dialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).fill(postedUrl);
  await dialog.getByLabel('Ngày đăng TikTok').fill('2026-12-02');
  await dialog.getByLabel('Caption (đã gồm hashtag)', { exact: true }).fill('Caption đã sửa');
  await dialog.getByLabel('Ghi chú (lượt xem, nhạc đã dùng…)', { exact: true }).fill('Ghi chú từ Chromium');
  await dialog.getByText('Đã lưu', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Chép link bio TikTok', exact: true }).click();
  await dialog.getByText('Đã chép link bio', { exact: true }).waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /utm_content=tt-bio$/);
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.reload();
  await firstCard.getByText('TikTok ✓', { exact: true }).waitFor();
  assert.equal(await banner.isVisible(), false);
  await firstCard.click();
  assert.equal(await dialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).inputValue(), postedUrl);
  assert.equal(await dialog.getByLabel('Ngày đăng TikTok').inputValue(), '2026-12-02');
  assert.equal(await dialog.getByLabel('Caption (đã gồm hashtag)', { exact: true }).inputValue(), 'Caption đã sửa');
  assert.equal(await dialog.getByLabel('Ghi chú (lượt xem, nhạc đã dùng…)', { exact: true }).inputValue(), 'Ghi chú từ Chromium');
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  const secondContext = await browser.newContext();
  const second = await secondContext.newPage();
  monitor(second);
  await signIn(second, app.base);
  const secondDialog = second.getByRole('dialog');
  await second.locator('.card[data-i="0"]').click();
  assert.ok(await secondDialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).isChecked());
  assert.equal(await secondDialog.getByRole('textbox', { name: 'Link bài đăng TikTok' }).inputValue(), postedUrl);
  await second.waitForFunction(() => document.querySelector('video').readyState >= 1);
  await secondDialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  await page.getByRole('button', { name: 'Thống kê', exact: true }).click();
  await page.getByText('Sắp có: lượt xem và lượt vào web theo từng video', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await page.getByText('Đã cấu hình', { exact: true }).waitFor();
  assert.equal(await page.getByText('Chưa cấu hình', { exact: true }).count(), 2);
  await checkViewport(page);
  await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
  await page.waitForURL(app.base + '/login');
  assert.deepEqual(errors, []);

  closedApp = await fixture({ MANAGER_PASSWORD: undefined });
  const noPassword = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const response = await noPassword.goto(closedApp.base);
  assert.equal(response.status(), 503);
  await noPassword.getByText('Trang quản lý chưa đặt mật khẩu. Chủ trang cần đặt biến MANAGER_PASSWORD trong Coolify rồi deploy lại.', { exact: true }).waitFor();
  assert.equal(await noPassword.locator('.card').count(), 0);
  await checkViewport(noPassword);
  console.log('E2E passed: 40 cards, one-time import, server saves across reload and two contexts, bio copy, tabs, logout, 390×844, zero console errors or failed requests in the signed-in flow, and a 503 page without a password.');
} finally {
  await browser?.close();
  await Promise.all([app.close(), closedApp?.close()]);
}
