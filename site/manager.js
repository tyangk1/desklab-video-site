import { formatNumber, setupStatistics, vietnamDay } from './statistics.js';
import { platformChips, sparkline, videoKpis } from './video-stats.js';
import { setupFacebook } from './facebook.js';
import { setupTikTok } from './tiktok.js';

const $ = id => document.getElementById(id);
const KEY = 'desklab-video-status-v1';
const platformNames = { tiktok: 'TikTok', facebook: 'Facebook' };
const dialog = $('dlg');
const player = $('player');
const saves = new WeakMap();
const toggles = new WeakMap();
let videos = [];
let bio = {};
let dashboard, performance = {};
let statsRequest = 0;
let filter = 'all';
let version = 'sfx';
let current = -1;
let opener;
let toastTimer;

try { if (localStorage.getItem(KEY + '-ver') === 'silent') version = 'silent'; } catch {}

const fullCaption = v => [v.caption, v.hashtags].filter(Boolean).join('\n\n');
const published = (v, platform) => v.posts.filter(post => post.platform === platform && post.status === 'published');
const videoFile = v => (version === 'sfx' && v.sfx) || v.silent;
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const mediaUrl = file => '/' + file.split('/').map(encodeURIComponent).join('/');

async function api(path, method = 'GET', body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json', 'X-DLV': '1' };
    options.body = JSON.stringify(body);
    options.keepalive = new TextEncoder().encode(options.body).length <= 65536;
  }
  const response = await fetch(`/api/${path}`, options);
  if (response.status === 401) location.assign('/login');
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function pageError(message) {
  $('page-error').textContent = message;
  $('page-error').hidden = !message;
}

function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.classList.remove('show'); box.textContent = ''; }, 1600);
}

async function copy(text, message) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const previous = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    dialog.append(field);
    field.select();
    try { if (!document.execCommand('copy')) message = 'Không thể sao chép.'; }
    catch { message = 'Không thể sao chép.'; }
    field.remove();
    previous?.focus();
  }
  toast(message);
}

function renderStats() {
  if (dashboard) $('stats').innerHTML = videoKpis(dashboard, videos.length);
  const nextIdx = videos.findIndex(v => !published(v, 'tiktok').length || !published(v, 'facebook').length);
  const box = $('next');
  box.hidden = nextIdx < 0;
  if (box.hidden) return;
  const v = videos[nextIdx];
  const where = Object.entries(platformNames).filter(([key]) => !published(v, key).length).map(([, name]) => name).join(' + ');
  box.innerHTML = `${v.cover ? `<img src="${escape(mediaUrl(v.cover))}" alt="">` : ''}<div class="t"><small>Đăng tiếp theo · ${where}</small><div>${escape(v.id)}. ${escape(v.title)}</div></div><button class="btn primary" id="open-next">Mở</button>`;
  $('open-next').onclick = () => open(nextIdx);
}

function matches(v) {
  const q = $('q').value.trim().toLowerCase();
  if (filter === 'todo' && published(v, 'tiktok').length && published(v, 'facebook').length) return false;
  if (filter in platformNames && !published(v, filter).length) return false;
  return !q || [v.id, v.title, v.caption, v.caption_override, v.hashtags, v.slug].join(' ').toLowerCase().includes(q);
}

function renderGrid() {
  const list = videos.map((v, i) => [v, i]).filter(([v]) => matches(v));
  const totalViews = v => (performance[v.id]?.tiktok.views ?? 0) + (performance[v.id]?.facebook.views ?? 0);
  const lastPosted = v => performance[v.id]?.posted_at ?? '';
  const isPosted = v => v.posts.some(post => post.status === 'published');
  const sort = $('video-sort').value;
  if (sort === 'views') list.sort(([a], [b]) => totalViews(b) - totalViews(a));
  if (sort === 'recent') list.sort(([a], [b]) => lastPosted(b).localeCompare(lastPosted(a)));
  if (sort === 'todo') list.sort(([a], [b]) => Number(isPosted(a)) - Number(isPosted(b)));
  $('grid').innerHTML = list.length ? list.map(([v, i]) => {
    const pills = Object.entries(platformNames).map(([key, name]) => published(v, key).length
      ? `<span class="pill on">${name} ✓</span>` : `<span class="pill">${name}</span>`).join('');
    return `<button class="card" data-i="${i}" aria-label="${escape(v.id)}. ${escape(v.title)}">
      <div class="thumb">${v.cover ? `<img loading="lazy" src="${escape(mediaUrl(v.cover))}" alt="">` : ''}<span class="num">${escape(v.id)}</span>${v.seconds ? `<span class="dur">${Math.round(v.seconds)} giây</span>` : ''}</div>
      <div class="body"><div class="title">${escape(v.title)}</div>
      <div class="pills">${pills}${v.sfx ? '' : '<span class="pill">không tiếng</span>'}</div>
      ${isPosted(v) ? `<div class="pills card-metrics">${platformChips(performance[v.id])}</div>` : ''}</div>
    </button>`;
  }).join('') : '<p class="empty">Không có video nào khớp bộ lọc.</p>';
}

