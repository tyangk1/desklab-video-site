import { HttpError, json, readJson, send } from './http.mjs';
import { platforms, trackingLinks } from './links.mjs';
import { dayStart } from './dates.mjs';
import { dashboard, ranges, summarize } from './stats.mjs';
import { matchedPost, tiktokVideoId } from './tiktok-videos.mjs';

function invalid(field) {
  throw new HttpError(400, `Trường ${field} không hợp lệ.`);
}

function text(value, field) {
  if (value !== null && typeof value !== 'string') invalid(field);
  return value;
}

function postDate(value, field = 'posted_at') {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) invalid(field);
  const day = new Date(value.slice(0, 10));
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    invalid(field);
  }
  return date.toISOString();
}

function statsFields(body) {
  const fields = {};
  for (const field of ['views', 'likes', 'comments', 'shares']) {
    if (field !== 'views' && !Object.hasOwn(body, field)) fields[field] = null;
    else {
      const value = body[field];
      if (!Number.isSafeInteger(value) || value < 0) invalid(field);
      fields[field] = value;
    }
  }
  fields.taken_at = new Date().toISOString();
  if (Object.hasOwn(body, 'taken_at')) {
    const date = postDate(body.taken_at, 'taken_at');
    if (!date) invalid('taken_at');
    fields.taken_at = body.taken_at.length === 10 ? dayStart(body.taken_at) : date;
  }
  return fields;
}

