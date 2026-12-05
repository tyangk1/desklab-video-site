import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { oauthState, stateLifetime, tokenVault } from '../server/lib/facebook-auth.mjs';
import { dayMs, mapInsights, matchReel, metrics, scheduledTime } from '../server/lib/facebook-reels.mjs';
import { catalog, fixture, login } from './fixtures.mjs';
import { appSecret, defaultInsights, fakeFacebook, longToken, otherToken, pageToken, shortToken } from './fake-facebook.mjs';

const authPath = '/api/connect/facebook';
const fakeSecrets = [appSecret, pageToken, otherToken, longToken, shortToken];
const expectedScopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts',
  'pages_read_user_content', 'pages_manage_engagement', 'read_insights'];
const expectedVersion = 'v27.0';

async function manager(t, options) {
  const fake = await fakeFacebook(options);
  t.after(() => fake.close());
  const app = await fixture(fake.env, { localPublic: true });
  t.after(() => app.close());
  const cookie = (await login(app.base)).headers.get('set-cookie').split(';')[0];
  function call(path, method = 'GET', body, useCookie = cookie) {
    return fetch(app.base + path, { method, redirect: 'manual', headers: { cookie: useCookie,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'X-DLV': '1' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  }
  async function begin() {
    const start = await call(authPath + '/start');
    assert.equal(start.status, 303);
    return new URL(start.headers.get('location'));
  }
  function callback(state, extras = { code: 'fake-code' }, useCookie) {
    return call(authPath + '/callback?' + new URLSearchParams({ state, ...extras }), 'GET', undefined, useCookie);
  }
  async function connect() {
    const result = await callback((await begin()).searchParams.get('state'));
    assert.equal(result.status, 303);
    return result.headers.get('location');
  }
  const connections = async () => (await call('/api/connections')).json();
  return { fake, app, call, begin, callback, connect, connections };
}

test('encrypts tokens with randomized authenticated encryption and rejects tampering', () => {
  const key = randomBytes(32);
  const vault = tokenVault(key);
  const value = vault.encrypt(pageToken);
  assert.notEqual(vault.encrypt(pageToken), value);
  assert.ok(!value.includes(pageToken));
  assert.equal(tokenVault(key).decrypt(value), pageToken);
  const bytes = Buffer.from(value, 'base64url');
  bytes[28] ^= 1;
  assert.throws(() => vault.decrypt(bytes.toString('base64url')));
  assert.throws(() => tokenVault(randomBytes(32)).decrypt(value));
});

test('binds signed OAuth state to the owner session, expires in 10 minutes and consumes once', () => {
  let now = Date.now();
  const state = oauthState(randomBytes(32), () => now);
  const first = state.create('owner');
  assert.equal(state.consume('another-session', first), false);
  const [expiry, nonce, signature] = first.split('.');
  assert.equal(+expiry, now + stateLifetime);
  const tamper = signature[0] === 'A' ? 'B' : 'A';
  assert.equal(state.consume('owner', `${expiry}.${nonce}.${tamper}${signature.slice(1)}`), false);
  now += stateLifetime - 1;
  assert.equal(state.consume('owner', first), true);
  assert.equal(state.consume('owner', first), false);
  const second = state.create('owner');
  now += stateLifetime;
  assert.equal(state.consume('owner', second), false);
});

test('exchanges code then long-lived token, offers a session-bound Page picker, encrypts the selected token and disconnects', async t => {
  const { app, fake, call, begin, callback, connections } = await manager(t);
  assert.equal((await call(authPath + '/start', 'GET', undefined, '')).status, 401);
  const dialog = await begin();
  assert.equal(dialog.pathname, `/${expectedVersion}/dialog/oauth`);
  assert.equal(dialog.origin, fake.base);
  assert.equal(dialog.searchParams.get('response_type'), 'code');
  assert.equal(dialog.searchParams.get('redirect_uri'), app.base + authPath + '/callback');
  assert.deepEqual(dialog.searchParams.get('scope').split(','), expectedScopes);
  const state = dialog.searchParams.get('state');
  const other = (await login(app.base)).headers.get('set-cookie').split(';')[0];
  assert.match((await callback(state, { code: 'fake-code' }, other)).headers.get('location'), /facebook=state/);
  assert.match((await callback(state)).headers.get('location'), /facebook=pick/);
  assert.match((await callback(state)).headers.get('location'), /facebook=state/);
  const [exchange, extend, permissions, accounts] = fake.calls;
  assert.equal(exchange.query.redirect_uri, app.base + authPath + '/callback');
  assert.equal(exchange.query.code, 'fake-code');
  assert.equal(extend.query.grant_type, 'fb_exchange_token');
  assert.equal(extend.query.fb_exchange_token, shortToken);
  assert.equal(permissions.path, '/me/permissions');
  assert.equal(accounts.path, '/me/accounts');
  assert.equal(accounts.auth, 'Bearer ' + longToken);
  assert.equal(accounts.query.appsecret_proof, createHmac('sha256', appSecret).update(longToken).digest('hex'));
  const picker = await connections();
  assert.deepEqual(picker.facebook.pages, [{ id: '101', name: 'DeskLab Page' }, { id: '102', name: 'Trang khác' }]);
  assert.equal(picker.facebook.connected, false);
  assert.equal((await (await call('/api/connections', 'GET', undefined, other)).json()).facebook.pages.length, 0);
  assert.equal((await call(authPath + '/page', 'POST', { page_id: '999' })).status, 400);
  const response = await call(authPath + '/page', 'POST', { page_id: '101' });
  assert.equal(response.status, 200);
  const connected = await response.json();
  assert.equal(connected.connected, true);
  assert.deepEqual(connected.page, { id: '101', name: 'DeskLab Page' });
  const dbPath = join(app.DATA_DIR, 'manager.db');
  const db = new DatabaseSync(dbPath);
  try {
    const row = db.prepare('SELECT * FROM tokens').get();
    assert.deepEqual(JSON.parse(row.scopes), expectedScopes);
    assert.equal(row.account_id, '101');
    const key = await readFile(join(app.DATA_DIR, 'secret.key'));
    assert.equal(tokenVault(key).decrypt(row.token_enc), pageToken);
    const bytes = await readFile(dbPath);
    for (const secret of fakeSecrets) {
      assert.equal(bytes.includes(secret), false);
      assert.ok(!JSON.stringify(picker).includes(secret));
      assert.ok(!JSON.stringify(connected).includes(secret));
    }
    assert.equal((await call(authPath + '/disconnect', 'POST', {})).status, 200);
    assert.equal(db.prepare('SELECT count(*) AS n FROM tokens').get().n, 0);
    assert.equal((await connections()).facebook.connected, false);
  } finally { db.close(); }
});

test('matches Reels by external ID, tracking content, DeskLab URL and pasted Facebook URL in priority order', () => {
  const videos = catalog.videos.slice(0, 4).map(v => ({ ...v, posts: [] }));
  const [first, second, third, fourth] = videos;
  const linked = { id: 7, platform: 'facebook', external_id: '123', video_id: first.id };
  const pasted = { id: 8, platform: 'facebook', url: 'https://m.facebook.com/watch/?v=456&ref=x', video_id: fourth.id };
  first.posts.push(linked);
  fourth.posts.push(pasted);
  const reel = { id: '123', url: 'https://facebook.com/reel/456/', description: `utm_content=fb-${second.id}` };
  assert.deepEqual(matchReel(reel, videos), { videoId: first.id, post: linked });
  assert.equal(matchReel({ ...reel, id: '456' }, videos).videoId, second.id);
  const deskLab = `Luyện thử miễn phí: https://desklab.yan.io.vn/tinh-huong/${third.slug}/.`;
  assert.equal(matchReel({ ...reel, id: '456', description: deskLab }, videos).videoId, third.id);
  assert.deepEqual(matchReel({ ...reel, id: '456', description: '' }, videos), { videoId: fourth.id, post: pasted });
  assert.equal(matchReel({ id: '999', url: 'https://facebook.com/reel/999/', description: 'Reel mới' }, videos), null);
});

test('paginates Reels, maps lifetime insights, links unmatched posts and sanitizes invalid-token errors', async t => {
  const reels = [{ id: '300', description: 'https://desklab.yan.io.vn/?utm_content=fb-02', created_time: '2026-11-30T02:00:00Z' },
    { id: '301', description: 'Reel chưa xác định' }];
  const { app, fake, connect, call, connections } = await manager(t, { multiple: false, reels });
  assert.match(await connect(), /facebook=connected/);
  const synced = await (await call('/api/sync/facebook', 'POST', {})).json();
  assert.equal(synced.sync_status, 'ok');
  assert.equal(synced.unmatched[0].id, '301');
  const [, after] = fake.calls.filter(call => call.path === '/101/video_reels');
  assert.equal(after.query.after, 'more');
  assert.equal(after.query.access_token, undefined);
  const insights = fake.calls.find(call => call.path === '/300/video_insights');
  assert.equal(insights.query.period, 'lifetime');
  assert.deepEqual(insights.query.metric.split(','), metrics);
  const db = new DatabaseSync(join(app.DATA_DIR, 'manager.db'));
  try {
    const post = db.prepare("SELECT * FROM posts WHERE external_id = '300'").get();
    assert.equal(post.video_id, '02');
    const [snapshot] = await (await call(`/api/posts/${post.id}/stats`)).json();
    assert.equal(snapshot.source, 'api');
    assert.deepEqual([snapshot.views, snapshot.likes, snapshot.comments, snapshot.shares, snapshot.reach], [12300, 32, 7, 3, 8700]);
    assert.equal(JSON.parse(snapshot.extra_json).blue_reels_play_count, 12000);
    assert.equal(mapInsights(defaultInsights.slice(1), snapshot.taken_at).views, 12000);
    assert.equal(mapInsights(defaultInsights.slice(2), snapshot.taken_at), null);
    const today = await (await call('/api/stats/summary?range=all')).json();
    assert.equal(today.kpis.fb_views, 12300);
    const linked = await call(authPath + '/link', 'POST', { reel_id: '301', video_id: '03' });
    assert.equal(linked.status, 200);
    assert.deepEqual((await linked.json()).unmatched, []);
    assert.equal(db.prepare("SELECT video_id FROM posts WHERE external_id = '301'").get().video_id, '03');
    const logged = [];
    t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
    fake.invalidate();
    const failure = await (await call('/api/sync/facebook', 'POST', {})).json();
    assert.equal(failure.needs_reconnect, true);
    assert.equal(failure.connected, false);
    assert.match(failure.sync_message, /kết nối lại/);
    assert.equal((await connections()).facebook.needs_reconnect, true);
    const entries = db.prepare("SELECT status, message FROM sync_log WHERE provider = 'facebook' ORDER BY id").all();
    assert.deepEqual(entries.map(row => row.status), ['ok', 'error']);
    for (const secret of fakeSecrets) assert.ok(!JSON.stringify([failure, entries, logged]).includes(secret));
  } finally { db.close(); }
});

const localDate = ms => new Date(ms + 7 * 3_600_000).toISOString().slice(0, 16);

test('publishes and schedules Reels with hosted media, survives duplicate submits and polls processing', async t => {
  const { app, fake, connect, call, connections } = await manager(t, { multiple: false, verifyMedia: true });
  await connect();
  const video = catalog.videos.find(video => video.id === '02');
  for (const file of [video.sfx, video.voice]) {
    const path = join(app.MEDIA_DIR, file.slice(6));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'fake video bytes');
  }
  const endpoint = '/api/videos/02/facebook/publish';
  const nowInput = { request_id: 'publish-first-request', mode: 'now', version: 'sfx' };
  assert.equal((await call('/api/videos/00/facebook/publish', 'POST', { ...nowInput, version: 'voice' })).status, 400);
  const duplicate = await Promise.all([call(endpoint, 'POST', nowInput), call(endpoint, 'POST', nowInput)]);
  assert.ok(duplicate.some(response => response.status === 201));
  const first = await duplicate.find(response => response.status === 201).json();
  assert.equal(first.status, 'published');
  assert.equal(first.source, 'api');
  assert.equal(first.version, 'sfx');
  const retried = await (await call(endpoint, 'POST', nowInput)).json();
  assert.equal(retried.id, first.id);
  const scheduled = localDate(Date.now() + 3_600_000);
  const second = await (await call(endpoint, 'POST', {
    request_id: 'publish-second-request', mode: 'schedule', version: 'voice', scheduled_at: scheduled, description: 'Mô tả Reel #DeskLab',
  })).json();
  assert.equal(second.status, 'scheduled');
  assert.equal(second.version, 'voice');
  assert.equal(second.scheduled_at, new Date(scheduled + ':00+07:00').toISOString());
  const flows = fake.calls.filter(call => call.method === 'POST');
  assert.deepEqual(flows.map(call => call.form.upload_phase ?? 'upload'), ['start', 'upload', 'finish', 'start', 'upload', 'finish']);
  assert.equal(flows[1].auth, 'OAuth ' + pageToken);
  assert.equal(flows[1].fileUrl, app.base + '/' + video.sfx.split('/').map(encodeURIComponent).join('/'));
  assert.equal(flows[4].fileUrl, app.base + '/' + video.voice.split('/').map(encodeURIComponent).join('/'));
  assert.equal(flows[2].form.video_state, 'PUBLISHED');
  assert.equal(flows[2].form.scheduled_publish_time, undefined);
  assert.match(flows[2].form.description, /Luyện thử miễn phí: .*utm_content=fb-02/);
  assert.equal(flows[5].form.description, 'Mô tả Reel #DeskLab');
  assert.equal(flows[5].form.video_state, 'SCHEDULED');
  assert.equal(flows[5].form.scheduled_publish_time, String(Date.parse(second.scheduled_at) / 1000));
  const processing = await (await call(`${authPath}/posts/${first.id}/status`)).json();
  assert.equal(processing.processing_status, 'published');
  assert.equal(fake.calls.at(-1).query.fields, 'status');
  assert.equal((await connections()).facebook.publish_count, 2);
});

test('validates the Vietnam schedule window and enforces the rolling publish log limit', async t => {
  const { app, fake, connect, call, connections } = await manager(t, { multiple: false });
  await connect();
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.throws(() => scheduledTime(localDate(now + 10 * 60_000), now), /10 phút/);
  assert.equal(scheduledTime('2026-12-01T07:11', now), '2026-12-01T00:11:00.000Z');
  assert.equal(scheduledTime(localDate(now + 29 * dayMs), now), '2026-12-30T00:00:00.000Z');
  assert.throws(() => scheduledTime(localDate(now + 29 * dayMs + 60_000), now), /29 ngày/);
  assert.throws(() => scheduledTime('2026-11-31T08:00', now), /29 ngày/);
  const endpoint = '/api/videos/02/facebook/publish';
  const body = { request_id: 'publish-validation-request', version: 'silent', mode: 'schedule' };
  assert.equal((await call(endpoint, 'POST', { ...body, scheduled_at: localDate(Date.now()) })).status, 400);
  const db = new DatabaseSync(join(app.DATA_DIR, 'manager.db'));
  try {
    const add = db.prepare(`INSERT INTO facebook_publishes (account_id, request_id, video_id, started_at, publish_at, status)
      VALUES ('101', ?, '02', ?, ?, 'ok')`);
    const started = new Date().toISOString();
    const future = new Date(Date.now() + 2 * dayMs).toISOString();
    for (let i = 0; i < 30; i++) add.run(`previous-${i}`, started, future);
    assert.equal((await connections()).facebook.publish_count, 30);
    assert.equal((await call(endpoint, 'POST', { ...body, mode: 'now' })).status, 429);
    db.prepare('UPDATE facebook_publishes SET started_at = ?').run(new Date(Date.now() - 2 * dayMs).toISOString());
    assert.equal((await connections()).facebook.publish_count, 0);
    assert.equal((await call(endpoint, 'POST', { ...body, scheduled_at: localDate(Date.parse(future)) })).status, 429);
    assert.equal(fake.calls.filter(call => call.method === 'POST').length, 0);
  } finally { db.close(); }
});

test('keeps the uploaded voice version when recovering a Facebook publish after an uncertain response', async t => {
  let finished;
  const { call, connect, fake } = await manager(t, { multiple: false, reply({ form, path, query }) {
    if (form.upload_phase === 'finish') {
      finished = form.video_id;
      return [503, {}];
    }
    if (finished && path === `/${finished}` && query.fields === 'status') {
      return [200, { status: { video_status: 'ready', publishing_phase: { publish_status: 'published' } } }];
    }
    return null;
  } });
  await connect();
  const endpoint = '/api/videos/02/facebook/publish';
  const input = { request_id: 'recover-voice-publish', mode: 'now', version: 'voice' };
  assert.equal((await call(endpoint, 'POST', input)).status, 502);
  const retry = await call(endpoint, 'POST', { ...input, version: 'sfx' });
  assert.equal(retry.status, 201);
  const recovered = await retry.json();
  assert.equal(recovered.version, 'voice');
  assert.equal(recovered.status, 'published');
  assert.equal(fake.calls.filter(call => call.fileUrl).length, 1);
});

test('serves Vietnamese privacy and terms with English summaries publicly even without a manager password', async t => {
  const app = await fixture({ MANAGER_PASSWORD: undefined });
  t.after(() => app.close());
  for (const name of ['privacy', 'terms']) {
    const response = await fetch(app.base + '/' + name, { redirect: 'manual' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('x-robots-tag'), /noindex/);
    assert.match(await response.text(), /Ngắt kết nối[\s\S]*English summary/);
  }
});

test('shows dashboard deltas and view history from manual snapshots when Umami is hidden', async t => {
  const { call, connections } = await manager(t);
  assert.equal((await connections()).umami.visible, false);
  const old = new Date(Date.now() - 8 * dayMs).toISOString();
  const post = await (await call('/api/videos/02/posts', 'POST', { platform: 'tiktok', posted_at: old })).json();
  const snapshots = `/api/posts/${post.id}/stats`;
  await call(snapshots, 'POST', { views: 1000, likes: 5, comments: 2, shares: 1, taken_at: old });
  await call(snapshots, 'POST', { views: 12300, likes: 17, comments: 4, shares: 3 });
  const dashboard = await (await call('/api/stats/dashboard')).json();
  assert.deepEqual(dashboard.dashboard.kpis, { tt_views: 12300, fb_views: null, likes: 17, comments: 4, shares: 3, posted: 1 });
  assert.deepEqual(dashboard.dashboard.week, { tt_views: 11300, fb_views: null, likes: 12, comments: 2, shares: 2, posted: 0 });
  assert.deepEqual(dashboard.performance['02'].tiktok, { posted: true, views: 12300, likes: 17, delta: 11300 });
  const summary = await (await call('/api/stats/summary?range=all')).json();
  assert.equal(summary.web, false);
  assert.equal(summary.kpis.tt_web, undefined);
  assert.equal(summary.rows[2].web_rate, undefined);
  assert.equal(summary.series[0].tt, 1000);
  assert.equal(summary.series.at(-1).tt, 12300);
  assert.doesNotMatch(await (await call('/api/export.csv')).text(), /luot_vao_web/);
});

test('when Facebook cannot fetch file_url (robots.txt), the same upload session gets the file bytes from the media folder', async t => {
  const refused = [422, { debug_info: { retriable: false, type: 'FileUrlProcessingError',
    message: 'Unable to fetch media from URL, got status code: 403 Restricted by robots.txt' } }];
  const { app, fake, connect, call } = await manager(t, {
    multiple: false, reply: call => call.path.startsWith('/video-upload/') && call.fileUrl ? refused : null,
  });
  await connect();
  const video = catalog.videos.find(video => video.id === '02');
  const path = join(app.MEDIA_DIR, video.voice.slice(6));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, 'fake voice video bytes');
  const response = await call('/api/videos/02/facebook/publish', 'POST', {
    request_id: 'fallback-bytes-request', mode: 'schedule', version: 'voice', scheduled_at: localDate(Date.now() + 3_600_000),
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, 'scheduled');
  const uploads = fake.calls.filter(call => call.path.startsWith('/video-upload/'));
  assert.equal(uploads.length, 2);
  assert.ok(uploads[0].fileUrl);
  assert.equal(uploads[1].path, uploads[0].path);
  assert.equal(uploads[1].fileUrl, undefined);
  assert.equal(uploads[1].offset, '0');
  assert.equal(uploads[1].bytes.toString(), 'fake voice video bytes');
  assert.equal(uploads[1].fileSize, String(Buffer.byteLength('fake voice video bytes')));
});

test('when Meta rejects the retired reach metric, sync retries without it and still saves views', async t => {
  const reels = [{ id: '310', description: 'https://desklab.yan.io.vn/?utm_content=fb-02', created_time: '2026-12-05T02:00:00Z' }];
  const reply = call => /^\/\d+\/video_insights$/.test(call.path) && call.query.metric?.split(',').includes('post_impressions_unique')
    ? [400, { error: { code: 100, message: '(#100) The value must be a valid insights metric' } }] : null;
  const { app, fake, connect, call } = await manager(t, { multiple: false, reels, reply });
  assert.match(await connect(), /facebook=connected/);
  const synced = await (await call('/api/sync/facebook', 'POST', {})).json();
  assert.equal(synced.sync_status, 'ok');
  const asks = fake.calls.filter(item => item.path === '/310/video_insights').map(item => item.query.metric.split(','));
  assert.deepEqual(asks, [metrics, metrics.filter(name => name !== 'post_impressions_unique')]);
  const db = new DatabaseSync(join(app.DATA_DIR, 'manager.db'));
  try {
    const post = db.prepare("SELECT id FROM posts WHERE external_id = '310'").get();
    const [snapshot] = await (await call(`/api/posts/${post.id}/stats`)).json();
    assert.equal(snapshot.views, 12300);
  } finally { db.close(); }
});