function updateSaveState(video) {
  if (videos[current] !== video) return;
  const state = saves.get(video);
  const error = state?.failed.size ? [...state.failed.values()][0].message : '';
  $('save-state').textContent = state?.busy ? 'Đang lưu…' : error || (state ? 'Đã lưu' : '');
  $('save-state').classList.toggle('error', Boolean(error) && !state.busy);
  $('save-retry').hidden = !error || state.busy;
}

function save(video, key, write) {
  if (!saves.has(video)) saves.set(video, { pending: new Map(), failed: new Map(), busy: false });
  const state = saves.get(video);
  state.pending.set(key, write);
  state.failed.delete(key);
  void flush(video, state);
}

async function flush(video, state) {
  if (state.busy) return;
  state.busy = true;
  updateSaveState(video);
  while (state.pending.size) {
    const [key, write] = state.pending.entries().next().value;
    state.pending.delete(key);
    try { await write(); }
    catch (error) {
      if (!state.pending.has(key)) state.failed.set(key, { write, message: `Không thể lưu. ${error.message}` });
    }
  }
  state.busy = false;
  updateSaveState(video);
}

function today() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function postStats(post) {
  const section = $('post-stats-template').content.firstElementChild.cloneNode(true);
  const form = section.querySelector('form');
  const fields = form.querySelector('fieldset');
  const state = section.querySelector('.post-stats-state');
  const latest = section.querySelector('.post-latest');
  const history = section.querySelector('.post-history');
  const list = history.querySelector('ul');
  const dateField = form.elements.namedItem('taken_at');
  dateField.defaultValue = vietnamDay(new Date());

  function status(message, error = false) {
    state.textContent = message;
    state.classList.toggle('error', error);
  }

  function controls(disabled) {
    fields.disabled = disabled;
    list.querySelectorAll('button').forEach(button => { button.disabled = disabled; });
  }

  async function load(message = '') {
    const snapshots = await api(`posts/${post.id}/stats`);
    const describe = ({ views, likes, comments, shares, reach }) => `${formatNumber(views)} lượt xem · ${formatNumber(likes)} thích · ${formatNumber(comments)} bình luận · ${formatNumber(shares)} chia sẻ${reach == null ? '' : ` · ${formatNumber(reach)} tiếp cận`}`;
    latest.textContent = snapshots.length ? `Mới nhất · ${describe(snapshots[0])}` : 'Chưa có số liệu.';
    section.querySelector('.post-sparkline').innerHTML = sparkline(snapshots);
    history.hidden = !snapshots.length;
    list.replaceChildren(...snapshots.map(snapshot => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const date = vietnamDay(new Date(snapshot.taken_at));
      label.textContent = `${date} · ${describe(snapshot)}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = 'Xóa';
      button.setAttribute('aria-label', `Xóa số liệu ngày ${date}`);
      button.onclick = () => mutate(async () => {
        await api(`stats/${snapshot.id}`, 'DELETE', {});
      }, 'Đã xóa số liệu.');
      item.append(label, button);
      return item;
    }));
    status(message);
  }

  async function mutate(write, message) {
    controls(true);
    status('Đang lưu số liệu…');
    try {
      await write();
    } catch (error) {
      controls(false);
      status(`Không thể lưu thay đổi. ${error.message}`, true);
      return;
    }
    void refreshDashboard();
    await refresh(message);
  }

  async function refresh(message) {
    try { await load(message); }
    catch (error) { status(`Không thể tải lịch sử số liệu. ${error.message}`, true); }
    finally { controls(false); }
  }

  form.onsubmit = event => {
    event.preventDefault();
    const data = { taken_at: dateField.value };
    for (const key of ['views', 'likes', 'comments', 'shares']) {
      const value = form.elements.namedItem(key).valueAsNumber;
      if (!Number.isNaN(value)) data[key] = value;
    }
    void mutate(async () => {
      await api(`posts/${post.id}/stats`, 'POST', data);
      form.reset();
    }, 'Đã lưu số liệu.');
  };
  status('Đang tải số liệu…');
  void refresh();
  return section;
}

function renderPosts(video) {
  tiktok.renderPosts(video);
  const list = $('posts');
  if (!toggles.has(video)) toggles.set(video, new Set());
  const inFlight = toggles.get(video);
  list.replaceChildren();
  for (const [platform, name] of Object.entries(platformNames)) {
    const posts = published(video, platform);
    for (const post of posts.length ? posts : [null]) {
      const row = $('post-template').content.firstElementChild.cloneNode(true);
      const [check, link, date] = row.querySelectorAll('input');
      const key = `toggle:${post?.id ?? platform}`;
      row.querySelector('.check span').textContent = `Đã đăng ${name}`;
      check.checked = Boolean(post) !== inFlight.has(key);
      check.disabled = inFlight.has(key);
      link.value = post?.url ?? '';
      date.value = post?.posted_at?.slice(0, 10) ?? '';
      link.setAttribute('aria-label', `Link bài đăng ${name}`);
      date.setAttribute('aria-label', `Ngày đăng ${name}`);
      link.disabled = date.disabled = !post || check.disabled;
      check.onchange = () => {
        inFlight.add(key);
        check.disabled = link.disabled = date.disabled = true;
        save(video, key, async () => {
          inFlight.add(key);
          try {
            if (post) {
              await api(`posts/${post.id}`, 'DELETE', {});
              video.posts = video.posts.filter(p => p.id !== post.id);
            } else {
              video.posts.push(await api(`videos/${video.id}/posts`, 'POST', { platform, posted_at: today() }));
            }
            renderStats();
            renderGrid();
            void refreshDashboard();
          } finally {
            inFlight.delete(key);
            if (videos[current] === video) {
              const focused = dialog.open && (document.activeElement === check || (row.isConnected && document.activeElement === document.body));
              renderPosts(video);
              if (focused) $('posts').querySelector(`[data-platform="${platform}"] input`)?.focus();
            }
          }
        });
      };
      if (post) {
        row.append(postStats(post));
        const update = (field, value) => {
          post[field] = value;
          save(video, `${post.id}:${field}`, async () => {
            await api(`posts/${post.id}`, 'PATCH', { [field]: value });
            if (field === 'posted_at') void refreshDashboard();
          });
        };
        link.oninput = () => {
          const value = link.value;
          link.setCustomValidity(value && !/^https?:\/\//i.test(value) ? 'Nhập link bắt đầu bằng https:// hoặc http://.' : '');
          if (link.validity.valid) update('url', value);
        };
        link.onchange = () => { if (link.value !== post.url && link.value) link.reportValidity(); };
        date.onchange = () => { if (date.validity.valid) update('posted_at', date.value); };
      }
      row.dataset.platform = platform;
      list.append(row);
    }
  }
}

function setVersionButtons() {
  for (const group of ['ver', 'dlg-ver']) $(group).querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === version)));
}

function fillPlayer(video) {
  const file = videoFile(video);
  const url = mediaUrl(file);
  if (player.getAttribute('src') !== url) player.src = url;
  $('dl').href = url;
  $('dl').download = file.split('/').pop();
  $('nosfx').hidden = !(version === 'sfx' && !video.sfx);
}

function open(index) {
  if (!dialog.open) opener = document.activeElement;
  current = index;
  const v = videos[current];
  $('dlg-title').textContent = `${v.id}. ${v.title}`;
  $('dlg-meta').textContent = [v.seconds && `${Math.round(v.seconds)} giây`, v.mb && `${v.mb.toFixed(1)} MB`, '1080×1920'].filter(Boolean).join(' · ');
  fillPlayer(v);
  $('cap').value = v.caption_override ?? fullCaption(v);
  $('l-tt').textContent = v.links.tiktok;
  $('l-fb').textContent = v.links.facebook;
  $('memo').value = v.memo ?? '';
  $('prev').disabled = current <= 0;
  $('nxt').disabled = current >= videos.length - 1;
  renderPosts(v);
  facebook.open(v, version, $('cap').value);
  tiktok.open(v, version);
  updateSaveState(v);
  if (!dialog.open) dialog.showModal();
  player.play().catch(() => {});
}

function render(data) {
  videos = data.videos;
  bio = data.bio;
  dashboard = data.dashboard;
  performance = data.performance;
  $('sub').textContent = `${videos.length} video · cập nhật ${new Date(data.built).toLocaleString('vi-VN')} · trạng thái lưu trên máy chủ`;
  renderStats();
  renderGrid();
}

async function refreshDashboard() {
  const request = ++statsRequest;
  try {
    const data = await api('stats/dashboard');
    if (request !== statsRequest) return;
    dashboard = data.dashboard;
    performance = data.performance;
    renderStats();
    renderGrid();
  } catch (error) { pageError(`Không thể tải số liệu video. ${error.message}`); }
}

$('q').oninput = renderGrid;
$('video-sort').onchange = renderGrid;
$('grid').onclick = e => { const card = e.target.closest('.card'); if (card) open(Number(card.dataset.i)); };
$('filters').onclick = e => {
  const button = e.target.closest('[data-f]');
  if (!button) return;
  filter = button.dataset.f;
  $('filters').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c === button)));
  renderGrid();
};
const pickVersion = e => {
  const button = e.target.closest('[data-v]');
  if (!button || version === button.dataset.v) return;
  version = button.dataset.v;
  try { localStorage.setItem(KEY + '-ver', version); } catch {}
  setVersionButtons();
  if (dialog.open) {
    const time = player.currentTime;
    fillPlayer(videos[current]);
    player.currentTime = time;
    player.play().catch(() => {});
  }
};
$('ver').onclick = pickVersion;
$('dlg-ver').onclick = pickVersion;
$('copy-cap').onclick = () => copy($('cap').value, 'Đã chép caption');
document.querySelectorAll('[data-copy]').forEach(b => { b.onclick = () => copy($(b.dataset.copy).textContent, 'Đã chép link'); });
document.querySelectorAll('[data-bio]').forEach(b => { b.onclick = () => copy(bio[b.dataset.bio], 'Đã chép link bio'); });
$('cap').oninput = () => {
  const video = videos[current];
  const caption = $('cap').value === fullCaption(video) ? null : $('cap').value;
  video.caption_override = caption;
  save(video, 'caption', () => api(`videos/${video.id}/note`, 'PUT', { caption }));
};
$('memo').oninput = () => {
  const video = videos[current];
  const memo = $('memo').value;
  video.memo = memo;
  save(video, 'memo', () => api(`videos/${video.id}/note`, 'PUT', { memo }));
};
$('save-retry').onclick = () => {
  const video = videos[current];
  const state = saves.get(video);
  for (const [key, { write }] of state.failed) state.pending.set(key, write);
  state.failed.clear();
  void flush(video, state);
};
$('prev').onclick = () => open(current - 1);
$('nxt').onclick = () => open(current + 1);
$('close').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  facebook.close();
  tiktok.close();
  player.pause();
  const replacement = opener?.dataset.i === undefined ? $('open-next') : document.querySelector(`.card[data-i="${opener.dataset.i}"]`);
  (opener?.isConnected ? opener : replacement ?? $('q')).focus();
});
dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener('keydown', e => {
  if (/TEXTAREA|INPUT|VIDEO|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight' && current < videos.length - 1) open(current + 1);
  if (e.key === 'ArrowLeft' && current > 0) open(current - 1);
});

const loadStatistics = setupStatistics(api);
const tabs = [...document.querySelectorAll('[data-panel]')];
const connectorUi = {
  videos: () => videos,
  async reload() {
    const data = await api('videos');
    statsRequest++;
    for (const item of data.videos) {
      const currentVideo = videos.find(video => video.id === item.id);
      if (currentVideo) currentVideo.posts = item.posts;
    }
    dashboard = data.dashboard;
    performance = data.performance;
    renderStats();
    renderGrid();
    if (dialog.open && videos[current]) renderPosts(videos[current]);
    if (!$('statistics').hidden) await loadStatistics();
  },
  updatePost(video, post) {
    const previous = video.posts.find(item => item.id === post.id);
    const changed = !previous || previous.status !== post.status;
    if (previous) Object.assign(previous, post);
    else video.posts.unshift(post);
    if (changed) {
      if (dialog.open && videos[current] === video) renderPosts(video);
      void refreshDashboard();
    }
  },
};
const facebook = setupFacebook(api, connectorUi);
const tiktok = setupTikTok(api, connectorUi);
for (const tab of tabs) tab.onclick = () => {
  for (const button of tabs) {
    button.setAttribute('aria-pressed', String(button === tab));
    $(button.dataset.panel).hidden = button !== tab;
  }
  if (tab.dataset.panel === 'statistics') void loadStatistics();
  if (tab.dataset.panel === 'connections') void refreshConnections();
};

let umamiTimer;
let syncingUmami = false;
const syncStatus = {
  pending: 'Chưa đồng bộ.', running: 'Đang đồng bộ…', ok: 'Đã đồng bộ.',
  error: 'Đồng bộ thất bại.', interrupted: 'Đồng bộ bị gián đoạn.',
};

function renderUmami(umami) {
  const { visible, configured, last_sync_at, rows, status, message } = umami;
  $('umami-card').hidden = !visible;
  $('umami-setup').hidden = configured;
  $('umami-time').textContent = last_sync_at ? new Date(last_sync_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—';
  $('umami-rows').textContent = formatNumber(rows);
  $('umami-state').textContent = configured ? [syncStatus[status], message].filter(Boolean).join(' ') : '';
  $('umami-state').classList.toggle('error', status === 'error' || status === 'interrupted');
  $('umami-sync').disabled = !configured || syncingUmami;
  clearTimeout(umamiTimer);
  if (status === 'running' && !$('connections').hidden) umamiTimer = setTimeout(refreshConnections, 1500);
}

async function refreshConnections() {
  try {
    const connections = await api('connections');
    const badge = document.querySelector('[data-connection="umami"]');
    badge.textContent = connections.umami.configured ? 'Đã cấu hình' : 'Chưa cấu hình';
    badge.classList.toggle('on', connections.umami.configured);
    facebook.render(connections.facebook);
    tiktok.render(connections.tiktok);
    if (!syncingUmami) renderUmami(connections.umami);
  } catch (error) {
    pageError(`Không thể tải thông tin kết nối. ${error.message}`);
  }
}

$('umami-sync').onclick = async () => {
  syncingUmami = true;
  $('umami-sync').disabled = true;
  $('umami-state').textContent = syncStatus.running;
  $('umami-state').classList.remove('error');
  try {
    const result = await api('sync/umami', 'POST', {});
    syncingUmami = false;
    renderUmami({ ...result, visible: true });
  } catch (error) {
    syncingUmami = false;
    $('umami-sync').disabled = false;
    $('umami-state').textContent = `Không thể đồng bộ Umami. ${error.message}`;
    $('umami-state').classList.add('error');
  }
};

async function loadCallbackUrls() {
  const me = await api('me');
  for (const key of ['facebook', 'tiktok']) $(`${key}-callback`).textContent = `${me.public_base_url}/api/connect/${key}/callback`;
  $('tiktok-prefix').textContent = `${me.public_base_url}/media/`;
  $('tiktok-website').textContent = `${me.public_base_url}/`;
}

function offerImport() {
  let status;
  try { status = JSON.parse(localStorage.getItem(KEY)); } catch { return; }
  if (!status || typeof status !== 'object' || Array.isArray(status) || !Object.keys(status).length || videos.some(v => v.posts.length)) return;
  $('import-banner').hidden = false;
  $('import-local').onclick = async () => {
    const button = $('import-local');
    button.disabled = true;
    pageError('');
    try {
      await api('import-local', 'POST', { status });
      try { localStorage.removeItem(KEY); } catch {}
      $('import-banner').hidden = true;
      render(await api('videos'));
    } catch (error) {
      pageError(`Không thể cập nhật trạng thái. ${error.message}`);
    } finally {
      button.disabled = false;
    }
  };
}

setVersionButtons();
api('videos').then(data => { render(data); offerImport(); return refreshConnections(); })
  .catch(error => pageError(`Không thể tải video. ${error.message}`));
if (location.hash === '#connections') tabs.find(tab => tab.dataset.panel === 'connections').click();
loadCallbackUrls().catch(error => pageError(`Không thể tải thông tin kết nối. ${error.message}`));
