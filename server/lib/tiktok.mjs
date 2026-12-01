import { setTimeout as delay } from 'node:timers/promises';
import { HttpError, redirect } from './http.mjs';
import { oauthState, tokenVault } from './facebook-auth.mjs';
import { reconnectMessage, scopes, statsScope, TikTokError, tiktokApi } from './tiktok-api.mjs';
import { count, isVideoId, matchedPost, saveMatch, suggestVideo, videoDetails } from './tiktok-videos.mjs';

const provider = 'tiktok';
const prefix = '/api/connect/tiktok';
const verifiedKey = 'tiktok_prefix_verified';
const syncInterval = 6 * 3_600_000;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const unknownUpload = 'Chưa xác nhận được lần gửi. Hãy kiểm tra Hộp thư TikTok trước khi gửi lại.';
const syncedKey = id => `tiktok_sync:${id}`;
const profileKey = id => `tiktok_profile:${id}`;

export function createTikTok({ store, env, publicBaseUrl, secret, session }) {
  const db = store.tiktok;
  const api = tiktokApi(env);
  const authBase = new URL(env.TIKTOK_AUTH_BASE || 'https://www.tiktok.com');
  const configured = Boolean(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET);
  const requested = env.TIKTOK_REQUEST_USER_STATS === '1' ? [...scopes, statsScope] : scopes;
  const redirectUri = publicBaseUrl + prefix + '/callback';
  const mediaPrefix = publicBaseUrl + '/media/';
  const verificationFile = /^[a-z0-9_-][a-z0-9_.-]*$/i.test(env.TIKTOK_VERIFY_FILE_NAME ?? '') &&
    env.TIKTOK_VERIFY_FILE_CONTENT ? { path: '/media/' + env.TIKTOK_VERIFY_FILE_NAME, content: env.TIKTOK_VERIFY_FILE_CONTENT } : null;
  const state = oauthState(secret, Date.now, provider);
  const vault = tokenVault(secret);
  let authAttempt = 0;
  let generation = 0;
  let timer, refreshTimer, refreshing, syncing;
  let closed = false;
  const uploading = new Set();

  const granted = row => JSON.parse(row?.scopes ?? '[]');
  const expired = row => row && (row.needs_reconnect || row.refresh_expires_at <= iso());
  const refreshAt = row => {
    const expiry = Date.parse(row.expires_at);
    return expiry - Math.min(300_000, (expiry - Date.parse(row.updated_at)) / 5);
  };
  const prefixVerified = () => db.read(verifiedKey) === mediaPrefix;

  function status() {
    const row = configured && db.token();
    const needsReconnect = Boolean(expired(row));
    const connected = Boolean(row) && !needsReconnect;
    const last = row && db.read(syncedKey(row.account_id));
    const permissions = granted(row);
    const profile = row && permissions.includes(statsScope) ? db.read(profileKey(row.account_id)) : null;
    return {
      configured, connected, needs_reconnect: needsReconnect,
      account: row ? { id: row.account_id, name: row.account_name,
        follower_count: profile?.follower_count ?? null, video_count: profile?.video_count ?? null } : null,
      can_sync: connected && permissions.includes('video.list'),
      can_upload: connected && permissions.includes('video.upload'),
      prefix_verified: prefixVerified(),
      unmatched: connected ? last?.unmatched ?? [] : [],
      last_sync_at: last?.at ?? null,
      sync_status: syncing?.generation === generation ? 'running' : last?.status ?? 'pending',
      sync_message: last?.message ?? null,
    };
  }

  function saveCredentials(data, name, issued = Date.now()) {
    const permissions = typeof data.scope === 'string' ? data.scope.split(',').map(scope => scope.trim()) : [];
    db.saveToken(data.open_id, name, vault.encrypt(data.access_token), iso(issued + data.expires_in * 1000),
      JSON.stringify(permissions.filter(scope => [...scopes, statsScope].includes(scope))), iso(issued),
      vault.encrypt(data.refresh_token), iso(issued + data.refresh_expires_in * 1000));
    scheduleRefresh();
  }

  function validateCredentials(data) {
    if (![data?.access_token, data?.refresh_token, data?.open_id].every(value => typeof value === 'string' && value) ||
        ![data.expires_in, data.refresh_expires_in].every(seconds => Number.isSafeInteger(seconds) && seconds > 0 && seconds < 1e10)) {
      throw new TikTokError();
    }
  }

  function saveProfile(row, user) {
    const counts = granted(row).includes(statsScope);
    db.write(profileKey(row.account_id), {
      follower_count: counts ? count(user.follower_count) : null,
      video_count: counts ? count(user.video_count) : null,
    });
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    const row = db.token();
    if (!configured || closed || !row || expired(row)) return;
    const remaining = Math.min(refreshAt(row), Date.parse(row.refresh_expires_at)) - Date.now();
    refreshTimer = setTimeout(async () => {
      try { await connection(); } catch {}
      if (!closed) scheduleRefresh();
    }, Math.max(1, Math.min(Math.ceil(remaining), 2_147_483_647))).unref();
  }

  function checkCurrent(started) {
    if (closed || started !== generation) throw new HttpError(409, 'Kết nối TikTok đã thay đổi.');
  }

  function tokenFailure(error, row) {
    if (!closed && error.code === 'access_token_invalid') db.invalidate(row.token_enc);
  }

  async function renew(row, started) {
    try {
      const data = await api.refresh(vault.decrypt(row.refresh_token_enc));
      checkCurrent(started);
      validateCredentials(data);
      if (data.open_id !== row.account_id) throw new TikTokError();
      saveCredentials(data, row.account_name);
    } catch {
      checkCurrent(started);
      db.invalidate(row.token_enc);
      throw new HttpError(409, reconnectMessage);
    }
  }

  async function connection(required) {
    if (!configured) throw new HttpError(409, 'TikTok chưa cấu hình.');
    let row = db.token();
    if (!row) throw new HttpError(409, 'TikTok chưa kết nối.');
    if (expired(row)) throw new HttpError(409, reconnectMessage);
    const started = generation;
    if (Date.now() >= refreshAt(row)) {
      if (refreshing?.generation !== started) {
        const work = renew(row, started).finally(() => {
          if (refreshing?.work === work) refreshing = null;
        });
        refreshing = { work, generation: started };
      }
      await refreshing.work;
      checkCurrent(started);
      row = db.token();
    }
    if (required && !granted(row).includes(required)) throw new TikTokError('scope_not_authorized');
    try { return { row, token: vault.decrypt(row.token_enc), generation: started }; }
    catch {
      db.invalidate(row.token_enc);
      throw new HttpError(409, reconnectMessage);
    }
  }

  async function connectRoute(req, res, path) {
    if (!configured) return redirect(res, '/?tiktok=unconfigured#connections');
    const owner = session(req);
    if (path === prefix + '/start') {
      authAttempt++;
      state.clear();
      const url = new URL('/v2/auth/authorize/', authBase);
      url.search = new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, response_type: 'code',
        scope: requested.join(','), redirect_uri: redirectUri, state: state.create(owner), disable_auto_auth: '1' });
      return redirect(res, url.href);
    }
    res.setHeader('Referrer-Policy', 'no-referrer');
    const query = new URL(req.url, publicBaseUrl).searchParams;
    const done = result => redirect(res, `/?tiktok=${result}#connections`);
    if (!state.consume(owner, query.get('state'))) return done('state');
    if (query.has('error') || !query.get('code')) return done('denied');
    const attempt = authAttempt;
    let step = 'exchange';
    try {
      const data = await api.exchange(query.get('code'), redirectUri);
      const issued = Date.now();
      step = 'validate';
      validateCredentials(data);
      step = 'profile';
      const permissions = typeof data.scope === 'string' ? data.scope.split(',').map(scope => scope.trim()) : [];
      if (!permissions.includes('user.info.basic')) return done('permissions');
      const user = await api.profile(data.access_token, permissions);
      if (user.open_id !== data.open_id) throw new TikTokError();
      if (closed || authAttempt !== attempt) return done('state');
      generation++;
      db.transaction(() => {
        saveCredentials(data, typeof user.display_name === 'string' && user.display_name ? user.display_name : 'TikTok', issued);
        saveProfile(db.token(), user);
      });
      return done('connected');
    } catch (error) {
      // Diagnostic only: step + TikTok error code + HTTP status, never tokens.
      console.error(`TikTok connect failed at ${step}: ${error?.code ?? 'unknown'} http=${error?.httpStatus ?? ''} ${error?.detail ?? ''} log=${error?.logId ?? ''}`.trim());
      return done('failed');
    }
  }

  async function runSync(started) {
    const log = store.startSync(iso(), provider);
    let context;
    try {
      context = await connection('video.list');
      const { row, token } = context;
      const items = await api.list(token);
      const profile = await api.profile(token, granted(row));
      if (profile.open_id !== row.account_id) throw new TikTokError();
      checkCurrent(started);
      const at = iso();
      const videos = store.videos();
      const posts = videos.flatMap(video => video.posts);
      const seen = new Set();
      const unmatched = [];
      db.transaction(() => {
        for (const item of items) {
          if (!isVideoId(item?.id) || seen.has(item.id)) continue;
          seen.add(item.id);
          const video = videoDetails(item);
          const post = matchedPost(video.id, posts);
          if (post) saveMatch(store, post.video_id, post, video, at);
          else unmatched.push({ ...video, suggested_video_id: suggestVideo(video.description, videos) });
        }
        saveProfile(row, profile);
        db.write(syncedKey(row.account_id), { at, status: 'ok', unmatched });
        store.finishSync(log, at, 'ok', null);
      });
    } catch (error) {
      if (closed) return;
      if (context) tokenFailure(error, context.row);
      const at = iso();
      const message = error instanceof HttpError ? error.message : 'Không thể đồng bộ số liệu TikTok.';
      store.finishSync(log, at, 'error', message);
      const row = started === generation && db.token();
      if (row) {
        const key = syncedKey(row.account_id);
        db.write(key, { ...db.read(key), status: 'error', message });
      }
    }
  }

  async function sync() {
    if (!status().can_sync) await connection('video.list');
    const started = generation;
    if (syncing?.generation !== started) {
      const work = runSync(started).finally(() => { if (syncing?.work === work) syncing = null; });
      syncing = { generation: started, work };
    }
    await syncing.work;
    return status();
  }

  function link(body) {
    const row = db.token();
    if (!status().connected) throw new HttpError(409, row ? reconnectMessage : 'TikTok chưa kết nối.');
    if (syncing?.generation === generation) throw new HttpError(409, 'Đang đồng bộ TikTok. Vui lòng thử lại sau.');
    const key = syncedKey(row.account_id);
    db.transaction(() => {
      const last = db.read(key);
      const item = last?.unmatched?.find(video => video.id === body.tiktok_id);
      const videos = store.videos();
      const target = videos.find(video => video.id === body.video_id);
      if (!item || !target) throw new HttpError(404, 'Không tìm thấy video để ghép.');
      const existing = matchedPost(item.id, videos.flatMap(video => video.posts));
      if (existing && existing.video_id !== target.id) throw new HttpError(409, 'Bài TikTok đã ghép với video khác.');
      const post = existing ?? target.posts.find(p => p.platform === provider && p.status === 'published' && !p.external_id && !p.url);
      saveMatch(store, target.id, post, item, last.at ?? iso());
      db.write(key, { ...last, unmatched: last.unmatched.filter(video => video.id !== item.id) });
    });
    return status();
  }

  async function sendDraft(videoId, body) {
    const context = await connection('video.upload');
    const { row, token, generation: started } = context;
    checkCurrent(started);
    if (!prefixVerified()) throw new HttpError(409, 'Chưa xác minh tiền tố URL TikTok trong mục Kết nối.');
    const video = store.videos().find(item => item.id === videoId);
    if (!video) throw new HttpError(404, 'Không tìm thấy video.');
    const { version, request_id: requestId } = body;
    const file = ['sfx', 'silent', 'voice'].includes(version) && video[version];
    if (!file?.startsWith?.('media/')) throw new HttpError(400, 'Phiên bản video không khả dụng.');
    if (typeof requestId !== 'string' || !/^[\w-]{16,80}$/.test(requestId)) throw new HttpError(400, 'Mã yêu cầu gửi không hợp lệ.');
    const key = [row.account_id, requestId];
    const previous = db.upload(...key);
    if (previous) {
      if (previous.video_id !== videoId || previous.version !== version) throw new HttpError(409, 'Mã yêu cầu đã dùng cho phiên bản khác.');
      const saved = previous.post_id && store.post(previous.post_id);
      if (saved) return saved;
      throw new HttpError(409, previous.publish_id ? 'Bản nháp của yêu cầu này đã bị xóa.' : unknownUpload);
    }
    const lock = `${row.account_id}:${videoId}`;
    if (uploading.has(lock)) throw new HttpError(409, 'Đang gửi video này sang TikTok.');
    const videoUrl = `${publicBaseUrl}/${file.split('/').map(encodeURIComponent).join('/')}`;
    db.reserve(...key, videoId, version);
    uploading.add(lock);
    try {
      let publishId;
      try { publishId = await api.init(token, videoUrl); }
      catch (error) {
        tokenFailure(error, row);
        if (!closed && error.rejected) {
          db.release(...key);
          if (error.code === 'url_ownership_unverified') db.remove(verifiedKey);
          throw error;
        }
        throw new HttpError(502, unknownUpload);
      }
      if (closed) throw new HttpError(502, unknownUpload);
      const post = db.saveDraft(...key, videoId, publishId, iso(), version);
      for (const ms of [0, 500, 1000]) {
        if (ms) await delay(ms);
        if (closed || started !== generation) break;
        try {
          const progress = await api.status(token, publishId);
          if (closed) break;
          if (progress !== 'processing') return db.setProcessing(progress, post.id) ?? post;
        } catch (error) {
          tokenFailure(error, row);
          break;
        }
      }
      return post;
    } finally { uploading.delete(lock); }
  }

  return {
    verificationFile, status, connectRoute, sync, link, sendDraft,
    setVerified(body) {
      if (typeof body.verified !== 'boolean') throw new HttpError(400, 'Xác nhận tiền tố URL không hợp lệ.');
      db.write(verifiedKey, body.verified ? mediaPrefix : false);
      return status();
    },
    async disconnect() {
      authAttempt++;
      generation++;
      state.clear();
      clearTimeout(refreshTimer);
      const row = db.token();
      if (!row) return status();
      db.transaction(() => {
        db.removeToken();
        db.remove(syncedKey(row.account_id));
        db.remove(profileKey(row.account_id));
      });
      if (configured) try { await api.revoke(vault.decrypt(row.token_enc)); } catch {}
      return status();
    },
    start() {
      if (!configured) return;
      db.recover();
      scheduleRefresh();
      const run = () => { if (status().can_sync) void sync().catch(() => {}); };
      timer = setInterval(run, syncInterval).unref();
      const last = status().last_sync_at;
      if (!last || Date.now() - Date.parse(last) >= syncInterval) run();
    },
    stop() { closed = true; clearInterval(timer); clearTimeout(refreshTimer); },
  };
}
