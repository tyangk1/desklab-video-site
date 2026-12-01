import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { chromium } from '../../excel-lab/node_modules/playwright/index.mjs';
import { dayWindow, vietnamDay } from '../server/lib/dates.mjs';
import { catalog, fakeUmami, fixture, password } from './fixtures.mjs';
import { fakeFacebook } from './fake-facebook.mjs';
import { fakeTikTok, remoteVideo, shareUrl } from './fake-tiktok.mjs';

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
  page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText}`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  page.on('request', request => {
    if (![base, ...allowed].some(origin => request.url().startsWith(origin + '/'))) errors.push(`External request: ${request.url()}`);
  });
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
  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await page.locator('#tiktok-card').getByText('Chưa cấu hình', { exact: true }).waitFor();
  await page.locator('#tiktok-prefix').filter({ hasText: /\/media\/$/ }).waitFor();
  await checkViewport(page);
  await page.getByRole('button', { name: 'Thống kê', exact: true }).click();
  await page.getByText('Chưa có video nào được đánh dấu đã đăng.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Video', exact: true }).click();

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
  await dialog.getByText('Cập nhật số liệu', { exact: true }).click();
  await dialog.getByLabel('Lượt xem', { exact: true }).fill('200');
  await dialog.getByRole('button', { name: 'Lưu số liệu', exact: true }).click();
  await dialog.getByText('Đã lưu số liệu.', { exact: true }).waitFor();
  await dialog.getByRole('img', { name: 'Lượt xem theo thời gian' }).waitFor();
  await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();

  await page.locator('.card[data-i="2"]').click();
  await dialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).check();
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

  await page.getByRole('button', { name: 'Kết nối', exact: true }).click();
  await page.getByText('Đã cấu hình', { exact: true }).waitFor();
  await page.locator('#facebook-card').getByText('Chưa cấu hình', { exact: true }).waitFor();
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
  assert.deepEqual(await dataTable.getByRole('row').last().locator('th,td').allTextContents(), [sampleDay, '6', '3']);
  const kpi = label => page.locator('#stats-kpis .stat').filter({ hasText: label }).locator('b').textContent();
  assert.equal(await kpi('Lượt xem TikTok'), '1.200');
  assert.equal(await kpi('Lượt vào web từ TikTok'), '6');
  assert.equal(await kpi('Lượt vào web từ Facebook'), '3');
  assert.match(await kpi('Video dẫn nhiều lượt vào web nhất'), /^02\./);
  const report = page.getByRole('table', { name: 'Số liệu theo video' });
  const rows = report.locator('tbody tr');
  const row = rows.filter({ has: page.getByRole('cell', { name: '02', exact: true }) });
  assert.deepEqual((await row.getByRole('cell').allTextContents()).slice(4), ['1.000', '—', '25', '2', '3', '5', '—', '—']);
  const sort = report.getByRole('button', { name: 'View TT', exact: true });
  await sort.click();
  assert.equal(await rows.first().getByRole('cell').first().textContent(), '00');
  await sort.click();
  assert.equal(await rows.first().getByRole('cell').first().textContent(), '02');
  assert.equal(await report.getByRole('columnheader', { name: 'View TT' }).getAttribute('aria-sort'), 'descending');
  await checkViewport(page);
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
  await fbPage.getByLabel('Sắp xếp video').selectOption('views');
  assert.equal(await fbPage.locator('.card').first().getAttribute('data-i'), '2');
  await fbPage.locator('.card[data-i="2"]').getByText(/12,3 N view · 32 thích/).waitFor();
  assert.equal(await fbPage.locator('#stats .stat').filter({ hasText: 'Tổng view Facebook' }).locator('b').textContent(), '24.600');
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
  const openDraft = () => ttPage.locator('.card[data-i="0"]').click();
  const closeDraft = () => ttDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
  const sendDraft = ttDialog.getByRole('button', { name: 'Gửi vào nháp TikTok', exact: true });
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
  await ttDialog.getByLabel('Phiên bản TikTok').selectOption('silent');
  await sendDraft.click();
  await ttDialog.getByText('Đã gửi vào Hộp thư TikTok.', { exact: true }).waitFor();
  await ttDialog.getByText('Bản nháp TikTok', { exact: true }).waitFor();
  assert.equal(await ttDialog.getByRole('checkbox', { name: 'Đã đăng TikTok', exact: true }).isChecked(), false);
  await checkViewport(ttPage);
  await closeDraft();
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
  assert.equal(tiktokApi.calls.filter(call => call.path.endsWith('/status/fetch/')).length, 2);
  assert.deepEqual(errors, []);

  closedApp = await fixture({ MANAGER_PASSWORD: undefined });
  const noPassword = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const response = await noPassword.goto(closedApp.base);
  assert.equal(response.status(), 503);
  await noPassword.getByText('Trang quản lý chưa đặt mật khẩu. Chủ trang cần đặt biến MANAGER_PASSWORD trong Coolify rồi deploy lại.', { exact: true }).waitFor();
  assert.equal(await noPassword.locator('.card').count(), 0);
  await checkViewport(noPassword);
  console.log('E2E passed: V1/V2 regressions, TikTok OAuth, stats and matching, draft upload and link, configuration states, 390×844 without overflow, and zero console errors.');
} finally {
  await browser?.close();
  await Promise.all([app?.close(), closedApp?.close(), facebookApp?.close(), tiktokApp?.close()]);
  await Promise.all([fake.close(), graph?.close(), tiktokApi?.close()]);
}
