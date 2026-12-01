import { formatNumber, setupStatistics } from './statistics.js';
import { compact, sparkline, videoKpis } from './video-stats.js';
import { setupFacebook } from './facebook.js';
import { setupTikTok } from './tiktok.js';
import { cover, platformState, recentSnapshots, renderActivity, renderCalendar, renderQueue, statusBadge, totals } from './dashboard.js';
import { availableVersion, badge, dateLabel, escape, icon, mediaUrl, noVoice, platformNames, published, setBusy,
  setVersionSelect, showInputDate, timeLabel, versionBadge, versionNames, vietnamDay } from './ui.js';

const $ = id => document.getElementById(id);
const KEY = 'desklab-video-status-v1';
const dialog = $('dlg');
const player = $('player');
const mobile = matchMedia('(max-width: 639px)');
const saves = new WeakMap();
const toggles = new WeakMap();
const pages = {
  overview: ['Tổng quan', 'home'], videos: ['Video', 'video'], calendar: ['Lịch đăng', 'calendar'],
  statistics: ['Thống kê', 'chart'], connections: ['Kết nối', 'link'],
};
let activePage = 'overview';
let videos = [];
let bio = {};
let dashboard, performance = {};
let statsRequest = 0;
let filter = 'all';
let version = 'sfx';
let view = 'list';
let rowFocus = -1;
let visibleRows = [];
let current = -1;
let drawerTab = 'publish';
let opener;
let toastTimer;
let activityRequest = 0;
let snapshots = [];
const connectionStates = {};

try {
  const stored = localStorage.getItem(KEY + '-ver');
  if (['silent', 'sfx', 'voice'].includes(stored)) version = stored;
  if (localStorage.getItem(KEY + '-view') === 'grid') view = 'grid';
} catch {}

const fullCaption = v => [v.caption, v.hashtags].filter(Boolean).join('\n\n');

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
  if (!message) return;
  const box = dialog.open ? $('drawer-toast') : $('toast');
  for (const other of document.querySelectorAll('.toast')) {
    if (other === box) continue;
    other.classList.remove('show');
    other.textContent = '';
  }
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.classList.remove('show'); box.textContent = ''; }, 2400);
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
    (dialog.open ? dialog : document.body).append(field);
    field.select();
    try { if (!document.execCommand('copy')) message = 'Không thể sao chép.'; }
    catch { message = 'Không thể sao chép.'; }
    field.remove();
    previous?.focus();
  }
  toast(message);
}

function renderStats() {
  if (dashboard) {
    const marks = videoKpis(dashboard, videos.length);
    $('overview-stats').innerHTML = $('stats').innerHTML = marks;
    $('overview-stats').setAttribute('aria-busy', 'false');
  }
  renderQueue(videos);
  renderCalendar(videos);
  renderActivity(videos, snapshots);
}

async function refreshActivity() {
  if (activePage !== 'overview') return;
  const request = ++activityRequest;
  snapshots = await recentSnapshots(videos, api).then(result => request === activityRequest ? result : snapshots);
  if (request === activityRequest) renderActivity(videos, snapshots);
}

function matches(v) {
  const q = $('q').value.trim().toLowerCase();
  if (filter === 'todo' && published(v, 'tiktok').length && published(v, 'facebook').length) return false;
  if (filter in platformNames && !published(v, filter).length) return false;
  if (filter === 'voice' && !v.voice) return false;
  return !q || [v.id, v.title, v.caption, v.caption_override, v.hashtags, v.slug].join(' ').toLowerCase().includes(q);
}

