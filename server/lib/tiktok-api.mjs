import { HttpError } from './http.mjs';

export const scopes = ['user.info.basic', 'video.list', 'video.upload'];
export const statsScope = 'user.info.stats';
export const reconnectMessage = 'Cần kết nối lại TikTok.';

const errors = {
  access_token_invalid: reconnectMessage,
  scope_not_authorized: 'TikTok chưa cấp quyền cho thao tác này.',
  url_ownership_unverified: 'TikTok chưa xác minh tiền tố URL chứa video.',
  spam_risk_too_many_pending_share: 'TikTok đã đạt giới hạn 5 lượt gửi đang chờ trong 24 giờ.',
  rate_limit_exceeded: 'TikTok đang giới hạn yêu cầu. Vui lòng thử lại sau.',
};

export class TikTokError extends HttpError {
  constructor(code, status) {
    super(code === 'access_token_invalid' ? 409 : status === 429 ? 429 : 502,
      Object.hasOwn(errors, code) ? errors[code] : 'TikTok chưa xử lý được yêu cầu. Vui lòng thử lại.');
    this.code = code;
    this.httpStatus = status;
    this.rejected = status >= 400 && status < 500;
  }
}

export function tiktokApi(env) {
  const base = new URL(env.TIKTOK_API_BASE || 'https://open.tiktokapis.com');
  async function request(path, { query, token, form, body, empty } = {}) {
    const url = new URL(path, base);
    if (query) url.search = new URLSearchParams(query);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json; charset=UTF-8';
    // TikTok's OAuth endpoints expect exactly this content type (no charset suffix).
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Cache-Control'] = 'no-cache'; }
    let response, result;
    try {
      response = await fetch(url, {
        method: form || body ? 'POST' : 'GET', headers, redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        body: form ? new URLSearchParams(form).toString() : body && JSON.stringify(body),
      });
      const content = await response.text();
      result = empty && !content ? {} : JSON.parse(content);
    } catch { throw new TikTokError(undefined, response?.status); }
    const code = typeof result?.error === 'string' ? result.error : result?.error?.code;
    if (!response.ok || !result || (code && code !== 'ok')) {
      const failure = new TikTokError(code, response.status);
      const detail = result?.error_description ?? result?.error?.message;
      failure.detail = typeof detail === 'string' ? detail.slice(0, 160) : undefined;
      failure.logId = result?.log_id ?? result?.error?.log_id;
      throw failure;
    }
    return form ? result : result.data;
  }

  const oauth = (path, form, empty = false) => request(`/v2/oauth/${path}/`, {
    form: { client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, ...form }, empty,
  });
  return {
    exchange: (code, redirectUri) => oauth('token', { grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    refresh: refreshToken => oauth('token', { grant_type: 'refresh_token', refresh_token: refreshToken }),
    revoke: token => oauth('revoke', { token }, true),
    async profile(token, granted) {
      const fields = ['open_id', 'display_name'];
      if (granted.includes(statsScope)) fields.push('follower_count', 'video_count');
      const result = await request('/v2/user/info/', { token, query: { fields: fields.join(',') } });
      if (!result?.user) throw new TikTokError();
      return result.user;
    },
    async list(token) {
      const fields = 'id,share_url,create_time,title,video_description,view_count,like_count,comment_count,share_count';
      const videos = [];
      const cursors = new Set();
      let body = { max_count: 20 };
      while (true) {
        const page = await request('/v2/video/list/', { token, query: { fields }, body });
        if (!Array.isArray(page?.videos)) throw new TikTokError();
        videos.push(...page.videos);
        if (!page.has_more) return videos;
        if (!Number.isSafeInteger(page.cursor) || cursors.has(page.cursor)) throw new TikTokError();
        cursors.add(page.cursor);
        body = { max_count: 20, cursor: page.cursor };
      }
    },
    async init(token, videoUrl) {
      const result = await request('/v2/post/publish/inbox/video/init/', {
        token, body: { source_info: { source: 'PULL_FROM_URL', video_url: videoUrl } },
      });
      if (typeof result?.publish_id !== 'string' || !/^[\w~.-]{1,160}$/.test(result.publish_id)) throw new TikTokError();
      return result.publish_id;
    },
    async status(token, publishId) {
      const result = await request('/v2/post/publish/status/fetch/', { token, body: { publish_id: publishId } });
      if (result?.status === 'FAILED') return 'error';
      if (['SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE'].includes(result?.status)) return 'inbox';
      return 'processing';
    },
  };
}
