import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { loadSecret } from '../server/lib/auth.mjs';
import { tokenVault } from '../server/lib/facebook-auth.mjs';
import { matchedPost, suggestVideo, tiktokVideoId } from '../server/lib/tiktok-videos.mjs';
import { catalog, fixture, login } from './fixtures.mjs';
import { accessToken, authorizationCode, clientKey, clientSecret, cursor, fakeTikTok, openId, refreshToken,
  remoteVideo, requiredScopes, shareUrl } from './fake-tiktok.mjs';

const startPath = '/api/connect/tiktok/start';
const callbackPath = '/api/connect/tiktok/callback';
const post = (call, path, body = {}) => call(path, 'POST', body);
const read = async response => { assert.ok(response.ok, `HTTP ${response.status}`); return response.json(); };
const secrets = [clientSecret, authorizationCode, accessToken(1), accessToken(2), refreshToken(1), refreshToken(2)];

async function client(app) {
  const session = (await login(app.base)).headers.get('set-cookie').split(';')[0];
  return (path, method = 'GET', body) => fetch(app.base + path, { method, redirect: 'manual',
    headers: { Cookie: session, ...(body && { 'Content-Type': 'application/json', 'X-DLV': '1' }) },
    body: body && JSON.stringify(body) });
}

async function setup(t, options = {}, env = {}) {
  const fake = await fakeTikTok(options);
  let app, db;
  t.after(async () => {
    db?.close();
    try { await app?.close(); }
    finally { await fake.close(); }
  });
  app = await fixture({ ...fake.env, ...env }, { localPublic: true });
  const call = await client(app);
  const start = async () => new URL((await call(startPath)).headers.get('location'));
  const complete = async url => {
    const callback = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location'));
    assert.equal(callback.origin, app.base);
    assert.equal(callback.pathname, callbackPath);
    return callback.pathname + callback.search;
  };
  const connect = async () => {
    const callback = await complete(await start());
    assert.equal((await call(callback)).headers.get('location'), '/?tiktok=connected#connections');
  };
  const status = async () => (await read(await call('/api/connections'))).tiktok;
  db = new DatabaseSync(join(app.DATA_DIR, 'manager.db'));
  return { fake, app, call, start, complete, connect, status, db };
}

function safe(value) {
  for (const secret of secrets) assert.ok(!value.includes(secret), 'credential was exposed');
}

test('TikTok Web OAuth v2 binds signed single-use state to the session and encrypts both tokens', async t => {
  const { fake, app, start, complete, call, status, db } = await setup(t);
  assert.equal((await status()).connected, false);
  const url = await start();
  assert.equal(url.origin, fake.base);
  assert.equal(url.pathname, '/v2/auth/authorize/');
  assert.deepEqual(Object.fromEntries(url.searchParams), { client_key: clientKey, response_type: 'code',
    scope: requiredScopes, redirect_uri: app.base + callbackPath, state: url.searchParams.get('state'), disable_auto_auth: '1' });
  assert.match(url.searchParams.get('state'), /^\d+\.[\w-]{32}\.[\w-]{43}$/);
  const callback = await complete(url);
  assert.equal((await (await client(app))(callback)).headers.get('location'), '/?tiktok=state#connections');
  const state = url.searchParams.get('state');
  const changed = state.slice(0, -1) + (state.endsWith('A') ? 'B' : 'A');
  assert.equal((await call(callback.replace(state, changed))).headers.get('location'), '/?tiktok=state#connections');
  assert.equal((await call(callback)).headers.get('location'), '/?tiktok=connected#connections');
  assert.equal((await call(callback)).headers.get('location'), '/?tiktok=state#connections');
  const exchanges = fake.calls.filter(c => c.path === '/v2/oauth/token/');
  assert.equal(exchanges.length, 1);
  assert.equal(exchanges[0].encoded, true);
  assert.deepEqual(exchanges[0].body, { client_key: clientKey, client_secret: clientSecret,
    grant_type: 'authorization_code', code: authorizationCode, redirect_uri: app.base + callbackPath });
  const row = db.prepare("SELECT * FROM tokens WHERE provider = 'tiktok'").get();
  assert.equal(row.account_id, openId);
  const vault = tokenVault(loadSecret(app.DATA_DIR));
  assert.equal(vault.decrypt(row.token_enc), accessToken(1));
  assert.equal(vault.decrypt(row.refresh_token_enc), refreshToken(1));
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.updated_at), 7200 * 1000);
  assert.equal(Date.parse(row.refresh_expires_at) - Date.parse(row.updated_at), 180 * 86400 * 1000);
  safe(JSON.stringify(row));
  const connected = await status();
  assert.equal(connected.account.name, 'DeskLab TikTok');
  assert.equal(connected.account.follower_count, null);
  assert.equal(fake.calls.find(c => c.path === '/v2/user/info/').query.fields, 'open_id,display_name');
  safe(JSON.stringify(connected));
  assert.equal((await read(await post(call, '/api/connect/tiktok/disconnect'))).connected, false);
  assert.equal(db.prepare("SELECT * FROM tokens WHERE provider = 'tiktok'").get(), undefined);
  assert.equal(fake.calls.at(-1).path, '/v2/oauth/revoke/');
  assert.equal(fake.calls.at(-1).body.token, accessToken(1));
});