function renderGrid() {
  if (!dashboard) return;
  const voiceCount = videos.filter(video => video.voice).length;
  $('voice-count').textContent = `(${voiceCount})`;
  const voiceButton = $('ver').querySelector('[data-v="voice"]');
  voiceButton.disabled = !voiceCount;
  voiceButton.title = voiceCount ? '' : 'Chưa có video nào có lời đọc.';
  const previousFocus = document.activeElement?.closest('.card');
  const list = videos.map((v, i) => [v, i]).filter(([v]) => matches(v));
  const totalViews = v => totals(performance[v.id]).views ?? 0;
  const lastPosted = v => performance[v.id]?.posted_at ?? '';
  const isPosted = v => v.posts.some(post => post.status === 'published');
  const sort = $('video-sort').value;
  if (sort === 'views') list.sort(([a], [b]) => totalViews(b) - totalViews(a));
  if (sort === 'recent') list.sort(([a], [b]) => lastPosted(b).localeCompare(lastPosted(a)));
  if (sort === 'todo') list.sort(([a], [b]) => Number(isPosted(a)) - Number(isPosted(b)));
  visibleRows = list.map(([, i]) => i);
  if (!visibleRows.includes(rowFocus)) rowFocus = visibleRows[0];
  $('library').dataset.view = view;
  $('grid').setAttribute('aria-busy', 'false');
  $('library').classList.toggle('library-empty', !list.length);
  $('grid').innerHTML = list.length ? list.map(([v, i]) => {
    const pills = Object.entries(platformNames).map(([key, name]) => {
      const state = platformState(v, key);
      const post = v.posts.find(post => post.platform === key && post.status === state);
      const date = post?.posted_at ?? post?.scheduled_at ?? post?.created_at;
      return `<span class="platform-entry">${badge(name, state)}${state === 'published' && date ? `<small>${dateLabel(date)}</small>` : state ? statusBadge(state) : ''}</span>`;
    }).join('');
    const { views, likes } = totals(performance[v.id]);
    const updated = v.posts.map(post => post.updated_at).filter(Boolean).sort().at(-1);
    return `<button class="card" type="button" data-i="${i}" tabindex="${i === rowFocus ? 0 : -1}" aria-label="${escape(v.id)}. ${escape(v.title)}" aria-describedby="video-status-${i} video-metrics-${i}"${dialog.open && current === i ? ' aria-current="true"' : ''}>
      <span class="thumb">${cover(v)}${v.seconds ? `<span class="dur">${Math.round(v.seconds)} giây</span>` : ''}</span>
      <span class="video-number">${escape(v.id)}</span>
      <span class="video-copy"><span class="title" id="video-title-${i}"><span class="mobile-number">${escape(v.id)}. </span>${escape(v.title)}</span><small>${escape(v.caption ?? '')}</small></span>
      <span class="video-status" id="video-status-${i}">${pills}</span>
      <span class="sr-only" id="video-metrics-${i}">Lượt xem ${formatNumber(views)} · Lượt thích ${formatNumber(likes)}</span>
      <span class="video-views" aria-label="Lượt xem ${formatNumber(views)}" title="${formatNumber(views)}">${icon('eye')}${compact(views)}</span>
      <span class="video-likes" aria-label="Lượt thích ${formatNumber(likes)}" title="${formatNumber(likes)}">${icon('heart')}${compact(likes)}</span>
      <span class="video-updated">${dateLabel(updated)}</span>
      <span class="video-arrow">${icon('right')}</span>
    </button>`;
  }).join('') : '<p class="empty">Không có video nào khớp bộ lọc.</p>';
  if (previousFocus) (rowButton(Number(previousFocus.dataset.i)) ?? rowButton(rowFocus) ?? $('q')).focus();
}

const rowButton = index => $('grid').querySelector(`.card[data-i="${index}"]`);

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
  if (videos[current] === video && dialog.open) toast(state.failed.size ? 'Không thể lưu thay đổi.' : 'Đã lưu thay đổi.');
}

