import { join, resolve } from 'node:path';
import { HttpError, json, redirect } from './http.mjs';
import { oauthState, stateLifetime, tokenVault } from './facebook-auth.mjs';
import { facebookGraph, GraphError, reconnectMessage, scopes } from './facebook-graph.mjs';
import { dayMs, graphId, mapInsights, matchReel, maxScheduleDays, metrics, minScheduleMinutes, publishLimit, reelDetails,
  reelFields, scheduledTime } from './facebook-reels.mjs';
import { trackingLinks } from './links.mjs';

const provider = 'facebook';
const prefix = '/api/connect/facebook';
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const failedSync = 'Không thể đồng bộ hết số liệu Facebook. Vui lòng thử lại.';
const uncertain = 'Facebook chưa xác nhận kết quả đăng. Hãy kiểm tra lại trạng thái hoặc đồng bộ trước khi đăng lại.';

export function createFacebook({ store, env, publicBaseUrl, secret, session }) {
  const db = store.facebook;
  const { graph, upload, list, version } = facebookGraph(env);
  const oauth = new URL(env.META_OAUTH_BASE || 'https://www.facebook.com');
  const configured = Boolean(env.META_APP_ID && env.META_APP_SECRET);
  const redirectUri = publicBaseUrl + prefix + '/callback';
  const state = oauthState(secret);
  const vault = tokenVault(secret);
  let generation = 0;
  let pending;
  let timer, syncing;
  let closed = false;
  const publishing = new Set();

  const expired = row => row?.needs_reconnect || (row?.expires_at && row.expires_at <= iso());
  const unmatchedKey = id => `facebook_unmatched:${id}`;
  const syncKey = id => `facebook_sync:${id}`;
  const isCurrent = row => !closed && db.token()?.token_enc === row.token_enc;
  const countPublishes = row => db.count(row.account_id, iso(Date.now() - dayMs));

  function status(owner) {
    const row = db.token();
    const needsReconnect = Boolean(configured && expired(row));
    const connected = configured && Boolean(row) && !needsReconnect;
    const pages = pending && pending.owner === owner && pending.expires > Date.now() ? pending.pages : [];
    const last = row && db.read(syncKey(row.account_id));
    return {
      configured, connected, needs_reconnect: needsReconnect,
      page: configured && row ? { id: row.account_id, name: row.account_name } : null,
      pages: pages.map(({ id, name }) => ({ id, name })),
      unmatched: connected ? db.read(unmatchedKey(row.account_id)) ?? [] : [],
      last_sync_at: last?.at ?? null, sync_status: syncing?.id === row?.account_id && row ? 'running' : last?.status ?? 'pending',
      sync_message: last?.message ?? null,
      publish_count: connected ? countPublishes(row) : 0, publish_limit: publishLimit,
      schedule_min_minutes: minScheduleMinutes, schedule_max_days: maxScheduleDays,
    };
  }

  function requireConfig() {
    if (!configured) throw new HttpError(409, 'Facebook chưa cấu hình.');
  }

  function connection() {
    requireConfig();
    const row = db.token();
    if (!row) throw new HttpError(409, 'Facebook chưa kết nối.');
    if (expired(row)) throw new HttpError(409, reconnectMessage);
    try { return { row, token: vault.decrypt(row.token_enc) }; }
    catch {
      db.invalidate(row.token_enc);
      throw new HttpError(409, reconnectMessage);
    }
  }

  function checkCurrent(row) {
    if (!isCurrent(row)) throw new HttpError(409, 'Kết nối Facebook đã thay đổi.');
  }

  function graphFailure(error, row) {
    if (error.code === 190 && isCurrent(row)) db.invalidate(row.token_enc);
  }

  function begin(owner) {
    requireConfig();
    generation++;
    pending = null;
    state.clear();
    const url = new URL(`/${version}/dialog/oauth`, oauth);
    url.search = new URLSearchParams({
      client_id: env.META_APP_ID, redirect_uri: redirectUri, response_type: 'code',
      state: state.create(owner), scope: scopes.join(','), auth_type: 'rerequest',
    });
    if (env.META_LOGIN_CONFIG_ID) {
      url.searchParams.set('config_id', env.META_LOGIN_CONFIG_ID);
      url.searchParams.delete('scope');
    }
    return url.href;
  }

  function savePage(page, granted) {
    db.setToken(page.id, page.name, page.encrypted, page.expiresAt, JSON.stringify(granted), iso());
    pending = null;
  }

  async function callback(owner, query) {
    requireConfig();
    if (!state.consume(owner, query.get('state'))) return 'state';
    if (query.has('error') || !query.get('code')) return 'denied';
    const started = generation;
    const credentials = { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET };
    const short = await graph('oauth/access_token', { query: { ...credentials, redirect_uri: redirectUri, code: query.get('code') } });
    if (typeof short.access_token !== 'string') throw new GraphError();
    const long = await graph('oauth/access_token', { query: { ...credentials,
      grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token } });
    if (typeof long.access_token !== 'string') throw new GraphError();
    const permissions = await list('me/permissions', long.access_token, {});
    const granted = scopes.filter(scope => permissions.some(p => p.permission === scope && p.status === 'granted'));
    if (granted.length !== scopes.length) return 'permissions';
    const accounts = await list('me/accounts', long.access_token, { fields: 'id,name,access_token' });
    if (closed || generation !== started) return 'state';
    const pages = accounts.filter(page => graphId(page.id) && typeof page.name === 'string' && typeof page.access_token === 'string')
      .map(page => ({ id: page.id, name: page.name, encrypted: vault.encrypt(page.access_token), expiresAt: null }));
    if (!pages.length) return 'empty';
    if (pages.length === 1) savePage(pages[0], granted);
    else pending = { owner, expires: Date.now() + stateLifetime, pages, granted };
    return pages.length === 1 ? 'connected' : 'pick';
  }

  function choose(owner, id) {
    if (!pending || pending.owner !== owner || pending.expires <= Date.now()) {
      throw new HttpError(409, 'Phiên chọn Trang đã hết hạn. Vui lòng kết nối lại.');
    }
    const page = pending.pages.find(item => item.id === id);
    if (!page) throw new HttpError(400, 'Trang Facebook không có trong danh sách.');
    savePage(page, pending.granted);
  }

  function connectRoute(req, res, path) {
    const owner = session(req);
    if (path === prefix + '/start') {
      if (configured) return redirect(res, begin(owner));
      return redirect(res, '/?facebook=unconfigured#connections');
    }
    if (path !== prefix + '/callback') return null;
    res.setHeader('Referrer-Policy', 'no-referrer');
    const query = new URL(req.url, publicBaseUrl).searchParams;
    return callback(owner, query).catch(error => {
      if (!configured) return 'unconfigured';
      return [10, 200, 283].includes(error.code) ? 'permissions' : 'failed';
    }).then(result => redirect(res, `/?facebook=${result}#connections`));
  }

  async function reelInsights(id, token) {
    const ask = names => list(`${id}/video_insights`, token, { metric: names.join(','), period: 'lifetime' });
    try { return await ask(metrics); }
    catch (error) {
      // Meta retired Page reach (post_impressions_unique) on 31 Oct 2026, and one retired metric fails the whole request.
      if (error.code !== 100) throw error;
      return ask(metrics.filter(name => name !== 'post_impressions_unique'));
    }
  }

  async function saveReel(context, reel, match) {
    const { row, token } = context;
    let insights, failure;
    try {
      insights = mapInsights(await reelInsights(reel.id, token), iso());
    } catch (error) {
      if (error.code === 190) throw error;
      // Meta's error fields only (GraphError.detail never holds the request or token).
      console.error(`Facebook insights failed for Reel ${reel.id}: code=${error.code ?? ''} ${error.detail ?? ''}`);
      failure = error;
    }
    checkCurrent(row);
    db.transaction(() => {
      // Owner edits may have landed while waiting for insights.
      const videos = store.videos();
      const existing = videos.flatMap(video => video.posts).find(post => post.platform === provider && post.external_id === reel.id);
      const latest = match.manual ? match : matchReel(reel, videos) ?? match;
      const post = existing ?? (latest.post && store.post(latest.post.id));
      const saved = post && db.linkPost(post, reel) || db.addPost(latest.videoId, reel);
      if (insights) store.addStats(saved.id, insights, 'api');
      const pendingPublish = db.finishing(row.account_id, reel.id);
      if (pendingPublish) db.update('ok', reel.id, saved.id, row.account_id, pendingPublish.request_id);
    });
    if (failure) throw failure;
  }

  async function runSync(context) {
    const { row, token } = context;
    const log = store.startSync(iso(), provider);
    let syncStatus = 'ok', message = null;
    try {
      const data = await list(`${row.account_id}/video_reels`, token, { fields: reelFields });
      const unmatched = [];
      const seen = new Set();
      let failed = false;
      for (const item of data) {
        checkCurrent(row);
        if (!graphId(item.id) || seen.has(item.id)) continue;
        seen.add(item.id);
        const reel = reelDetails(item);
        const pendingPublish = db.finishing(row.account_id, reel.id);
        const match = pendingPublish ? { manual: true, videoId: pendingPublish.video_id } : matchReel(reel, store.videos());
        if (!match) unmatched.push(reel);
        else {
          try { await saveReel(context, reel, match); }
          catch (error) {
            if (error.code === 190 || !isCurrent(row)) throw error;
            failed = true;
          }
        }
      }
      checkCurrent(row);
      const linked = new Set(store.videos().flatMap(video => video.posts.filter(post => post.platform === provider)
        .map(post => post.external_id)));
      db.write(unmatchedKey(row.account_id), unmatched.filter(reel => !linked.has(reel.id)));
      if (failed) throw new HttpError(502, failedSync);
    } catch (error) {
      graphFailure(error, row);
      syncStatus = 'error';
      message = error instanceof HttpError ? error.message : failedSync;
    } finally {
      if (!closed) {
        const at = iso();
        store.finishSync(log, at, syncStatus, message);
        db.write(syncKey(row.account_id), { at, status: syncStatus, message });
      }
    }
  }

  async function sync(owner) {
    const context = connection();
    if (syncing && syncing.token !== context.row.token_enc) await syncing.work;
    checkCurrent(context.row);
    if (!syncing) {
      const work = runSync(context).finally(() => { syncing = null; });
      syncing = { id: context.row.account_id, token: context.row.token_enc, work };
    }
    await syncing.work;
    return status(owner);
  }

  async function link(body, owner) {
    const context = connection();
    if (syncing) throw new HttpError(409, 'Đang đồng bộ Facebook. Vui lòng thử lại sau.');
    const key = unmatchedKey(context.row.account_id);
    const reel = (db.read(key) ?? []).find(item => item.id === body.reel_id);
    const video = typeof body.video_id === 'string' && store.videos().find(item => item.id === body.video_id);
    if (!reel || !video) throw new HttpError(404, 'Không tìm thấy Reel hoặc video.');
    const post = video.posts.find(item => item.platform === provider && !item.external_id && !item.url);
    try { await saveReel(context, reel, { manual: true, videoId: video.id, post }); }
    catch (error) {
      graphFailure(error, context.row);
      throw error;
    }
    db.write(key, (db.read(key) ?? []).filter(item => item.id !== reel.id));
    return status(owner);
  }

  async function inspect(context, externalId) {
    const { token, row } = context;
    try {
      const { status: remote } = await graph(externalId, { token, query: { fields: 'status' } });
      checkCurrent(row);
      const phase = remote?.publishing_phase?.publish_status;
      const failed = ['error', 'expired', 'upload_failed'].includes(remote?.video_status) ||
        [remote?.processing_phase?.status, remote?.publishing_phase?.status, phase].includes('error');
      const processing = failed ? 'error' : ['published', 'scheduled'].includes(phase) ? phase :
        remote?.video_status === 'ready' ? 'ready' : 'processing';
      return { processing, phase };
    } catch (error) {
      graphFailure(error, row);
      throw error;
    }
  }

  function complete(row, requestId, videoId, externalId, schedule, processing = 'processing') {
    return db.transaction(() => {
      const prior = db.request(row.account_id, requestId);
      if (prior.status === 'ok') return store.post(prior.post_id);
      const reel = { id: externalId, url: `https://www.facebook.com/reel/${externalId}`, posted_at: schedule ? null : iso() };
      const post = db.addPost(videoId, reel, schedule ? 'scheduled' : 'published', schedule, processing, prior.version);
      db.update('ok', externalId, post.id, row.account_id, requestId);
      return post;
    });
  }

  function withinQuota(row, time) {
    if (countPublishes(row) >= publishLimit) return false;
    const times = db.times(row.account_id, iso(time - dayMs), iso(time + dayMs)).map(item => Date.parse(item.publish_at));
    return !times.some((first, i) => times[i + publishLimit - 1] - first < dayMs);
  }

  async function publish(videoId, body) {
    const context = connection();
    const { row, token } = context;
    const video = store.videos().find(item => item.id === videoId);
    if (!video) throw new HttpError(404, 'Không tìm thấy video.');
    const { request_id: requestId } = body;
    if (typeof requestId !== 'string' || !/^[\w-]{16,80}$/.test(requestId)) throw new HttpError(400, 'Mã yêu cầu đăng không hợp lệ.');
    const lock = `${row.account_id}:${videoId}`;
    if (publishing.has(lock)) throw new HttpError(409, 'Đang gửi Reel này lên Facebook.');
    const existing = db.request(row.account_id, requestId);
    if (existing && existing.video_id !== videoId) throw new HttpError(409, 'Mã yêu cầu đã dùng cho video khác.');
    if (existing?.status === 'ok') {
      const post = store.post(existing.post_id);
      if (!post) throw new HttpError(409, 'Bài đăng của yêu cầu này đã được xóa.');
      return post;
    }
    if (existing?.status === 'finishing') {
      publishing.add(lock);
      try {
        const { phase, processing } = await inspect(context, existing.external_id);
        if (['published', 'scheduled'].includes(phase)) {
          return complete(row, requestId, videoId, existing.external_id, phase === 'scheduled' ? existing.publish_at : null, processing);
        }
        if (processing !== 'error') throw new HttpError(409, uncertain);
        db.update('failed', existing.external_id, null, row.account_id, requestId);
        throw new HttpError(409, 'Facebook báo lỗi xử lý Reel. Vui lòng gửi lại.');
      } finally { publishing.delete(lock); }
    }
    const file = ['sfx', 'silent', 'voice'].includes(body.version) && video[body.version];
    if (!file?.startsWith?.('media/')) throw new HttpError(400, 'Phiên bản video không khả dụng.');
    if (!['now', 'schedule'].includes(body.mode)) throw new HttpError(400, 'Chọn cách đăng Reel.');
    const now = Date.now();
    const schedule = body.mode === 'schedule' ? scheduledTime(body.scheduled_at, now) : null;
    if (body.description !== undefined && typeof body.description !== 'string') throw new HttpError(400, 'Mô tả Reel không hợp lệ.');
    const description = body.description ?? [video.caption_override ?? [video.caption, video.hashtags].filter(Boolean).join('\n\n'),
      `Luyện thử miễn phí: ${trackingLinks(video).facebook}`].filter(Boolean).join('\n\n');
    const fileUrl = `${publicBaseUrl}/${file.split('/').map(encodeURIComponent).join('/')}`;
    db.transaction(() => {
      if (db.active(row.account_id, videoId)) throw new HttpError(409, uncertain);
      if (!withinQuota(row, schedule ? Date.parse(schedule) : now)) {
        throw new HttpError(429, 'Đã đạt giới hạn 30 Reel trong 24 giờ cho Trang hoặc thời điểm đã chọn.');
      }
      db.reserve(row.account_id, requestId, videoId, iso(now), schedule ?? iso(now), body.version);
    });
    publishing.add(lock);
    let externalId, finishing = false;
    try {
      const endpoint = `${row.account_id}/video_reels`;
      const started = await graph(endpoint, { token, form: { upload_phase: 'start' } });
      if (!graphId(started.video_id) || typeof started.upload_url !== 'string') throw new GraphError();
      externalId = started.video_id;
      checkCurrent(row);
      await upload(started.upload_url, externalId, token, fileUrl, join(resolve(env.MEDIA_DIR || './media'), file.slice('media/'.length)));
      checkCurrent(row);
      if (schedule) scheduledTime(body.scheduled_at, Date.now());
      db.update('finishing', externalId, null, row.account_id, requestId);
      finishing = true;
      const form = { upload_phase: 'finish', video_id: externalId, video_state: schedule ? 'SCHEDULED' : 'PUBLISHED', description };
      if (schedule) form.scheduled_publish_time = String(Date.parse(schedule) / 1000);
      const result = await graph(endpoint, { token, form });
      if (result.success !== true) throw new GraphError(100);
      return complete(row, requestId, videoId, externalId, schedule);
    } catch (error) {
      console.error(`Facebook publish failed for video ${videoId} (${finishing ? 'finish' : externalId ? 'upload' : 'start'}): ` +
        `code=${error?.code ?? ''} ${error?.detail ?? error?.message ?? ''}`.trim());
      graphFailure(error, row);
      if (finishing && (!(error instanceof GraphError) || error.uncertain)) throw new HttpError(502, uncertain);
      db.update('failed', externalId ?? null, null, row.account_id, requestId);
      throw error;
    } finally { publishing.delete(lock); }
  }

  async function checkPost(id) {
    const context = connection();
    const post = store.post(id);
    if (post?.platform !== provider || post.source !== 'api' || !graphId(post.external_id) || !post.processing_status) {
      throw new HttpError(404, 'Không tìm thấy Reel đã gửi.');
    }
    const { processing } = await inspect(context, post.external_id);
    if (processing === 'published' && post.status === 'scheduled') {
      db.linkPost(post, { id: post.external_id, url: post.url, posted_at: post.scheduled_at });
    }
    return db.processing(processing, id) ?? post;
  }

  return {
    status, connectRoute, sync, link, publish, checkPost,
    select(res, owner, body) { choose(owner, body.page_id); return json(res, 200, status(owner)); },
    disconnect(owner) {
      generation++;
      state.clear();
      pending = null;
      db.deleteToken();
      return status(owner);
    },
    start() {
      if (!configured) return;
      db.recover();
      const refresh = () => { if (db.token() && !expired(db.token())) void sync().catch(() => {}); };
      timer = setInterval(refresh, 6 * 3_600_000).unref();
      const last = status().last_sync_at;
      if (!last || Date.now() - Date.parse(last) >= 6 * 3_600_000) refresh();
    },
    stop() { closed = true; clearInterval(timer); },
  };
}
