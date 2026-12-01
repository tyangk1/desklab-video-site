import { createHmac } from 'node:crypto';
import { HttpError } from './http.mjs';

export const graphVersion = 'v27.0';
export const scopes = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts',
  'pages_read_user_content', 'pages_manage_engagement', 'read_insights'];
export const reconnectMessage = 'Phiên Facebook hết hiệu lực. Vui lòng kết nối lại.';

export class GraphError extends HttpError {
  constructor(code, uncertain = false) {
    const message = code === 190 ? reconnectMessage :
      [10, 200, 283].includes(code) ? 'Meta chưa cấp đủ quyền cho Trang Facebook.' :
      code === 613 ? 'Meta đang giới hạn yêu cầu. Vui lòng thử lại sau.' :
      'Facebook chưa xử lý được yêu cầu. Vui lòng thử lại.';
    super(code === 190 ? 409 : 502, message);
    this.code = code;
    this.uncertain = uncertain;
  }
}

export function facebookGraph(env) {
  const version = env.META_GRAPH_VERSION || graphVersion;
  const base = new URL(env.META_GRAPH_BASE || 'https://graph.facebook.com');
  const uploadBase = new URL(env.META_UPLOAD_BASE || 'https://rupload.facebook.com');

  async function request(url, options) {
    let response, data;
    try {
      response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000), ...options });
      data = await response.json();
    } catch {
      throw new GraphError(undefined, true);
    }
    if (!response.ok || !data || data.error) {
      const code = Number(data?.error?.code) || undefined;
      throw new GraphError(code, response.status >= 500 || !code || data?.error?.is_transient === true);
    }
    return data;
  }

  async function graph(path, { token, query, form } = {}) {
    const url = new URL(`/${version}/${path}`, base);
    const params = new URLSearchParams(query);
    if (token) params.set('appsecret_proof', createHmac('sha256', env.META_APP_SECRET).update(token).digest('hex'));
    url.search = params;
    return request(url, {
      method: form ? 'POST' : 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form && new URLSearchParams(form),
    });
  }

  async function list(path, token, query) {
    const items = [];
    const cursors = new Set();
    let after;
    do {
      const page = await graph(path, { token, query: after ? { ...query, after } : query });
      if (!Array.isArray(page.data)) throw new GraphError();
      items.push(...page.data);
      if (!page.paging?.next) return items;
      // Use the cursor from Graph without following a token-bearing URL.
      after = page.paging.cursors?.after;
      if (!after) {
        try { after = new URL(page.paging.next, base).searchParams.get('after'); } catch {}
      }
      if (!after || cursors.has(after)) throw new GraphError();
      cursors.add(after);
    } while (true);
  }

  async function upload(uploadUrl, videoId, token, fileUrl) {
    let url;
    try { url = new URL(uploadUrl, uploadBase); } catch { throw new GraphError(); }
    if (url.origin !== uploadBase.origin || url.username || url.password ||
        !new RegExp(`^/video-upload/(?:v\\d+\\.\\d+/)?${videoId}/?$`).test(url.pathname)) throw new GraphError();
    const result = await request(url, { method: 'POST', signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `OAuth ${token}`, file_url: fileUrl } });
    if (result.success !== true) throw new GraphError();
  }
  return { graph, list, upload, version };
}