function postStats(post) {
  const section = $('post-stats-template').content.firstElementChild.cloneNode(true);
  section.insertAdjacentHTML('afterbegin', versionBadge(post.version));
  const form = section.querySelector('form');
  const fields = form.querySelector('fieldset');
  const state = section.querySelector('.post-stats-state');
  const latest = section.querySelector('.post-latest');
  const history = section.querySelector('.post-history');
  const list = history.querySelector('tbody');
  const submit = form.querySelector('button');
  const dateField = form.elements.namedItem('taken_at');
  dateField.defaultValue = vietnamDay(new Date());
  dateField.setAttribute('aria-label', 'Ngày ghi nhận');
  showInputDate(dateField);

  function status(message, error = false) {
    state.textContent = message;
    state.classList.toggle('error', error);
  }

  function controls(disabled) {
    fields.disabled = disabled;
    setBusy(submit, disabled);
    list.querySelectorAll('button').forEach(button => setBusy(button, disabled));
  }

  async function load(message = '') {
    const snapshots = await api(`posts/${post.id}/stats`);
    const describe = ({ views, likes, comments, shares, reach }) => `${formatNumber(views)} lượt xem · ${formatNumber(likes)} thích · ${formatNumber(comments)} bình luận · ${formatNumber(shares)} chia sẻ${reach == null ? '' : ` · ${formatNumber(reach)} tiếp cận`}`;
    latest.textContent = snapshots.length ? `Mới nhất · ${describe(snapshots[0])}` : 'Chưa có số liệu.';
    section.querySelector('.post-sparkline').innerHTML = sparkline(snapshots);
    history.hidden = !snapshots.length;
    list.replaceChildren(...snapshots.map(snapshot => {
      const item = document.createElement('tr');
      const date = dateLabel(snapshot.taken_at);
      for (const value of [date, ...['views', 'likes', 'comments', 'shares', 'reach'].map(key => formatNumber(snapshot[key]))]) {
        item.insertCell().textContent = value;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = 'Xóa';
      button.setAttribute('aria-label', `Xóa số liệu ngày ${date}`);
      button.onclick = () => mutate(async () => {
        await api(`stats/${snapshot.id}`, 'DELETE', {});
      }, 'Đã xóa số liệu.');
      item.insertCell().append(button);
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
      toast('Không thể lưu số liệu.');
      return;
    }
    void refreshDashboard();
    await refresh(message);
    toast(message === 'Đã xóa số liệu.' ? 'Đã xóa lần ghi nhận.' : 'Đã cập nhật lịch sử số liệu.');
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
      showInputDate(dateField);
    }, 'Đã lưu số liệu.');
  };
  status('Đang tải số liệu…');
  void refresh();
  return section;
}

function renderPosts(video) {
  tiktok.renderPosts(video);
  if (!toggles.has(video)) toggles.set(video, new Set());
  const inFlight = toggles.get(video);
  for (const [platform, name] of Object.entries(platformNames)) {
    const list = document.querySelector(`[data-posts="${platform}"]`);
    list.replaceChildren();
    $(`${platform}-post-badge`).innerHTML = statusBadge(platformState(video, platform));
    const posts = published(video, platform);
    for (const post of posts.length ? posts : [null]) {
      const row = $('post-template').content.firstElementChild.cloneNode(true);
      const [check, link, date] = row.querySelectorAll('input');
      const versionSelect = row.querySelector('select');
      const versionMark = row.querySelector('.post-version');
      versionSelect.closest('label').hidden = Boolean(post && post.source !== 'manual');
      versionSelect.setAttribute('aria-label', `Phiên bản bài đăng ${name}`);
      setVersionSelect(versionSelect, video, post ? post.version : availableVersion(video, version));
      versionSelect.disabled = inFlight.has(`toggle:${post?.id ?? platform}`);
      if (!post) versionSelect.dataset.newPostVersion = '';
      else versionMark.innerHTML = versionBadge(post.version);
      const openLink = row.querySelector('a');
      const setPostLink = value => {
        openLink.hidden = !/^https?:\/\//i.test(value ?? '');
        if (openLink.hidden) openLink.removeAttribute('href');
        else openLink.href = value;
      };
      const key = `toggle:${post?.id ?? platform}`;
      row.querySelector('.check span').textContent = `Đã đăng ${name}`;
      check.checked = Boolean(post) !== inFlight.has(key);
      check.disabled = inFlight.has(key);
      link.value = post?.url ?? '';
      setPostLink(post?.url);
      date.value = post?.posted_at ? vietnamDay(new Date(post.posted_at)) : '';
      link.setAttribute('aria-label', `Link bài đăng ${name}`);
      date.setAttribute('aria-label', `Ngày đăng ${name}`);
      showInputDate(date);
      link.disabled = date.disabled = !post || check.disabled;
      link.closest('label').hidden = date.closest('label').hidden = !post;
      check.onchange = () => {
        const chosenVersion = versionSelect.value || null;
        inFlight.add(key);
        check.disabled = link.disabled = date.disabled = versionSelect.disabled = true;
        save(video, key, async () => {
          inFlight.add(key);
          try {
            if (post) {
              await api(`posts/${post.id}`, 'DELETE', {});
              video.posts = video.posts.filter(p => p.id !== post.id);
            } else {
              video.posts.push(await api(`videos/${video.id}/posts`, 'POST', {
                platform, posted_at: vietnamDay(new Date()), version: chosenVersion,
              }));
            }
            renderStats();
            renderGrid();
            void refreshDashboard();
          } finally {
            inFlight.delete(key);
            if (videos[current] === video) {
              const focused = dialog.open && (document.activeElement === check || (row.isConnected && document.activeElement === document.body));
              renderPosts(video);
              if (focused) list.querySelector('input')?.focus();
            }
          }
        });
      };
      if (post) {
        const update = (field, value) => {
          save(video, `${post.id}:${field}`, async () => {
            Object.assign(post, await api(`posts/${post.id}`, 'PATCH', { [field]: value }));
            if (field === 'url') setPostLink(post.url);
            if (field === 'version') {
              versionMark.innerHTML = versionBadge(post.version);
              if (!$('statistics').hidden) void loadStatistics();
            }
            if (field === 'posted_at') void refreshDashboard();
          });
        };
        link.oninput = () => {
          const value = link.value;
          link.setCustomValidity(value && !/^https?:\/\//i.test(value) ? 'Nhập link bắt đầu bằng https:// hoặc http://.' : '');
          link.nextElementSibling.textContent = link.validity.valid ? '' : link.validationMessage;
          link.setAttribute('aria-invalid', String(!link.validity.valid));
          if (link.validity.valid) update('url', value);
        };
        date.onchange = () => {
          showInputDate(date);
          if (date.validity.valid) update('posted_at', date.value);
        };
        versionSelect.onchange = () => update('version', versionSelect.value || null);
      }
      row.dataset.platform = platform;
      list.append(row);
    }
  }
  if (drawerTab === 'metrics') renderMetrics(video);
}

function renderMetrics(video) {
  $('metric-posts').replaceChildren(...Object.entries(platformNames).map(([platform, name]) => {
    const article = document.createElement('article');
    article.className = 'metric-card';
    article.innerHTML = `<h3>${icon(platform === 'tiktok' ? 'send' : 'video')}${name}</h3>`;
    const posts = published(video, platform);
    if (posts.length) article.append(...posts.map(postStats));
    else article.insertAdjacentHTML('beforeend', '<p class="note">Chưa có bài đăng để ghi nhận số liệu.</p>');
    return article;
  }));
}

function setVersionButtons(video) {
  $('ver').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.v === version)));
  if (!video) return;
  const selected = availableVersion(video, version);
  $('dlg-ver').querySelectorAll('button').forEach(button => {
    const key = button.dataset.v;
    button.disabled = !video[key];
    button.title = key === 'voice' && !video.voice ? noVoice : '';
    button.setAttribute('aria-pressed', String(key === selected));
  });
}

