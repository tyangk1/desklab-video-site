import { HttpError, json, readJson, send } from './http.mjs';
import { platforms, trackingLinks } from './links.mjs';

function invalid(field) {
  throw new HttpError(400, `Trường ${field} không hợp lệ.`);
}

function text(value, field) {
  if (value !== null && typeof value !== 'string') invalid(field);
  return value;
}

function postDate(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) invalid('posted_at');
  const day = new Date(value.slice(0, 10));
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    invalid('posted_at');
  }
  return date.toISOString();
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

function exportCsv(videos) {
  const rows = [['so', 'tieu_de', 'tiktok_ngay_dang', 'tiktok_link', 'facebook_ngay_dang', 'facebook_link', 'ghi_chu']];
  for (const video of videos) {
    const posts = platforms.flatMap(platform => {
      const post = video.posts.find(p => p.platform === platform && p.status === 'published');
      return [post?.posted_at?.slice(0, 10), post?.url];
    });
    rows.push([video.id, video.title, ...posts, video.memo]);
  }
  return '\uFEFF' + rows.map(row => row.map(value => {
    let cell = String(value ?? '');
    if (/^\s*[=+@-]|^[\t\r\n]/.test(cell)) cell = "'" + cell;
    return `"${cell.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n') + '\r\n';
}

export function createApi({ store, built, publicBaseUrl, env }) {
  const connections = {
    umami: { configured: Boolean(env.UMAMI_USERNAME) },
    facebook: { configured: Boolean(env.META_APP_ID) },
    tiktok: { configured: Boolean(env.TIKTOK_CLIENT_KEY) },
  };
  const bio = trackingLinks();

  return async function api(req, res, path) {
    if (req.method === 'GET') {
      if (path === '/api/me') return json(res, 200, { authenticated: true, public_base_url: publicBaseUrl });
      if (path === '/api/videos') {
        return json(res, 200, { built, bio, videos: store.videos().map(v => ({ ...v, links: trackingLinks(v) })) });
      }
      if (path === '/api/connections') return json(res, 200, connections);
      if (path === '/api/export.csv') {
        res.setHeader('Content-Disposition', 'attachment; filename="desklab-video-trang-thai.csv"');
        return send(res, 200, exportCsv(store.videos()), 'text/csv; charset=utf-8');
      }
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.headers['x-dlv'] !== '1') throw new HttpError(403, 'Yêu cầu thiếu xác nhận X-DLV.');
      const body = await readJson(req);
      const video = /^\/api\/videos\/([\w-]+)\/(note|posts)$/.exec(path);
      if (video && ((req.method === 'PUT' && video[2] === 'note') || (req.method === 'POST' && video[2] === 'posts'))) {
        if (!store.hasVideo(video[1])) throw new HttpError(404, 'Không tìm thấy video.');
        if (video[2] === 'note') return json(res, 200, store.saveNote(video[1], noteFields(body)));
        return json(res, 201, store.addPost(video[1], postFields(body, true)));
      }
      const postId = Number(/^\/api\/posts\/(\d+)$/.exec(path)?.[1]);
      if (Number.isSafeInteger(postId) && ['PATCH', 'DELETE'].includes(req.method)) {
        if (req.method === 'PATCH') {
          const post = store.changePost(postId, postFields(body, false));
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