function postUrl(value) {
  if (value === null || value === '') return null;
  let url;
  try { url = new URL(text(value, 'url')); } catch { invalid('url'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) invalid('url');
  return url.href;
}

function postFields(body, create) {
  const fields = {};
  if (create || Object.hasOwn(body, 'platform')) {
    if (!platforms.includes(body.platform)) invalid('platform');
    fields.platform = body.platform;
  }
  if (Object.hasOwn(body, 'url')) fields.url = postUrl(body.url);
  if (Object.hasOwn(body, 'posted_at')) fields.posted_at = postDate(body.posted_at);
  if (Object.hasOwn(body, 'note')) fields.note = text(body.note, 'note');
  if (Object.hasOwn(body, 'version')) {
    if (body.version !== null && !['silent', 'sfx', 'voice'].includes(body.version)) invalid('version');
    fields.version = body.version;
  }
  if (!create && Object.hasOwn(body, 'external_id')) fields.external_id = text(body.external_id, 'external_id');
  if (!create && Object.hasOwn(body, 'status')) {
    if (typeof body.status !== 'string' || !body.status.trim()) invalid('status');
    fields.status = body.status;
  }
  return fields;
}

function noteFields(body) {
  const fields = {};
  if (Object.hasOwn(body, 'memo')) fields.memo = text(body.memo, 'memo');
  if (Object.hasOwn(body, 'caption')) fields.caption_override = text(body.caption, 'caption');
  return fields;
}

function legacyEntries(status, store) {
  if (!status || typeof status !== 'object' || Array.isArray(status)) invalid('status');
  const entries = [];
  for (const [id, value] of Object.entries(status)) {
    if (!store.hasVideo(id)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('status');
    const posts = [];
    for (const platform of platforms) {
      if (value[platform] == null || value[platform] === '') continue;
      posts.push({ platform, posted_at: postDate(value[platform]) });
    }
    entries.push([id, { posts, note: noteFields(value) }]);
  }
  return entries;
}

function exportCsv(videos, stats, web) {
  const rows = [['so', 'tieu_de', 'tiktok_ngay_dang', 'tiktok_link', 'facebook_ngay_dang', 'facebook_link', 'ghi_chu',
    'tiktok_luot_xem', 'tiktok_luot_thich', ...(web ? ['tiktok_luot_vao_web'] : []),
    'facebook_luot_xem', 'facebook_luot_thich', ...(web ? ['facebook_luot_vao_web'] : [])]];
  for (const [i, video] of videos.entries()) {
    const posts = platforms.flatMap(platform => {
      const post = video.posts.find(p => p.platform === platform && p.status === 'published');
      return [post?.posted_at?.slice(0, 10), post?.url];
    });
    const { tt_views, tt_likes, tt_web, fb_views, fb_likes, fb_web } = stats[i];
    rows.push([video.id, video.title, ...posts, video.memo, tt_views, tt_likes, ...(web ? [tt_web] : []),
      fb_views, fb_likes, ...(web ? [fb_web] : [])]);
  }
  return '\uFEFF' + rows.map(row => row.map(value => {
    let cell = String(value ?? '');
    if (/^\s*[=+@-]|^[\t\r\n]/.test(cell)) cell = "'" + cell;
    return `"${cell.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n') + '\r\n';
}

export function createApi({ store, built, publicBaseUrl, env, umami, facebook, tiktok, session }) {
  const web = Boolean(env.UMAMI_USERNAME);
  const bio = trackingLinks();

  return async function api(req, res, path) {
    const statsPostId = Number(/^\/api\/posts\/(\d+)\/stats$/.exec(path)?.[1]);
    if (req.method === 'GET') {
      if (path === '/api/connect/facebook/start' || path === '/api/connect/facebook/callback') return facebook.connectRoute(req, res, path);
      if (path === '/api/connect/tiktok/start' || path === '/api/connect/tiktok/callback') return tiktok.connectRoute(req, res, path);
      const processingId = Number(/^\/api\/connect\/facebook\/posts\/(\d+)\/status$/.exec(path)?.[1]);
      if (Number.isSafeInteger(processingId)) return json(res, 200, await facebook.checkPost(processingId));
      if (path === '/api/me') return json(res, 200, { authenticated: true, public_base_url: publicBaseUrl });
      if (path === '/api/videos') {
        const videos = store.videos();
        return json(res, 200, { built, bio, ...dashboard(store, videos), videos: videos.map(v => ({ ...v, links: trackingLinks(v) })) });
      }
      if (path === '/api/connections') return json(res, 200, {
        umami: { ...umami.status(), visible: web }, facebook: facebook.status(session(req)), tiktok: tiktok.status(),
      });
      if (path === '/api/stats/dashboard') return json(res, 200, dashboard(store, store.videos()));
      if (Number.isSafeInteger(statsPostId)) {
        if (!store.hasPost(statsPostId)) throw new HttpError(404, 'Không tìm thấy bài đăng.');
        return json(res, 200, store.stats(statsPostId));
      }
      if (path === '/api/stats/summary') {
        const params = new URLSearchParams(req.url.split('?')[1]);
        const range = params.get('range') ?? '30';
        const version = params.get('version');
        if (!ranges.includes(range)) invalid('range');
        if (version !== null && !['silent', 'sfx', 'voice', 'unknown'].includes(version)) invalid('version');
        return json(res, 200, summarize(store, store.videos(), range, undefined, web, version));
      }
      if (path === '/api/export.csv') {
        const videos = store.videos();
        res.setHeader('Content-Disposition', 'attachment; filename="desklab-video-trang-thai.csv"');
        return send(res, 200, exportCsv(videos, summarize(store, videos, 'all', undefined, web).rows, web), 'text/csv; charset=utf-8');
      }
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.headers['x-dlv'] !== '1') throw new HttpError(403, 'Yêu cầu thiếu xác nhận X-DLV.');
      if (req.method === 'POST' && (path === '/api/sync/facebook' || path === '/api/connect/facebook/disconnect')) {
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) await readJson(req);
        return json(res, 200, path === '/api/sync/facebook' ? await facebook.sync(session(req)) : facebook.disconnect(session(req)));
      }
      if (req.method === 'POST' && (path === '/api/sync/tiktok' || path === '/api/connect/tiktok/disconnect')) {
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) await readJson(req);
        return json(res, 200, path === '/api/sync/tiktok' ? await tiktok.sync() : await tiktok.disconnect());
      }
      const manualSync = req.method === 'POST' && path === '/api/sync/umami';
      const statsId = Number(/^\/api\/stats\/(\d+)$/.exec(path)?.[1]);
      const deleteSnapshot = req.method === 'DELETE' && Number.isSafeInteger(statsId);
      if (manualSync || deleteSnapshot) {
        if (req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0) await readJson(req);
        if (manualSync) return json(res, 200, await umami.sync());
        if (!store.removeStats(statsId)) throw new HttpError(404, 'Không tìm thấy bản ghi số liệu.');
        res.writeHead(204);
        return res.end();
      }
      const body = await readJson(req);
      if (req.method === 'POST') {
        if (path === '/api/connect/facebook/page') return facebook.select(res, session(req), body);
        if (path === '/api/connect/facebook/link') return json(res, 200, await facebook.link(body, session(req)));
        const publish = /^\/api\/videos\/([\w-]+)\/facebook\/publish$/.exec(path);
        if (publish) return json(res, 201, await facebook.publish(publish[1], body));
        if (path === '/api/connect/tiktok/verify-prefix') return json(res, 200, tiktok.setVerified(body));
        if (path === '/api/connect/tiktok/link') return json(res, 200, tiktok.link(body));
        const draft = /^\/api\/videos\/([\w-]+)\/tiktok\/draft$/.exec(path);
        if (draft) return json(res, 201, await tiktok.sendDraft(draft[1], body));
      }
      if (req.method === 'POST' && Number.isSafeInteger(statsPostId)) {
        if (!store.hasPost(statsPostId)) throw new HttpError(404, 'Không tìm thấy bài đăng.');
        return json(res, 201, store.addStats(statsPostId, statsFields(body)));
      }
      const video = /^\/api\/videos\/([\w-]+)\/(note|posts)$/.exec(path);
      if (video && ((req.method === 'PUT' && video[2] === 'note') || (req.method === 'POST' && video[2] === 'posts'))) {
        if (!store.hasVideo(video[1])) throw new HttpError(404, 'Không tìm thấy video.');
        if (video[2] === 'note') return json(res, 200, store.saveNote(video[1], noteFields(body)));
        return json(res, 201, store.addPost(video[1], postFields(body, true)));
      }
      const postId = Number(/^\/api\/posts\/(\d+)$/.exec(path)?.[1]);
      if (Number.isSafeInteger(postId) && ['PATCH', 'DELETE'].includes(req.method)) {
        if (req.method === 'PATCH') {
          const fields = postFields(body, false);
          const previous = store.post(postId);
          if (previous?.platform === 'tiktok' && previous.status === 'draft' && (fields.platform ?? 'tiktok') === 'tiktok' && fields.url) {
            const externalId = tiktokVideoId(fields.url);
            if (!externalId) throw new HttpError(400, 'Dán link TikTok đầy đủ có dạng /@tài-khoản/video/mã-video.');
            const posts = store.videos().flatMap(video => video.posts).filter(post => post.id !== postId);
            if (matchedPost(externalId, posts)) throw new HttpError(409, 'Link TikTok đã được lưu ở bài đăng khác.');
            Object.assign(fields, { status: 'published', external_id: externalId,
              posted_at: fields.posted_at ?? new Date().toISOString() });
          }
          const post = store.changePost(postId, fields);
          if (post) return json(res, 200, post);
        } else if (store.removePost(postId)) {
          res.writeHead(204);
          return res.end();
        }
        throw new HttpError(404, 'Không tìm thấy bài đăng.');
      }
      if (req.method === 'POST' && path === '/api/import-local') {
        return json(res, 200, store.importStatus(legacyEntries(body.status, store)));
      }
    }
    throw new HttpError(404, 'Không tìm thấy đường dẫn.');
  };
}