function showDuration() {
  const duration = player.readyState >= 1 ? player.duration : NaN;
  $('dlg-duration').textContent = Number.isFinite(duration) ? `${Math.round(duration)} giây` : '—';
}

function fillPlayer(video, continuePlayback = false) {
  const selected = availableVersion(video, version);
  const file = video[selected];
  const url = mediaUrl(file);
  if (player.getAttribute('src') !== url) {
    const time = continuePlayback ? player.currentTime : 0;
    const playing = continuePlayback && !player.paused;
    player.onloadedmetadata = () => {
      showDuration();
      if (time && Number.isFinite(player.duration) && time < player.duration) player.currentTime = time;
      if (playing && dialog.open) player.play().catch(() => {});
    };
    player.src = url;
  }
  showDuration();
  if (video.cover) player.poster = mediaUrl(video.cover);
  else player.removeAttribute('poster');
  $('dl').href = url;
  $('dl').download = file.split('/').pop();
  const fallback = $('version-fallback');
  fallback.hidden = version === selected;
  fallback.textContent = version === selected ? '' : `Chưa có bản ${versionNames[version].toLowerCase()}. Đang dùng bản ${versionNames[selected].toLowerCase()}.`;
}
player.ondurationchange = showDuration;

const drawerTabs = [...dialog.querySelectorAll('[role="tab"]')];
function selectDrawerTab(name, focus = false) {
  drawerTab = name;
  for (const tab of drawerTabs) {
    const selected = tab.id === `tab-${name}`;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !selected;
    if (selected && focus) tab.focus();
  }
  if (name === 'metrics') renderMetrics(videos[current]);
}