test('TikTok refreshes before expiry, rotates credentials and uses the new access token for sync', async t => {
  const { fake, app, connect, call, db } = await setup(t, { expiresIn: 2 });
  await connect();
  const sql = db.prepare("SELECT * FROM tokens WHERE provider = 'tiktok'");
  const first = sql.get();
  for (let i = 0; i < 100 && sql.get().token_enc === first.token_enc; i++) await delay(30);
  const refresh = fake.calls.filter(c => c.body.grant_type === 'refresh_token');
  assert.equal(refresh.length, 1);
  assert.ok(refresh[0].at < Date.parse(first.expires_at));
  assert.equal(refresh[0].body.refresh_token, refreshToken(1));
  const second = sql.get();
  assert.equal(tokenVault(loadSecret(app.DATA_DIR)).decrypt(second.refresh_token_enc), refreshToken(2));
  assert.equal((await read(await post(call, '/api/sync/tiktok'))).sync_status, 'ok');
  assert.equal(fake.calls.find(c => c.path === '/v2/video/list/').auth, `Bearer ${accessToken(2)}`);
});

test('TikTok refresh failure requires reconnect and provider errors stay out of logs and API responses', async t => {
  const messages = [];
  t.mock.method(console, 'error', (...args) => messages.push(args));
  const options = { expiresIn: 2, failRefresh: true, failList: true };
  const { fake, connect, call, status, db } = await setup(t, options);
  await connect();
  const failedSync = await post(call, '/api/sync/tiktok');
  assert.equal((await failedSync.clone().json()).sync_status, 'error');
  safe(await failedSync.text());
  for (let i = 0; i < 100 && !(await status()).needs_reconnect; i++) await delay(30);
  const disconnected = await status();
  assert.equal(disconnected.needs_reconnect, true);
  assert.equal(disconnected.connected, false);
  const result = await post(call, '/api/sync/tiktok');
  assert.equal(result.status, 409);
  assert.match(await result.clone().text(), /Cần kết nối lại/);
  safe(await result.text());
  safe(JSON.stringify(db.prepare('SELECT * FROM sync_log').all()));
  safe(JSON.stringify(messages));
  assert.equal(fake.calls.filter(c => c.body.grant_type === 'refresh_token').length, 1);
});

