import { once } from 'node:events';
import { createServer } from 'node:http';
import { scopes } from '../server/lib/facebook-graph.mjs';

export const appSecret = 'local-fake-meta-app-secret';
export const shortToken = 'local-fake-meta-short-token';
export const longToken = 'local-fake-meta-long-token';
export const pageToken = 'local-fake-meta-page-token';
export const otherToken = 'local-fake-meta-other-token';

export const defaultInsights = [
  { name: 'fb_reels_total_plays', values: [{ value: 12_300 }] },
  { name: 'blue_reels_play_count', values: [{ value: 12_000 }] },
  { name: 'post_impressions_unique', values: [{ value: 8700 }] },
  { name: 'post_video_likes_by_reaction_type', values: [{ value: { LIKE: 28, LOVE: 4 } }] },
  { name: 'post_video_social_actions', values: [{ value: { COMMENT: 7, SHARE: 3 } }] },
];

export async function fakeFacebook({ multiple = true, reels = [], verifyMedia = false, reply = () => null } = {}) {
  const calls = [];
  const completed = new Map();
  let nextId = 700;
  let invalid = false;
  let base;
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const url = new URL(req.url, base);
      const path = url.pathname.replace(/^\/v\d+\.\d+/, '');
      const query = Object.fromEntries(url.searchParams);
      const form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
      const call = { path, url, query, form, method: req.method, auth: req.headers.authorization, fileUrl: req.headers.file_url,
        offset: req.headers.offset, fileSize: req.headers.file_size, bytes: Buffer.concat(chunks) };
      calls.push(call);
      const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      const override = await reply(call);
      if (override) return json(...override);
      if (path === '/dialog/oauth') {
        const callback = new URL(query.redirect_uri);
        if (callback.hostname !== '127.0.0.1') return res.writeHead(400).end();
        callback.search = new URLSearchParams({ state: query.state, code: 'fake-code' });
        return res.writeHead(303, { Location: callback.href }).end();
      }
      if (path === '/oauth/access_token' && query.client_secret === appSecret) {
        if (query.code === 'fake-code') return json(200, { access_token: shortToken });
        if (query.grant_type === 'fb_exchange_token' && query.fb_exchange_token === shortToken) return json(200, { access_token: longToken });
      }
      if (call.auth === `Bearer ${longToken}`) {
        if (path === '/me/permissions') return json(200, { data: scopes.map(permission => ({ permission, status: 'granted' })) });
        if (path === '/me/accounts') return json(200, { data: [
          { id: '101', name: 'DeskLab Page', access_token: pageToken },
          ...(multiple ? [{ id: '102', name: 'Trang khác', access_token: otherToken }] : []),
        ] });
      }
      if (invalid && /^Bearer |^OAuth /.test(call.auth ?? '')) {
        return json(400, { error: { code: 190, message: `Do not expose ${pageToken}, ${appSecret}` } });
      }
      if (path.startsWith('/video-upload/') && call.auth === `OAuth ${pageToken}` && req.method === 'POST' && call.fileUrl) {
        if (verifyMedia) {
          const fileUrl = new URL(call.fileUrl);
          if (fileUrl.hostname !== '127.0.0.1') return json(400, { error: { code: 100 } });
          const media = await fetch(fileUrl);
          if (!media.ok || !(await media.arrayBuffer()).byteLength) return json(400, { error: { code: 100 } });
        }
        return json(200, { success: true });
      }
      if (path.startsWith('/video-upload/') && call.auth === `OAuth ${pageToken}` && req.method === 'POST' && call.offset === '0' &&
          Number(call.fileSize) === call.bytes.byteLength && call.bytes.byteLength > 0) {
        return json(200, { success: true });
      }
      if (call.auth === `Bearer ${pageToken}`) {
        if (path === '/101/video_reels') {
          if (req.method === 'GET') {
            if (reels.length > 1 && !query.after) return json(200, { data: reels.slice(0, 1), paging: {
              next: `${base}${url.pathname}?after=more&access_token=${pageToken}`, cursors: { after: 'more' },
            } });
            return json(200, { data: query.after ? reels.slice(1) : reels });
          }
          if (form.upload_phase === 'start') {
            const id = String(nextId++);
            return json(200, { video_id: id, upload_url: `${base}/video-upload/v27.0/${id}` });
          }
          if (form.upload_phase === 'finish') {
            completed.set(form.video_id, form.video_state.toLowerCase());
            return json(200, { success: true });
          }
        }
        if (/^\/\d+\/video_insights$/.test(path)) return json(200, { data: defaultInsights });
        if (/^\/\d+$/.test(path) && query.fields === 'status') {
          return json(200, { status: { video_status: 'ready', publishing_phase: { publish_status: completed.get(path.slice(1)) } } });
        }
      }
      json(400, { error: { code: 100, message: `Unexpected request ${pageToken}` } });
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, calls, invalidate() { invalid = true; },
    env: { META_APP_ID: 'fake-app-id', META_APP_SECRET: appSecret,
      META_GRAPH_BASE: base, META_UPLOAD_BASE: base, META_OAUTH_BASE: base },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