function open(index, action, trigger = document.activeElement) {
  if (!videos[index]) return;
  const firstOpen = !dialog.open;
  if (firstOpen) opener = trigger;
  current = index;
  $('grid').querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  rowButton(index)?.setAttribute('aria-current', 'true');
  const v = videos[current];
  $('dlg-number').textContent = v.id;
  $('dlg-title').textContent = v.title;
  $('dlg-meta').innerHTML = [
    ['clock', 'Thời lượng', '—'],
    ['expand', 'Kích thước', '1080 × 1920'],
    ['file', 'Dung lượng', v.mb ? `${formatNumber(v.mb)} MB` : '—'],
  ].map(([symbol, label, value]) => `<div>${icon(symbol)}<dt>${label}</dt><dd${symbol === 'clock' ? ' id="dlg-duration"' : ''}>${value}</dd></div>`).join('');
  player.pause();
  setVersionButtons(v);
  fillPlayer(v);
  $('cap').value = v.caption_override ?? fullCaption(v);
  $('l-tt').textContent = v.links.tiktok;
  $('l-fb').textContent = v.links.facebook;
  for (const platform of Object.keys(platformNames)) $(`bio-${platform}`).textContent = bio[platform] ?? '';
  $('memo').value = v.memo ?? '';
  $('prev').disabled = current <= 0;
  $('nxt').disabled = current >= videos.length - 1;
  const selectedTab = action === 'metrics' ? 'metrics' : firstOpen || action ? 'publish' : drawerTab;
  drawerTab = 'publish';
  renderPosts(v);
  selectDrawerTab(selectedTab);
  facebook.open(v, version, $('cap').value);
  tiktok.open(v, version);
  updateSaveState(v);
  dialog.querySelector('.drawer-scroll').scrollTop = 0;
  if (firstOpen) dialog.showModal();
  if (action === 'tiktok' || action === 'facebook') quickPublish(action);
}

function quickPublish(platform) {
  selectDrawerTab('publish');
  const form = $(platform === 'tiktok' ? 'tiktok-draft-form' : 'publish-form');
  const target = form.closest('.publish-panel');
  target.tabIndex = -1;
  const button = form.querySelector('[type="submit"]');
  (form.hidden || button.matches(':disabled') ? target : button).focus({ preventScroll: true });
  target.scrollIntoView({ block: 'start' });
  if (!form.hidden && !button.matches(':disabled')) form.requestSubmit(button);
}

function render(data) {
  videos = data.videos;
  bio = data.bio;
  dashboard = data.dashboard;
  performance = data.performance;
  $('sub').textContent = `${videos.length} video trong thư viện · Cập nhật ${timeLabel(data.built)}`;
  renderStats();
  renderGrid();
  void refreshActivity();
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
    void refreshActivity();
  } catch (error) { pageError(`Không thể tải số liệu video. ${error.message}`); }
}