test('TikTok extracts IDs losslessly and matches by stored ID before a pasted link', () => {
  const id = '7434567890123456789';
  assert.equal(tiktokVideoId(shareUrl(id) + '?is_from_webapp=1#foo'), id);
  assert.equal(tiktokVideoId(`https://m.tiktok.com/@desk/video/${id}/`), id);
  assert.equal(tiktokVideoId(`https://tiktok.com.example.test/@desk/video/${id}`), null);
  assert.equal(tiktokVideoId(`https://www.tiktok.com@other.test/@desk/video/${id}`), null);
  assert.equal(tiktokVideoId('https://vm.tiktok.com/ZhAB/'), null);
  const link = { platform: 'tiktok', url: shareUrl(id) };
  const stored = { platform: 'tiktok', external_id: id };
  assert.equal(matchedPost(id, [link, stored]), stored);
  assert.equal(matchedPost(id, [{ ...link, external_id: '1' }, link]), link);
  const caption = 'Lọc dữ liệu trùng trong Excel chỉ với một công thức';
  assert.equal(suggestVideo('LỌC DU LIEU TRUNG TRONG EXCEL, CHI VOI MOT CONG THUC! #Excel', [{ caption, id: '02' }]), '02');
  assert.equal(suggestVideo(caption, [{ caption, id: '02' }, { caption, id: '03' }]), null);
});

test('TikTok sync paginates, maps all metrics, and leaves caption matches for confirmation', async t => {
  const first = '7434567890123456789';
  const second = '7434567890123456790';
  const third = '7434567890123456791';
  const caption = catalog.videos[3].caption;
  const { fake, start, connect, call, status, db } = await setup(t, { scopes: requiredScopes + ',user.info.stats',
    pages: [[remoteVideo(first)], [remoteVideo(second, { view_count: 0 }), remoteVideo(third, { video_description: caption })]],
  }, { TIKTOK_REQUEST_USER_STATS: '1' });
  assert.equal((await start()).searchParams.get('scope'), requiredScopes + ',user.info.stats');
  await connect();
  const one = await read(await post(call, '/api/videos/00/posts', { platform: 'tiktok', url: shareUrl(first) }));
  const two = await read(await post(call, '/api/videos/02/posts', { platform: 'tiktok', url: shareUrl(first) }));
  await read(await call(`/api/posts/${two.id}`, 'PATCH', { external_id: first, url: null }));
  const manual = await read(await post(call, '/api/videos/01/posts', { platform: 'tiktok', url: shareUrl(second) + '?lang=vi' }));
  const result = await read(await post(call, '/api/sync/tiktok'));
  assert.equal(result.sync_status, 'ok');
  assert.ok(result.last_sync_at);
  assert.deepEqual(result.unmatched.map(v => [v.id, v.suggested_video_id]), [[third, '03']]);
  assert.equal((await status()).account.follower_count, 290);
  assert.equal((await status()).account.video_count, 17);
  const pages = fake.calls.filter(c => c.path === '/v2/video/list/');
  assert.ok(pages.every(c => c.method === 'POST' && c.query.fields === 'id,share_url,create_time,title,video_description,view_count,like_count,comment_count,share_count'));
  assert.deepEqual(pages.map(c => c.body), [{ max_count: 20 }, { max_count: 20, cursor }]);
  const stats = db.prepare('SELECT * FROM stats_snapshots ORDER BY id');
  assert.deepEqual(stats.all().map(s => [s.post_id, s.source, s.views, s.likes, s.comments, s.shares]),
    [[two.id, 'api', 3210, 34, 5, 2], [manual.id, 'api', 0, 34, 5, 2]]);
  assert.equal(JSON.parse(stats.all()[0].extra_json).view_count, 3210);
  const linked = await read(await post(call, '/api/connect/tiktok/link', { tiktok_id: third, video_id: '03' }));
  assert.deepEqual(linked.unmatched, []);
  const entry = db.prepare('SELECT * FROM posts WHERE external_id = ?').get(third);
  assert.equal(entry.posted_at, '2023-11-14T22:13:20.000Z');
  assert.equal(entry.video_id, '03');
  assert.equal(stats.all().at(-1).post_id, entry.id);
  safe(JSON.stringify({ result, stats: stats.all(), logs: db.prepare('SELECT * FROM sync_log').all() }));
  assert.equal(stats.all().some(s => s.post_id === one.id), false);
});

