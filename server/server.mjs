import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../site/manager-data.js';
import { createApi } from './lib/api.mjs';
import { createAuth, loadSecret } from './lib/auth.mjs';
import { openStore } from './lib/db.mjs';
import { HttpError, json, readBody, redirect, send, serveFile } from './lib/http.mjs';
import { createUmami } from './lib/umami.mjs';
import { createFacebook } from './lib/facebook.mjs';
import { createTikTok } from './lib/tiktok.mjs';

const site = fileURLToPath(new URL('../site/', import.meta.url));
const unavailable = 'Trang quản lý chưa đặt mật khẩu. Chủ trang cần đặt biến MANAGER_PASSWORD trong Coolify rồi deploy lại.';

function loginPage(res, status, message = '', disabled = false) {
  const form = disabled ? `<p role="status">${message}</p>` : `<form method="post" action="/login">
    <label class="lbl" for="password">Mật khẩu</label>
    <input class="field" type="password" id="password" name="password" autocomplete="current-password" required
      ${message ? 'aria-invalid="true" aria-describedby="login-error"' : ''}>
    ${message ? `<p class="error" id="login-error" role="alert">${message}</p>` : ''}
    <button class="btn primary" type="submit">Đăng nhập</button>
  </form>`;
  send(res, status, `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Đăng nhập · Video DeskLab</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"></head>
<body><main class="login panel"><h1>Desk<span>Lab</span> · Video</h1>${form}</main></body></html>`, 'text/html; charset=utf-8');
}

export function createApp(env = process.env) {
  const catalog = globalThis.DESKLAB_MANAGER;
  const dataDir = resolve(env.DATA_DIR || './data');
  const mediaDir = resolve(env.MEDIA_DIR || './media');
  const publicBaseUrl = new URL(env.PUBLIC_BASE_URL || 'https://desklab-video.yan.io.vn').origin;
  const store = openStore(dataDir, catalog);
  const auth = createAuth(dataDir, env.MANAGER_PASSWORD, env.NODE_ENV);
  const umami = createUmami({ store, env });
  const connectorOptions = { store, env, publicBaseUrl, secret: loadSecret(dataDir), session: auth.session };
  const facebook = createFacebook(connectorOptions);
  const tiktok = createTikTok(connectorOptions);
  const api = createApi({ store, built: catalog.built, publicBaseUrl, env, umami, facebook, tiktok, session: auth.session });

  let backedUp;
  function dailyBackup() {
    const day = new Date().toISOString().slice(0, 10);
    if (day === backedUp) return;
    try {
      store.backup(day);
      backedUp = day;
    } catch {
      console.error('Không thể sao lưu dữ liệu quản lý.');
    }
  }
  dailyBackup();
  const timer = setInterval(dailyBackup, 60_000).unref();

  const server = createServer(async (req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    const path = req.url.split('?')[0];
    const isApi = path === '/api' || path.startsWith('/api/');
    const read = req.method === 'GET' || req.method === 'HEAD';
    try {
      if (path === '/healthz' && read) return send(res, 200, 'ok');
      // Public so Facebook's file_url fetcher (which honours robots.txt) may pull /media/ for Reels; pages stay noindex.
      if (path === '/robots.txt' && read) return send(res, 200, 'User-agent: *\nAllow: /media/\nDisallow: /\n');
      if (path === '/style.css' && read) return await serveFile(req, res, site, 'style.css');
      if ((path === '/privacy' || path === '/terms') && read) return await serveFile(req, res, site, path.slice(1) + '.html');
      if (read && path === tiktok.verificationFile?.path) return send(res, 200, tiktok.verificationFile.content);
      if (path.startsWith('/media/') && read) return await serveFile(req, res, mediaDir, path.slice(7), true);
      if (path === '/login' && (read || req.method === 'POST')) {
        if (!auth.configured) return loginPage(res, read ? 200 : 503, unavailable, true);
        if (read) return auth.valid(req) ? redirect(res, '/') : loginPage(res, 200);
        const form = new URLSearchParams(await readBody(req, 'application/x-www-form-urlencoded'));
        const result = auth.check(req, form.get('password') ?? '');
        if (result.retryAfter) {
          res.setHeader('Retry-After', result.retryAfter);
          return loginPage(res, 429, 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.');
        }
        if (!result.cookie) return loginPage(res, 401, 'Mật khẩu không đúng.');
        res.setHeader('Set-Cookie', result.cookie);
        return redirect(res, '/');
      }
      if (!auth.configured) {
        return isApi ? json(res, 503, { error: unavailable }) : loginPage(res, 503, unavailable, true);
      }
      if (!auth.valid(req)) {
        return isApi ? json(res, 401, { error: 'Vui lòng đăng nhập.' }) : redirect(res, '/login');
      }
      if (path === '/logout' && req.method === 'POST') {
        req.resume();
        res.setHeader('Set-Cookie', auth.clear(req));
        return redirect(res, '/login');
      }
      if (isApi) return await api(req, res, path);
      if (read && path.startsWith('/')) return await serveFile(req, res, site, path === '/' ? 'index.html' : path.slice(1));
      throw new HttpError(404, 'Không tìm thấy đường dẫn.');
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      const status = error instanceof HttpError ? error.status : 500;
      const message = status === 500 ? 'Máy chủ gặp lỗi.' : error.message;
      if (status === 500) console.error('Không thể xử lý yêu cầu.');
      if (isApi) return json(res, status, { error: message });
      if (path === '/login') return loginPage(res, status, message);
      return send(res, status, message);
    }
  });
  server.once('listening', () => { umami.start(); facebook.start(); tiktok.start(); });
  server.on('close', () => { clearInterval(timer); umami.stop(); facebook.stop(); tiktok.stop(); store.close(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, function () { console.log(`DeskLab Video đang lắng nghe ở cổng ${this.address().port}.`); });
}