$('q').oninput = () => {
  if (activePage !== 'videos' && $('q').value.trim()) showPage('videos', false);
  renderGrid();
};
$('video-sort').onchange = renderGrid;
$('grid').onclick = event => {
  const card = event.target.closest('.card');
  if (card) open(Number(card.dataset.i), undefined, card);
};
$('grid').addEventListener('focusin', event => {
  const card = event.target.closest('.card');
  if (!card) return;
  const previous = rowButton(rowFocus);
  if (previous) previous.tabIndex = -1;
  rowFocus = Number(card.dataset.i);
  card.tabIndex = 0;
});
$('grid').onkeydown = event => {
  if (!event.target.matches('.card') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const next = visibleRows.indexOf(rowFocus) + (event.key === 'ArrowUp' ? -1 : 1);
  rowButton(visibleRows[next])?.focus();
};

const viewButtons = [...document.querySelectorAll('[data-view]')];
function setViewButtons() {
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
}
for (const button of viewButtons) button.onclick = () => {
  view = button.dataset.view;
  try { localStorage.setItem(KEY + '-view', view); } catch {}
  setViewButtons();
  $('library').dataset.view = view;
};
function setFilter(value) {
  filter = value;
  $('filters').querySelectorAll('[data-f]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.f === filter)));
  renderGrid();
}
$('filters').onclick = e => {
  const button = e.target.closest('[data-f]');
  if (button) setFilter(button.dataset.f);
};
const pickVersion = e => {
  const button = e.target.closest('[data-v]');
  if (!button || button.disabled || version === button.dataset.v) return;
  const video = dialog.open ? videos[current] : null;
  version = button.dataset.v;
  try { localStorage.setItem(KEY + '-ver', version); } catch {}
  setVersionButtons(video);
  if (video) {
    fillPlayer(video, true);
    facebook.selectVersion(version);
    tiktok.selectVersion(version);
    dialog.querySelectorAll('[data-new-post-version]').forEach(select => { select.value = availableVersion(video, version); });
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
dialog.addEventListener('click', event => {
  if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) dialog.close();
});
dialog.addEventListener('close', () => {
  facebook.close();
  tiktok.close();
  player.pause();
  $('grid').querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  const replacement = opener?.dataset.i === undefined
    ? [...$(activePage).querySelectorAll('[data-open-video]')].find(button => button.dataset.openVideo === opener?.dataset.openVideo && button.dataset.action === opener?.dataset.action)
    : rowButton(Number(opener.dataset.i));
  const target = [opener, replacement, rowButton(rowFocus), $('open-next'), $('page-title')].find(element => element && !element.matches(':disabled') && element.getClientRects().length);
  target?.focus();
});
dialog.addEventListener('keydown', e => {
  if (e.key === 'Tab') {
    const stops = [...dialog.querySelectorAll('a[href], button, input, select, textarea, summary, video[controls], [tabindex="0"]')]
      .filter(node => !node.matches(':disabled,[tabindex="-1"]') && node.getClientRects().length);
    const first = stops[0], last = stops.at(-1);
    if (e.shiftKey && e.target === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && e.target === last) { e.preventDefault(); first?.focus(); }
    return;
  }
  if (e.target.getAttribute('role') === 'tab') {
    const index = drawerTabs.indexOf(e.target);
    const next = { ArrowLeft: (index + 2) % 3, ArrowRight: (index + 1) % 3, Home: 0, End: 2 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      selectDrawerTab(drawerTabs[next].id.slice(4), true);
    }
    return;
  }
  if (/TEXTAREA|INPUT|VIDEO|SELECT/.test(e.target.tagName)) return;
  if (e.key === 'ArrowRight' && current < videos.length - 1) open(current + 1);
  if (e.key === 'ArrowLeft' && current > 0) open(current - 1);
});
for (const tab of drawerTabs) tab.onclick = () => selectDrawerTab(tab.id.slice(4));
for (const button of dialog.querySelectorAll('[data-sheet]')) button.onclick = () => {
  if (button.dataset.sheet === 'copy') $('copy-cap').click();
  else quickPublish(button.dataset.sheet);
};
const handle = dialog.querySelector('.drawer-handle');
let dragStart;
handle.onpointerdown = event => {
  dragStart = event.clientY;
  handle.setPointerCapture(event.pointerId);
};
handle.onpointerup = event => {
  if (dragStart !== undefined && event.clientY - dragStart > 55) dialog.close();
  dragStart = undefined;
};
handle.onpointercancel = () => { dragStart = undefined; };

const loadStatistics = setupStatistics(api);
const tabs = Object.entries(pages).map(([key, [label, symbol]]) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.panel = key;
  button.className = 'nav-item';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-controls', key);
  button.innerHTML = `${icon(symbol)}<span>${label}</span>`;
  button.onclick = () => showPage(key);
  return button;
});
$('app-nav').append(...tabs);
document.querySelectorAll('[data-icon]').forEach(element => element.innerHTML = icon(element.dataset.icon));

function showPage(key, resetScroll = true) {
  if (!Object.hasOwn(pages, key)) return;
  activePage = key;
  document.body.dataset.page = key;
  $('page-title').textContent = pages[key][0];
  for (const tab of tabs) {
    const selected = tab.dataset.panel === key;
    if (selected) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
    $(tab.dataset.panel).hidden = !selected;
  }
  if (resetScroll) window.scrollTo(0, 0);
  if (key === 'statistics') void loadStatistics();
  if (key === 'connections') void refreshConnections();
  if (key === 'overview') void refreshActivity();
}

function setSearch(open) {
  document.body.classList.toggle('search-open', open);
  $('search-toggle').setAttribute('aria-expanded', String(open));
  if (open) $('q').focus();
}
$('search-toggle').onclick = () => setSearch(!document.body.classList.contains('search-open'));
$('q').onkeydown = event => {
  if (event.key === 'Escape' && mobile.matches) {
    event.preventDefault();
    setSearch(false);
    $('search-toggle').focus();
  }
};
document.addEventListener('keydown', event => {
  if (event.key !== '/' || dialog.open || event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  setSearch(true);
});
$('rail-toggle').onclick = event => {
  const expanded = document.body.classList.toggle('rail-expanded');
  const label = expanded ? 'Thu gọn thanh bên' : 'Mở rộng thanh bên';
  event.currentTarget.title = label;
  event.currentTarget.setAttribute('aria-label', label);
  event.currentTarget.setAttribute('aria-expanded', String(expanded));
};
function placeLogout() {
  (mobile.matches ? $('connections') : document.querySelector('.sidebar-footer')).append($('logout-form'));
}
mobile.addEventListener('change', placeLogout);
placeLogout();
document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.go) showPage(button.dataset.go);
  if (button.hasAttribute('data-unposted')) {
    $('q').value = '';
    setFilter('todo');
    showPage('videos');
    $('filters').querySelector('[data-f="todo"]').focus();
  }
  if (button.hasAttribute('data-next')) open(Number($('open-next').dataset.openVideo), undefined, button);
  if (button.dataset.openVideo) open(Number(button.dataset.openVideo), button.dataset.action, button);
  if (button.dataset.sync) $(`${button.dataset.sync}-sync`).click();
});

