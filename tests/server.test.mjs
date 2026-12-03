import assert from 'node:assert/strict';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../server/lib/db.mjs';
import { dayWindow, shiftDay, vietnamDay } from '../server/lib/dates.mjs';
import { trackingLinks } from '../server/lib/links.mjs';
import { createUmami } from '../server/lib/umami.mjs';
import { catalog, fakeUmami, fixture, login, password } from './fixtures.mjs';

async function app(t, env) {
  const instance = await fixture(env);
  t.after(() => instance.close());
  return instance;
}

async function session(t, env) {
  const instance = await app(t, env);
  const signed = await login(instance.base);
  assert.equal(signed.status, 303);
  const cookie = signed.headers.get('set-cookie').split(';')[0];
  const call = (path, method = 'GET', body) => fetch(instance.base + path, {
    method,
    headers: body === undefined ? { cookie } : { cookie, 'Content-Type': 'application/json', 'X-DLV': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { ...instance, cookie, call };
}

function rawStatus(base, path) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request({ hostname, port, path }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}

test('fails closed for all protected routes without a password', async t => {
  const { base } = await app(t, { MANAGER_PASSWORD: '' });
  for (const path of ['/', '/index.html', '/manager.js', '/manager-data.js', '/logout', '/unknown']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 503);
    assert.match(await response.text(), /Trang quản lý chưa đặt mật khẩu\. Chủ trang cần đặt biến MANAGER_PASSWORD trong Coolify rồi deploy lại\./);
  }
  const api = await fetch(`${base}/api/videos`);
  assert.equal(api.status, 503);
  assert.match((await api.json()).error, /Chủ trang cần đặt biến MANAGER_PASSWORD/);
  assert.equal((await fetch(`${base}/login`)).status, 200);
  assert.equal((await login(base)).status, 503);
  assert.equal((await fetch(`${base}/style.css`)).status, 200);
  const health = await fetch(`${base}/healthz`);
  assert.equal(await health.text(), 'ok');
  assert.equal(health.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  // Facebook's Reel file_url fetcher honours robots.txt: it must be public and allow /media/ only.
  const robots = await fetch(`${base}/robots.txt`, { redirect: 'manual' });
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), 'User-agent: *\nAllow: /media/\nDisallow: /\n');
});

test('signs in with a correct password, rejects a wrong password and clears the cookie at logout', async t => {
  const { base, DATA_DIR } = await app(t, { NODE_ENV: 'production' });
  const protectedPage = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(protectedPage.status, 303);
  assert.equal(protectedPage.headers.get('location'), '/login');
  const wrong = await login(base, 'wrong');
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.match(await wrong.text(), /Mật khẩu không đúng/);
  const local = await login(base);
  assert.doesNotMatch(local.headers.get('set-cookie'), /; Secure/);
  const signed = await login(base, password, { 'X-Forwarded-Proto': 'https' });
  assert.equal(signed.status, 303);
  assert.equal(signed.headers.get('location'), '/');
  const setCookie = signed.headers.get('set-cookie');
  assert.match(setCookie, /^dlv_session=.*; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const cookie = setCookie.split(';')[0];
  const headers = { cookie };
  assert.equal((await fetch(`${base}/`, { headers })).status, 200);
  assert.equal((await fetch(`${base}/api/me`, { headers })).status, 200);
  const logout = await fetch(`${base}/logout`, { method: 'POST', redirect: 'manual', headers });
  assert.equal(logout.headers.get('location'), '/login');
  assert.match(logout.headers.get('set-cookie'), /^dlv_session=;.*Max-Age=0/);
  const key = await stat(join(DATA_DIR, 'secret.key'));
  assert.equal(key.size, 32);
  if (process.platform !== 'win32') assert.equal(key.mode & 0o777, 0o600);
});

test('locks out the last forwarded hop (added by our proxy) for 15 minutes on the fifth failed login', async t => {
  const { base } = await app(t);
  const headers = { 'X-Forwarded-For': '192.0.2.1, 192.0.2.2' };
  for (let attempt = 0; attempt < 4; attempt++) assert.equal((await login(base, 'wrong', headers)).status, 401);
  const locked = await login(base, 'wrong', headers);
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('retry-after'), '900');
  assert.match(await locked.text(), /sau 15 phút/);
  assert.equal((await login(base, password, { 'X-Forwarded-For': '198.51.100.9, 192.0.2.2' })).status, 429);
  assert.equal((await login(base, password, { 'X-Forwarded-For': '192.0.2.1' })).status, 303);
});

test('rejects a tampered session cookie', async t => {
  const { base, cookie } = await session(t);
  const tampered = cookie.slice(0, -1) + (cookie.endsWith('x') ? 'y' : 'x');
  const response = await fetch(`${base}/api/me`, { headers: { cookie: tampered } });
  assert.equal(response.status, 401);
});

test('requires the CSRF header, JSON and a body of at most 64 KB', async t => {
  const { base, cookie, call } = await session(t);
  const path = `${base}/api/videos/00/note`;
  const noHeader = await fetch(path, { method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const wrongType = await fetch(path, { method: 'PUT', headers: { cookie, 'X-DLV': '1' }, body: 'memo' });
  assert.equal(wrongType.status, 415);
  assert.equal((await call('/api/videos/00/note', 'PUT', { memo: 'x'.repeat(65_536) })).status, 413);
  assert.equal((await call('/api/videos/00/note', 'PUT', { memo: 'x'.repeat(65_525) })).status, 200);
});

test('serves media bytes, suffix ranges, HEAD and unsatisfiable ranges publicly', async t => {
  const { base, MEDIA_DIR } = await app(t, { MANAGER_PASSWORD: '' });
  await writeFile(join(MEDIA_DIR, 'clip.mp4'), '0123456789');
  const url = `${base}/media/clip.mp4`;
  const complete = await fetch(url);
  assert.equal(complete.status, 200);
  assert.equal(complete.headers.get('content-type'), 'video/mp4');
  assert.equal(complete.headers.get('cache-control'), 'public, max-age=604800');
  assert.equal(complete.headers.get('accept-ranges'), 'bytes');
  assert.equal(await complete.text(), '0123456789');
  const partial = await fetch(url, { headers: { Range: 'bytes=3-5' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 3-5/10');
  assert.equal(await partial.text(), '345');
  const suffix = await fetch(url, { headers: { Range: 'bytes=-2' } });
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), '89');
  const head = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=8-' } });
  assert.equal(head.status, 206);
  assert.equal(head.headers.get('content-length'), '2');
  assert.equal(await head.text(), '');
  const invalid = await fetch(url, { headers: { Range: 'bytes=20-21' } });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */10');
});

test('blocks raw and encoded traversal paths outside the media and static roots', async t => {
  const { base, cookie } = await session(t);
  for (const path of ['/media/../test-data/secret.key', '/media/%2e%2e/test-data/secret.key',
    '/media/..%2ftest-data/secret.key', '/media/..%5ctest-data/secret.key', '/media/%00']) {
    assert.equal(await rawStatus(base, path), 404, path);
  }
  assert.equal((await fetch(`${base}/server/server.mjs`, { headers: { cookie } })).status, 404);
});

test('migrates V1a data and upserts catalog metadata in source order while preserving notes and posts', async t => {
  const { call, DATA_DIR } = await session(t);
  const data = await (await call('/api/videos')).json();
  assert.deepEqual(data.videos.map(v => v.id), catalog.videos.map(v => v.id));
  assert.deepEqual(data.videos.map(v => v.voice), catalog.videos.map(v => v.voice ?? null));
  assert.equal(data.videos[0].voice, null);
  await call('/api/videos/00/note', 'PUT', { memo: 'Keep' });
  await call('/api/videos/00/posts', 'POST', { platform: 'facebook' });
  const db = new DatabaseSync(join(DATA_DIR, 'manager.db'));
  db.exec('DROP TABLE umami_days; DROP TABLE web_visits; DROP TABLE stats_snapshots; DELETE FROM migrations WHERE version = 2');
  db.close();
  const [first, second] = catalog.videos;
  const store = openStore(DATA_DIR, { videos: [second, { ...first, title: 'Updated title' }] });
  try {
    const rows = store.videos();
    assert.deepEqual(rows.map(v => v.id), ['01', '00']);
    assert.equal(rows[1].title, 'Updated title');
    assert.equal(rows[1].memo, 'Keep');
    assert.equal(rows[1].posts[0].platform, 'facebook');
    assert.equal(store.addStats(rows[1].posts[0].id, {
      taken_at: '2026-12-01T00:00:00.000Z', views: 1, likes: null, comments: null, shares: null,
    }).views, 1);
  } finally { store.close(); }
  const migrated = new DatabaseSync(join(DATA_DIR, 'manager.db'));
  try { assert.deepEqual(migrated.prepare('SELECT version FROM migrations ORDER BY version').all().map(row => row.version), [1, 2, 3, 4, 5]); }
  finally { migrated.close(); }
});

test('upgrades the previous schema with voice paths and preserves known TikTok versions', async t => {
  const { call, DATA_DIR } = await session(t);
  const create = async platform => (await call('/api/videos/01/posts', 'POST', { platform })).json();
  const legacy = await create('facebook');
  const draft = await create('tiktok');
  const db = new DatabaseSync(join(DATA_DIR, 'manager.db'));
  try {
    db.exec(`ALTER TABLE videos DROP COLUMN voice;
      ALTER TABLE posts DROP COLUMN version;
      ALTER TABLE facebook_publishes DROP COLUMN version;
      DELETE FROM migrations WHERE version = 5;`);
    db.prepare("UPDATE posts SET source = 'api', status = 'draft' WHERE id = ?").run(draft.id);
    db.prepare("INSERT INTO tiktok_uploads VALUES ('account', 'request', '01', 'sfx', ?, 'publish')").run(draft.id);
  } finally { db.close(); }
  const store = openStore(DATA_DIR, catalog);
  try {
    assert.equal(store.videos()[1].voice, catalog.videos[1].voice);
    assert.equal(store.post(legacy.id).version, null);
    assert.equal(store.post(draft.id).version, 'sfx');
  } finally { store.close(); }
});

test('creates, lists, updates and deletes multiple posts for the same platform', async t => {
  const { call } = await session(t);
  const response = await call('/api/videos/00/posts', 'POST', { platform: 'tiktok', version: 'silent', posted_at: '2026-12-01', url: 'https://example.test/a' });
  assert.equal(response.status, 201);
  const post = await response.json();
  assert.equal(post.status, 'published');
  assert.equal(post.source, 'manual');
  assert.equal(post.version, 'silent');
  assert.equal(post.posted_at, '2026-12-01T00:00:00.000Z');
  assert.equal((await call('/api/videos/00/posts', 'POST', { platform: 'tiktok' })).status, 201);
  const changed = await (await call(`/api/posts/${post.id}`, 'PATCH', { url: 'https://example.test/b', posted_at: '2026-12-02', note: 'new', external_id: 'abc' })).json();
  assert.equal(changed.url, 'https://example.test/b');
  assert.equal(changed.note, 'new');
  assert.equal(changed.external_id, 'abc');
  assert.equal(changed.posted_at, '2026-12-02T00:00:00.000Z');
  assert.equal(changed.version, 'silent');
  assert.equal((await call(`/api/posts/${post.id}`, 'PATCH', { version: 'sfx-extra' })).status, 400);
  assert.equal((await (await call(`/api/posts/${post.id}`, 'PATCH', { version: null })).json()).version, null);
  assert.equal((await (await call('/api/videos')).json()).videos[0].posts.length, 2);
  assert.equal((await call(`/api/posts/${post.id}`, 'DELETE', {})).status, 204);
  assert.equal((await call(`/api/posts/${post.id}`, 'DELETE', {})).status, 404);
  assert.equal((await (await call('/api/videos')).json()).videos[0].posts.length, 1);
  assert.equal((await call('/api/videos/00/posts', 'POST', { platform: 'other' })).status, 400);
});

test('imports legacy status idempotently and fills only missing platforms and note fields', async t => {
  const { call } = await session(t);
  await call('/api/videos/00/note', 'PUT', { memo: 'server memo' });
  await call('/api/videos/00/posts', 'POST', { platform: 'tiktok', posted_at: '2026-12-03' });
  const input = { status: { '00': { tiktok: '2026-12-01T17:00:00.000Z', facebook: '2026-12-02T09:00:00.000Z', memo: 'local memo', caption: 'local caption' } } };
  const once = await (await call('/api/import-local', 'POST', input)).json();
  const again = await (await call('/api/import-local', 'POST', input)).json();
  assert.deepEqual(once, { posts: 1, notes: 1 });
  assert.deepEqual(again, { posts: 0, notes: 0 });
  const [video] = (await (await call('/api/videos')).json()).videos;
  assert.equal(video.memo, 'server memo');
  assert.equal(video.caption_override, 'local caption');
  assert.deepEqual(video.posts.map(p => [p.platform, p.posted_at]), [
    ['tiktok', '2026-12-03T00:00:00.000Z'], ['facebook', '2026-12-02T09:00:00.000Z'],
  ]);
});

test('exports UTF-8 BOM CSV with one row per video, posted dates, links and memo', async t => {
  const { call } = await session(t);
  await call('/api/videos/00/note', 'PUT', { memo: 'Có "ghi chú", mới' });
  await call('/api/videos/00/posts', 'POST', { platform: 'tiktok', url: 'https://example.test/t', posted_at: '2026-12-01' });
  await call('/api/videos/00/posts', 'POST', { platform: 'facebook', url: 'https://example.test/f', posted_at: '2026-12-03' });
  const response = await call('/api/export.csv');
  assert.match(response.headers.get('content-type'), /^text\/csv/);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
  const rows = bytes.subarray(3).toString('utf8').trimEnd().split('\r\n');
  assert.equal(rows.length, catalog.videos.length + 1);
  assert.match(rows[1], /^"00".*,"2026-12-01","https:\/\/example\.test\/t","2026-12-03","https:\/\/example\.test\/f","Có ""ghi chú"", mới"(?:,""){4}$/);
});

test('builds case, launch and bio UTM links with platform-specific content values', async t => {
  const { call } = await session(t);
  const { videos, bio } = await (await call('/api/videos')).json();
  const root = 'https://desklab.yan.io.vn';
  assert.equal(videos[0].links.tiktok, `${root}/tinh-huong/${catalog.videos[0].slug}?utm_source=tiktok&utm_medium=social&utm_campaign=launch&utm_content=tt-00`);
  assert.equal(videos[1].links.facebook, `${root}/tinh-huong/${catalog.videos[1].slug}?utm_source=facebook&utm_medium=social&utm_campaign=cases&utm_content=fb-01`);
  assert.equal(bio.tiktok, `${root}/?utm_source=tiktok&utm_medium=social&utm_campaign=cases&utm_content=tt-bio`);
  assert.equal(bio.facebook, `${root}/?utm_source=facebook&utm_medium=social&utm_campaign=cases&utm_content=fb-bio`);
  assert.match(trackingLinks({ id: '99', slug: 'có dấu' }).tiktok, /\/tinh-huong\/c%C3%B3%20d%E1%BA%A5u\?/);
});

test('shows connection booleans without leaking configured values', async t => {
  const { base, call, cookie } = await session(t, { UMAMI_USERNAME: 'private-user', META_APP_ID: 'private-app', TIKTOK_CLIENT_KEY: '' });
  const body = await (await call('/api/connections')).text();
  assert.doesNotMatch(body, /private-/);
  const umami = { configured: false, rows: 0, last_sync_at: null, status: 'not_configured', message: null };
  const connections = JSON.parse(body);
  assert.deepEqual(connections.umami, { ...umami, visible: true });
  assert.equal(connections.facebook.configured, false);
  assert.equal(connections.facebook.connected, false);
  assert.equal(connections.tiktok.configured, false);
  assert.equal(connections.tiktok.connected, false);
  const sync = await fetch(`${base}/api/sync/umami`, { method: 'POST', headers: { cookie, 'X-DLV': '1' } });
  assert.deepEqual(await sync.json(), umami);
});

test('writes daily backups of posts, notes and snapshots and retains 14 dates', async t => {
  const { call, DATA_DIR } = await session(t);
  const directory = join(DATA_DIR, 'backups');
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(await readdir(directory), [`${today}.json`]);
  await call('/api/videos/00/note', 'PUT', { memo: 'backup memo' });
  const post = await (await call('/api/videos/00/posts', 'POST', { platform: 'facebook' })).json();
  await call(`/api/posts/${post.id}/stats`, 'POST', { views: 12 });
  const store = openStore(DATA_DIR, catalog);
  try {
    for (let offset = 16; offset >= 0; offset--) {
      store.backup(new Date(Date.parse(today) - offset * 86_400_000).toISOString().slice(0, 10));
    }
  } finally { store.close(); }
  assert.equal((await readdir(directory)).length, 14);
  const { posts, notes, stats_snapshots } = JSON.parse(await readFile(join(directory, `${today}.json`), 'utf8'));
  assert.equal(posts[0].platform, 'facebook');
  assert.equal(notes[0].memo, 'backup memo');
  assert.equal(stats_snapshots[0].views, 12);
});

test('validates, creates, lists and deletes manual snapshots and cascades post deletion', async t => {
  const { call, DATA_DIR } = await session(t);
  const post = await (await call('/api/videos/02/posts', 'POST', { platform: 'tiktok' })).json();
  const path = `/api/posts/${post.id}/stats`;
  assert.equal((await call('/api/posts/999/stats')).status, 404);
  assert.equal((await call('/api/posts/999/stats', 'POST', { views: 0 })).status, 404);
  assert.deepEqual(await (await call(path)).json(), []);
  for (const input of [{}, { views: '1' }, { views: -1 }, { views: 1.5 }, { views: 2 ** 53 },
    { views: 0, likes: null }, { views: 0, comments: -1 }, { views: 0, shares: 0.5 },
    { views: 0, taken_at: '' }, { views: 0, taken_at: '2026-02-29' }]) {
    assert.equal((await call(path, 'POST', input)).status, 400, JSON.stringify(input));
  }
  const response = await call(path, 'POST', { views: 60, likes: 0, comments: 3, shares: 2, taken_at: '2026-02-28', source: 'api' });
  assert.equal(response.status, 201);
  const snapshot = await response.json();
  assert.deepEqual(snapshot, { id: snapshot.id, post_id: post.id, taken_at: '2026-02-27T17:00:00.000Z',
    views: 60, likes: 0, comments: 3, shares: 2, reach: null, extra_json: null, source: 'manual' });
  const before = Date.now();
  const latest = await (await call(path, 'POST', { views: 0 })).json();
  assert.ok(Date.parse(latest.taken_at) >= before);
  assert.equal(latest.likes, null);
  assert.deepEqual(await (await call(path)).json(), [latest, snapshot]);
  assert.equal((await call(`/api/stats/${latest.id}`, 'DELETE', {})).status, 204);
  assert.equal((await call(`/api/stats/${latest.id}`, 'DELETE', {})).status, 404);
  assert.deepEqual(await (await call(path)).json(), [snapshot]);
  assert.equal((await call(`/api/posts/${post.id}`, 'DELETE', {})).status, 204);
  const db = new DatabaseSync(join(DATA_DIR, 'manager.db'));
  try { assert.equal(db.prepare('SELECT COUNT(*) AS total FROM stats_snapshots').get().total, 0); }
  finally { db.close(); }
});

test('aggregates each post’s latest in-range snapshot and attributed web visits by Vietnam calendar day', async t => {
  const { call, DATA_DIR } = await session(t, { UMAMI_USERNAME: 'umami-available' });
  const now = vietnamDay(new Date());
  const oldest = shiftDay(now, -6);
  const older = shiftDay(now, -7);
  const historic = shiftDay(now, -95);
  const addPost = async (video, platform, version, posted_at = now) =>
    (await call(`/api/videos/${video}/posts`, 'POST', { platform, version, posted_at })).json();
  const addStats = (post, views, taken_at, likes) => call(`/api/posts/${post.id}/stats`, 'POST', { views, taken_at, likes });
  const [tt, repost, fb, old, archived] = await Promise.all([
    addPost('02', 'tiktok', 'voice'), addPost('02', 'tiktok', 'voice', older), addPost('02', 'facebook', 'sfx'),
    addPost('01', 'facebook', 'silent'), addPost('03', 'tiktok', 'voice'), addPost('02', 'facebook', 'voice', older),
  ]);
  await call(`/api/posts/${archived.id}`, 'PATCH', { status: 'archived' });
  for (const [post, views, date, likes] of [[tt, 10, oldest, 1], [tt, 80, now, 6], [tt, 100, now, 8], [repost, 40, now, 2],
    [fb, 60, now, 3], [old, 90, older, 9], [archived, 900, now, 0]]) assert.equal((await addStats(post, views, date, likes)).status, 201);
  const store = openStore(DATA_DIR, catalog);
  try {
    store.saveVisits(oldest, new Map([['tt-02', 2], ['fb-02', 3], ['tt-bio', 4], ['fb-bio', 1], ['newsletter', 99]]), new Date().toISOString());
    store.saveVisits(older, new Map([['fb-01', 9]]), new Date().toISOString());
    store.saveVisits(historic, new Map([['tt-02', 5]]), new Date().toISOString());
    store.saveVisits(now, new Map([['tt-02', 1], ['fb-02', 0]]), new Date().toISOString());
  } finally { store.close(); }
  const summary = async range => (await call(`/api/stats/summary?range=${range}`)).json();
  const week = await summary('7');
  const title = catalog.videos.find(video => video.id === '02').title;
  assert.equal(week.posted, true);
  assert.deepEqual(week.kpis, { tt_views: 140, fb_views: 60, tt_web: 7, fb_web: 4, top_video: { id: '02', title, web: 6 } });
  assert.deepEqual(week.rows.find(row => row.id === '02'), {
    id: '02', title, tt_date: now, fb_date: now, tt_views: 140, fb_views: 60, tt_likes: 10, fb_likes: 3,
    versions: ['sfx', 'voice'],
    likes: 13, comments: null, shares: null, tt_web: 3, fb_web: 3, web_rate: 30,
  });
  assert.equal(week.rows.find(row => row.id === '01').fb_views, null);
  assert.equal(week.rows.find(row => row.id === '03').tt_views, null);
  assert.equal(week.series.length, 7);
  assert.deepEqual(week.series[0], { day: oldest, tt: 6, fb: 4 });
  assert.deepEqual(week.series[1], { day: shiftDay(oldest, 1), tt: null, fb: null });
  assert.deepEqual(week.series.at(-1), { day: now, tt: 1, fb: 0 });
  assert.equal((await summary('30')).kpis.fb_views, 150);
  assert.equal((await summary('90')).kpis.top_video.id, '01');
  assert.equal((await summary('all')).kpis.top_video.id, '02');
  assert.deepEqual(week.by_version, {
    silent: { posts: 0, average_views: null }, sfx: { posts: 1, average_views: 60 },
    voice: { posts: 2, average_views: 70 }, unknown: { posts: 0, average_views: null },
  });
  assert.deepEqual((await summary('30')).by_version.silent, { posts: 1, average_views: 90 });
  const filtered = await summary('7&version=voice');
  assert.deepEqual(filtered.by_version, week.by_version);
  assert.deepEqual(filtered.filtered_rows.map(row => [row.id, row.versions, row.tt_views, row.fb_views]), [['02', ['voice'], 140, null]]);
  assert.equal((await call('/api/stats/summary?version=invalid')).status, 400);
  assert.equal((await call('/api/stats/summary?range=9')).status, 400);
  const csv = (await (await call('/api/export.csv')).text()).split('\r\n');
  assert.match(csv[0], /"tiktok_luot_xem","tiktok_luot_thich","tiktok_luot_vao_web","facebook_luot_xem","facebook_luot_thich","facebook_luot_vao_web"$/);
  assert.match(csv.find(line => line.startsWith('"02"')), /,"140","10","8","60","3","3"$/);
});

test('Umami shares concurrent runs, retries 401 once, uses Vietnam day windows and backfills once across restarts', async t => {
  const retry = 'expired-fake-token';
  let loginCount = 0;
  let views = 2;
  const fake = await fakeUmami(call => {
    if (call.path === '/api/auth/login') return [200, { token: ++loginCount === 1 ? retry : 'fresh-fake-token' }];
    if (call.auth === `Bearer ${retry}`) return [401, { error: retry }];
    return [200, { utm_source: [{ utm: 'tiktok', views: 50 }],
      utm_content: [{ utm: 'tt-02', views }, { utm: 'fb-02', views: 1 }, { utm: 'newsletter', views: 1 }] }];
  });
  t.after(() => fake.close());
  let store;
  t.after(() => store?.close());
  const { DATA_DIR } = await app(t);
  store = openStore(DATA_DIR, catalog);
  const now = () => new Date('2026-03-01T17:00:00.000Z');
  const client = createUmami({ store, env: fake.env, now });
  const reports = () => fake.calls.filter(call => call.path === '/api/reports/utm');
  const [result, shared] = await Promise.all([client.sync(), client.sync()]);
  assert.deepEqual(result, shared);
  assert.equal(result.status, 'ok');
  assert.equal(result.rows, 180);
  assert.equal(reports().length, 61);
  assert.equal(loginCount, 2);
  assert.deepEqual(fake.calls[0], { path: '/api/auth/login', method: 'POST', auth: undefined,
    body: { username: fake.env.UMAMI_USERNAME, password: fake.env.UMAMI_PASSWORD } });
  assert.deepEqual(reports()[0].body, reports()[1].body);
  assert.equal(reports()[1].auth, 'Bearer fresh-fake-token');
  for (const [i, { method, body }] of reports().slice(1).entries()) {
    assert.equal(method, 'POST');
    assert.deepEqual(body, { websiteId: 'fa10d8ad-a609-445e-93f2-14ac92d80856', type: 'utm', filters: {},
      parameters: dayWindow(shiftDay('2026-03-02', i - 59)) });
  }
  assert.deepEqual(reports().at(-1).body.parameters, { startDate: '2026-03-01T17:00:00.000Z', endDate: '2026-03-02T16:59:59.999Z' });
  assert.equal((await client.sync()).rows, 180);
  assert.equal(loginCount, 2);
  views = 8;
  client.stop();
  const restarted = createUmami({ store, env: fake.env, now });
  assert.equal((await restarted.sync()).rows, 180);
  assert.equal(reports().length, 65);
  assert.equal(loginCount, 3);
  assert.deepEqual(reports().slice(-2).map(call => call.body.parameters), ['2026-03-01', '2026-03-02'].map(dayWindow));
  assert.equal(store.visits('2026-02-28', '2026-02-28').find(row => row.utm_content === 'tt-02').views, 2);
  assert.equal(store.visits('2026-03-02', '2026-03-02').find(row => row.utm_content === 'tt-02').views, 8);
  assert.ok(store.visits('2026-03-02', '2026-03-02').some(row => row.utm_content === 'newsletter'));
  restarted.stop();
});

test('Umami failure logs no secrets, stops after the second 401 and retries the backfill after recovery', async t => {
  let mode = 'denied';
  const fake = await fakeUmami(call => {
    if (call.path === '/api/auth/login') return;
    if (mode === 'denied') return [401, { error: 'fake-pass fake-token fake-user' }];
    if (mode === 'malformed') return [200, { utm_content: [{ utm: 'tt-02', views: 'fake-pass' }] }];
  });
  t.after(() => fake.close());
  let store;
  t.after(() => store?.close());
  const { DATA_DIR } = await app(t);
  store = openStore(DATA_DIR, catalog);
  const client = createUmami({ store, env: fake.env });
  assert.equal((await client.sync()).status, 'error');
  assert.equal(fake.calls.length, 4);
  mode = 'malformed';
  assert.equal((await client.sync()).status, 'error');
  mode = 'healthy';
  assert.equal((await client.sync()).status, 'ok');
  assert.equal(fake.calls.filter(call => call.path === '/api/reports/utm').length, 63);
  assert.equal(store.visitCount(), 0);
  const day = vietnamDay(new Date());
  assert.equal(store.visitDays(shiftDay(day, -60), day).length, 60);
  const db = new DatabaseSync(join(DATA_DIR, 'manager.db'));
  try {
    const logs = db.prepare('SELECT * FROM sync_log ORDER BY id').all();
    assert.deepEqual(logs.map(row => row.status), ['error', 'error', 'ok']);
    assert.ok(logs.every(row => row.provider === 'umami' && row.started_at && row.finished_at && row.message.length < 100));
    assert.doesNotMatch(JSON.stringify(logs), /fake-pass|fake-token|fake-user|127\.0\.0\.1/);
  } finally { db.close(); client.stop(); }
});
