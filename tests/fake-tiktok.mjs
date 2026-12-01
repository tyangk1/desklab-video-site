import { once } from 'node:events';
import { createServer } from 'node:http';

export const clientKey = 'fake-tiktok-key';
export const clientSecret = 'fake-private-tiktok-secret';
export const openId = 'tiktok-fake-open-id';
export const authorizationCode = 'fake-private-tiktok-code';
export const accessToken = id => `fake-private-tiktok-access-${id}`;
export const refreshToken = id => `fake-private-tiktok-refresh-${id}`;
export const shareUrl = id => `https://www.tiktok.com/@desklab/video/${id}`;
export const requiredScopes = 'user.info.basic,video.list,video.upload';
export const cursor = 1_700_000_000_000;
export const remoteVideo = (id, overrides = {}) => ({
  id, share_url: shareUrl(id), create_time: 1_700_000_000, video_description: 'Mô tả TikTok',
  view_count: 3210, like_count: 34, comment_count: 5, share_count: 2, ...overrides,
});

export async function fakeTikTok(options = {}) {
  const calls = [];
  let tokenVersion = 0;
  let statusAttempts = 0;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks).toString('utf8');
      const encoded = req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded';
      const body = bytes ? encoded ? Object.fromEntries(new URLSearchParams(bytes)) : JSON.parse(bytes) : {};
      const call = { path, query: Object.fromEntries(url.searchParams), method: req.method,
        auth: req.headers.authorization, body, encoded, at: Date.now() };
      calls.push(call);
      const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      const ok = data => json(200, { data, error: { code: 'ok' } });
      const failure = (status, code) => json(status, { error: { code, message: `${clientSecret} ${accessToken(tokenVersion)}` } });
      if (path === '/v2/auth/authorize/') {
        const target = new URL(call.query.redirect_uri);
        target.searchParams.set('state', call.query.state);
        target.searchParams.set('code', authorizationCode);
        return res.writeHead(303, { Location: target.href }).end();
      }
      if (path === '/v2/oauth/token/' || path === '/v2/oauth/revoke/') {
        if (!encoded || call.method !== 'POST' || body.client_key !== clientKey || body.client_secret !== clientSecret) {
          return failure(400, 'invalid_client');
        }
        if (path.endsWith('/revoke/')) return res.writeHead(200).end();
        if (body.grant_type === 'authorization_code' && body.code === authorizationCode) tokenVersion = 1;
        else if (body.grant_type === 'refresh_token' && body.refresh_token === refreshToken(tokenVersion) && !options.failRefresh) tokenVersion++;
        else return json(400, { error: 'invalid_grant', error_description: `${clientSecret} ${body.refresh_token}` });
        return json(200, { open_id: openId, scope: options.scopes ?? requiredScopes, access_token: accessToken(tokenVersion),
          refresh_token: refreshToken(tokenVersion), expires_in: tokenVersion === 1 ? options.expiresIn ?? 7200 : 7200,
          refresh_expires_in: 180 * 86400, token_type: 'Bearer' });
      }
      if (call.auth !== `Bearer ${accessToken(tokenVersion)}`) return failure(401, 'access_token_invalid');
      if (path === '/v2/user/info/') {
        const fields = call.query.fields.split(',');
        return ok({ user: { open_id: openId, display_name: 'DeskLab TikTok',
          ...(fields.includes('follower_count') ? { follower_count: 290, video_count: 17 } : {}) } });
      }
      if (path === '/v2/video/list/') {
        if (options.failList) return failure(429, 'rate_limit_exceeded');
        const videos = body.cursor === cursor ? options.pages?.[1] : options.pages?.[0];
        return ok({ videos: videos ?? [], cursor, has_more: !body.cursor && Boolean(options.pages?.[1]) });
      }
      if (path === '/v2/post/publish/inbox/video/init/') {
        if (options.verifyMedia) {
          const media = await fetch(body.source_info.video_url, { redirect: 'error' });
          if (!media.ok || !media.headers.get('content-type').startsWith('video/')) return failure(400, 'invalid_param');
          await media.arrayBuffer();
        }
        statusAttempts = 0;
        return ok({ publish_id: 'v_inbox_url~v2.98765' });
      }
      if (path === '/v2/post/publish/status/fetch/') {
        if (options.failStatus) return failure(503, 'internal_error');
        return ok({ status: statusAttempts++ ? 'SEND_TO_USER_INBOX' : 'PROCESSING_DOWNLOAD' });
      }
      return failure(404, 'invalid_request');
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, calls,
    env: { TIKTOK_AUTH_BASE: base, TIKTOK_API_BASE: base, TIKTOK_CLIENT_KEY: clientKey, TIKTOK_CLIENT_SECRET: clientSecret },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