function renderConnection(platform, data, busy) {
  connectionStates[platform] = { ...data, busy };
  const items = Object.entries(platformNames);
  $('sidebar-connections').innerHTML = items.map(([key, label]) => {
    const connected = connectionStates[key]?.connected;
    const status = connected ? 'Đã kết nối' : 'Chưa kết nối';
    return `<div class="sidebar-platform" title="${label} · ${status}"><span class="status-dot${connected ? ' connected' : ''}"></span><span>${label}</span><span class="sr-only">${status}</span></div>`;
  }).join('');
  const box = $('overview-connections');
  const focused = document.activeElement?.dataset.sync;
  box.innerHTML = items.map(([key, label]) => {
    const state = connectionStates[key];
    if (!state) return '<div class="skeleton"></div>';
    const { configured, connected, needs_reconnect: reconnect, last_sync_at: lastSync } = state;
    const status = !configured ? 'Chưa cấu hình' : reconnect ? 'Cần kết nối lại' : connected ? 'Đã kết nối' : 'Chưa kết nối';
    const available = key === 'tiktok' ? state.can_sync : connected;
    const syncing = state.busy || state.sync_status === 'running';
    return `<article class="overview-connection">
      <div class="overview-platform-head"><span class="icon-box">${icon(key === 'tiktok' ? 'send' : 'video')}</span><strong>${label}</strong>${badge(status, connected ? 'published' : '')}</div>
      <dl class="connection-details"><dt>Lần đồng bộ gần nhất</dt><dd>${lastSync ? timeLabel(lastSync) : 'Chưa đồng bộ'}</dd></dl>
      ${available ? `<button class="btn" type="button" data-sync="${key}" aria-busy="${syncing}" ${syncing ? 'disabled' : ''}>${icon('sync')}${syncing ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}</button>` : '<button class="btn" type="button" data-go="connections">Chi tiết kết nối</button>'}
    </article>`;
  }).join('');
  if (focused) box.querySelector(`[data-sync="${focused}"]`)?.focus();
}

