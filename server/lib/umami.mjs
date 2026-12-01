import { dayWindow, shiftDay, vietnamDay } from './dates.mjs';

const hour = 60 * 60 * 1000;

class UmamiError extends Error {}

function parseVisits(report) {
  if (!Array.isArray(report?.utm_content)) throw new UmamiError('Báo cáo Umami không hợp lệ.');
  const visits = new Map();
  for (const row of report.utm_content) {
    if (typeof row?.utm !== 'string' || !Number.isSafeInteger(row.views) || row.views < 0) {
      throw new UmamiError('Báo cáo Umami không hợp lệ.');
    }
    const total = (visits.get(row.utm) ?? 0) + row.views;
    if (!Number.isSafeInteger(total)) throw new UmamiError('Báo cáo Umami không hợp lệ.');
    visits.set(row.utm, total);
  }
  return visits;
}

export function createUmami({ store, env, now = () => new Date() }) {
  const username = env.UMAMI_USERNAME;
  const password = env.UMAMI_PASSWORD;
  const url = (env.UMAMI_URL || 'https://stats.yan.io.vn').replace(/\/+$/, '');
  const websiteId = env.UMAMI_WEBSITE_ID || 'fa10d8ad-a609-445e-93f2-14ac92d80856';
  const configured = Boolean(username && password);
  const lifetime = new AbortController();
  let token;
  let running;
  let activeLog;
  let timer;

  async function request(path, body, bearer) {
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    return fetch(`${url}${path}`, {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
    });
  }

  async function login() {
    const response = await request('/api/auth/login', { username, password });
    if (!response.ok) {
      await response.body?.cancel();
      throw new UmamiError(`Đăng nhập Umami thất bại (HTTP ${response.status}).`);
    }
    const data = await response.json();
    if (typeof data?.token !== 'string' || !data.token) throw new UmamiError('Umami không trả về mã đăng nhập.');
    token = data.token;
  }

  async function report(day) {
    const body = { websiteId, type: 'utm', filters: {}, parameters: dayWindow(day) };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!token) await login();
      const response = await request('/api/reports/utm', body, token);
      if (response.ok) return parseVisits(await response.json());
      await response.body?.cancel();
      if (response.status === 401) token = undefined;
      if (response.status !== 401 || attempt === 1) {
        throw new UmamiError(`Không thể lấy báo cáo Umami (HTTP ${response.status}).`);
      }
    }
  }

  function status() {
    const last = store.lastSync();
    return {
      configured, rows: store.visitCount(), last_sync_at: last?.last_sync_at ?? null,
      status: !configured ? 'not_configured' : running ? 'running' : last?.status === 'running' ? 'interrupted' : last?.status ?? 'pending',
      message: last?.message ?? null,
    };
  }

  async function run() {
    const start = now();
    activeLog = store.startSync(start.toISOString());
    let result = 'ok';
    let message;
    try {
      const today = vietnamDay(start);
      const days = store.hasSuccessfulSync() ? 2 : 60;
      for (let offset = days - 1; offset >= 0; offset--) {
        const day = shiftDay(today, -offset);
        const visits = await report(day);
        lifetime.signal.throwIfAborted();
        store.saveVisits(day, visits, now().toISOString());
      }
      message = `Đã cập nhật ${days} ngày.`;
    } catch (error) {
      result = 'error';
      message = error instanceof UmamiError ? error.message : 'Không thể đồng bộ Umami. Vui lòng thử lại.';
    }
    if (lifetime.signal.aborted) return;
    store.finishSync(activeLog, now().toISOString(), result, message);
    activeLog = undefined;
  }

  async function sync() {
    if (configured && !lifetime.signal.aborted) {
      running ??= run().finally(() => { running = undefined; });
      await running;
    }
    if (!lifetime.signal.aborted) return status();
  }

  function start() {
    if (!configured) return;
    const tick = () => { void sync().catch(() => console.error('Không thể lưu trạng thái đồng bộ Umami.')); };
    tick();
    timer = setInterval(tick, hour).unref();
  }

  function stop() {
    clearInterval(timer);
    lifetime.abort();
    if (activeLog !== undefined) store.finishSync(activeLog, now().toISOString(), 'error', 'Đồng bộ bị gián đoạn.');
  }

  return { status, sync, start, stop };
}