test('TikTok inbox checks verification, sends all three catalog versions, polls and preserves drafts', async t => {
  const options = { pages: [[remoteVideo('7434567890123456789')]] };
  const { fake, app, connect, call, db } = await setup(t, options);
  const endpoint = '/api/videos/00/tiktok/draft';
  const body = { version: 'silent', request_id: 'test_request_draft_silent' };
  assert.equal((await post(call, endpoint, body)).status, 409);
  await connect();
  assert.equal((await post(call, endpoint, body)).status, 409);
  assert.equal(fake.calls.filter(c => c.path.endsWith('/init/')).length, 0);
  await read(await post(call, '/api/connect/tiktok/verify-prefix', { verified: true }));
  assert.equal((await post(call, endpoint, { ...body, version: 'sfx' })).status, 400);
  assert.equal((await post(call, endpoint, { ...body, version: 'voice' })).status, 400);
  const draft = await read(await post(call, endpoint, body));
  assert.deepEqual([draft.platform, draft.status, draft.source, draft.processing_status, draft.external_id, draft.posted_at],
    ['tiktok', 'draft', 'api', 'inbox', null, null]);
  assert.match(draft.note, /v_inbox_url~v2\.98765/);
  assert.equal(draft.version, 'silent');
  assert.equal((await read(await post(call, endpoint, body))).id, draft.id);
  assert.deepEqual(fake.calls.filter(c => c.path.endsWith('/status/fetch/')).map(c => c.body),
    [{ publish_id: 'v_inbox_url~v2.98765' }, { publish_id: 'v_inbox_url~v2.98765' }]);
  const url = shareUrl('7434567890123456789');
  const linked = await read(await call(`/api/posts/${draft.id}`, 'PATCH', { url }));
  assert.equal(linked.status, 'published');
  assert.equal(linked.version, 'silent');
  assert.equal(linked.external_id, '7434567890123456789');
  await read(await post(call, '/api/sync/tiktok'));
  assert.equal(db.prepare('SELECT views FROM stats_snapshots WHERE post_id = ?').get(draft.id).views, 3210);
  options.failStatus = true;
  const audio = catalog.videos.find(video => video.sfx);
  const pending = await read(await post(call, `/api/videos/${audio.id}/tiktok/draft`, {
    version: 'sfx', request_id: 'test_request_draft_sfx',
  }));
  assert.equal(pending.status, 'draft');
  assert.equal(pending.processing_status, 'processing');
  assert.equal(pending.version, 'sfx');
  safe(JSON.stringify(pending));
  const voice = catalog.videos.find(video => video.voice);
  const narrated = await read(await post(call, `/api/videos/${voice.id}/tiktok/draft`, {
    version: 'voice', request_id: 'test_request_draft_voice',
  }));
  assert.equal(narrated.version, 'voice');
  assert.deepEqual(fake.calls.filter(c => c.path.endsWith('/init/')).map(c => c.body), [catalog.videos[0].silent, audio.sfx, voice.voice].map(file => ({
    source_info: { source: 'PULL_FROM_URL', video_url: app.base + '/' + file.split('/').map(encodeURIComponent).join('/') },
  })));
});

test('TikTok serves only the configured verification file publicly, including HEAD', async t => {
  const file = 'tiktok-developers-site-verification.txt';
  const content = 'signature line one\nsignature line two\n';
  const enabled = await fixture({ TIKTOK_VERIFY_FILE_NAME: file, TIKTOK_VERIFY_FILE_CONTENT: content });
  const missing = await fixture({ TIKTOK_VERIFY_FILE_NAME: file, TIKTOK_CLIENT_KEY: clientKey });
  t.after(() => Promise.all([enabled.close(), missing.close()]));
  const response = await fetch(enabled.base + '/media/' + file);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), content);
  const head = await fetch(enabled.base + '/media/' + file, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(content)));
  assert.equal((await fetch(missing.base + '/media/' + file)).status, 404);
  assert.equal((await fetch(enabled.base + '/media/other.txt')).status, 404);
  const call = await client(missing);
  assert.equal((await read(await call('/api/connections'))).tiktok.configured, false);
});