const connectorUi = {
  videos: () => videos,
  toast,
  renderConnection,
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
    void refreshActivity();
    if (dialog.open && videos[current]) renderPosts(videos[current]);
    if (!$('statistics').hidden) await loadStatistics();
  },
  updatePost(video, post) {
    const previous = video.posts.find(item => item.id === post.id);
    const changed = !previous || previous.status !== post.status || previous.processing_status !== post.processing_status;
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

let umamiTimer;
let syncingUmami = false;
const syncStatus = {
  pending: 'Chưa đồng bộ.', running: 'Đang đồng bộ…', ok: 'Đã đồng bộ.',
  error: 'Đồng bộ thất bại.', interrupted: 'Đồng bộ bị gián đoạn.',
};

function renderUmami(umami) {
  const { visible, configured, last_sync_at, rows, status, message } = umami;
  $('umami-card').hidden = !visible || !configured;
  $('umami-setup').hidden = configured;
  $('umami-time').textContent = timeLabel(last_sync_at);
  $('umami-rows').textContent = formatNumber(rows);
  $('umami-state').textContent = configured ? [syncStatus[status], message].filter(Boolean).join(' ') : '';
  $('umami-state').classList.toggle('error', status === 'error' || status === 'interrupted');
  setBusy($('umami-sync'), syncingUmami || status === 'running');
  $('umami-sync').disabled ||= !configured;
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
  setBusy($('umami-sync'), true);
  $('umami-state').textContent = syncStatus.running;
  $('umami-state').classList.remove('error');
  try {
    const result = await api('sync/umami', 'POST', {});
    syncingUmami = false;
    renderUmami({ ...result, visible: true });
    toast(result.status === 'ok' ? 'Đã đồng bộ Umami.' : 'Không thể đồng bộ Umami.');
  } catch (error) {
    syncingUmami = false;
    setBusy($('umami-sync'), false);
    $('umami-state').textContent = `Không thể đồng bộ Umami. ${error.message}`;
    $('umami-state').classList.add('error');
    toast('Không thể đồng bộ Umami.');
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
    setBusy(button, true);
    pageError('');
    try {
      await api('import-local', 'POST', { status });
      try { localStorage.removeItem(KEY); } catch {}
      $('import-banner').hidden = true;
      render(await api('videos'));
      toast('Đã chuyển trạng thái.');
    } catch (error) {
      pageError(`Không thể cập nhật trạng thái. ${error.message}`);
    } finally {
      setBusy(button, false);
    }
  };
}

setVersionButtons();
setViewButtons();
const startPage = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
showPage(startPage, false);
api('videos').then(data => { render(data); offerImport(); return refreshConnections(); })
  .catch(error => {
    pageError(`Không thể tải video. ${error.message}`);
    for (const element of [$('grid'), $('overview-stats'), $('next'), $('activity')]) {
      element.replaceChildren();
      element.setAttribute('aria-busy', 'false');
    }
  });
loadCallbackUrls().catch(error => pageError(`Không thể tải thông tin kết nối. ${error.message}`));
