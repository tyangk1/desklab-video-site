import { availableVersion, setBusy, setVersionSelect, showInputDate, timeLabel as time, versionBadge } from './ui.js';

const $ = id => document.getElementById(id);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const callbackMessages = {
  state: 'Phiên kết nối đã hết hạn hoặc đã được dùng. Vui lòng thử lại.',
  denied: 'Bạn đã hủy kết nối hoặc chưa cấp quyền.',
  permissions: 'Meta chưa cấp đủ quyền cho Trang Facebook.',
  empty: 'Không tìm thấy Trang Facebook bạn có quyền quản lý.',
  failed: 'Không thể kết nối Facebook. Vui lòng kiểm tra cấu hình và thử lại.',
  unconfigured: 'Facebook chưa cấu hình.',
  connected: 'Đã kết nối Facebook.',
  pick: 'Chọn Trang bạn muốn dùng với DeskLab.',
};
const processingLabels = {
  processing: 'Facebook đang xử lý Reel.', ready: 'Facebook đã xử lý xong video.',
  published: 'Reel đã đăng.', scheduled: 'Facebook đã xác nhận lịch đăng.',
  error: 'Facebook báo lỗi khi xử lý Reel.',
};

function option(value, label) {
  return new Option(label, value);
}

export function setupFacebook(api, { videos, reload, updatePost, renderConnection, toast }) {
  const form = $('publish-form');
  const fields = form.querySelector('fieldset');
  const submit = form.querySelector('button');
  const mode = form.elements.namedItem('mode');
  const version = form.elements.namedItem('version');
  const schedule = form.elements.namedItem('scheduled_at');
  const description = form.elements.namedItem('description');
  const publishing = new Set();
  const polling = new Set();
  const requests = new Map();
  let current, data, busy = false;
  const messages = new Map();

  const callback = new URL(location.href).searchParams.get('facebook');
  if (callback) {
    const url = new URL(location.href);
    url.searchParams.delete('facebook');
    history.replaceState(null, '', url);
  }
  const callbackMessage = callbackMessages[callback];
  let feedback = callbackMessage ? { text: callbackMessage, error: !['connected', 'pick'].includes(callback) } : null;

  function setState(id, text, error = false) {
    $(id).textContent = text ?? '';
    $(id).classList.toggle('error', error);
  }

  function renderReels(reels) {
    $('facebook-unmatched').hidden = !reels.length;
    $('facebook-reels').replaceChildren(...reels.map(reel => {
      const row = document.createElement('form');
      row.className = 'reel-match';
      const link = document.createElement('a');
      link.href = reel.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = reel.description.trim().slice(0, 110) || `Reel ${reel.id}`;
      const controls = document.createElement('div');
      controls.className = 'row';
      const select = document.createElement('select');
      select.className = 'field';
      select.required = true;
      select.setAttribute('aria-label', `Video để ghép với Reel ${reel.id}`);
      select.append(option('', 'Chọn video'), ...videos().map(v => option(v.id, `${v.id}. ${v.title}`)));
      const button = document.createElement('button');
      button.className = 'btn';
      button.textContent = 'Ghép Reel';
      controls.append(select, button);
      row.append(link, controls);
      row.onsubmit = event => {
        event.preventDefault();
        if (busy) return;
        void action('connect/facebook/link', { reel_id: reel.id, video_id: select.value }, 'Đã ghép Reel.', true);
      };
      return row;
    }));
  }

  function render(state) {
    data = state;
    const { configured, connected, needs_reconnect: needsReconnect, page, pages, unmatched, sync_status: syncStatus } = state;
    const badge = document.querySelector('[data-connection="facebook"]');
    badge.textContent = !configured ? 'Chưa cấu hình' : needsReconnect ? 'Cần kết nối lại' : connected ? 'Đã kết nối' : 'Chưa kết nối';
    badge.classList.toggle('on', connected);
    $('facebook-picker').hidden = !pages.length;
    setBusy($('facebook-picker').querySelector('button'), busy);
    const activeOption = $('facebook-pages').value;
    $('facebook-pages').replaceChildren(...pages.map(page => option(page.id, page.name)));
    if (pages.some(page => page.id === activeOption)) $('facebook-pages').value = activeOption;
    $('facebook-connect').hidden = !configured || connected || Boolean(pages.length);
    $('facebook-connect').textContent = needsReconnect ? 'Kết nối lại Facebook' : 'Kết nối Facebook';
    $('facebook-details').hidden = false;
    $('facebook-page').textContent = page?.name ?? '—';
    $('facebook-time').textContent = state.last_sync_at ? time(state.last_sync_at) : 'Chưa đồng bộ';
    $('facebook-quota').textContent = page ? `${state.publish_count}/${state.publish_limit}` : '—';
    $('facebook-sync').hidden = !connected;
    setBusy($('facebook-sync'), busy || syncStatus === 'running');
    $('facebook-disconnect').hidden = !page && !pages.length;
    $('facebook-disconnect').disabled = busy;
    const fallback = syncStatus === 'ok' ? 'Đã đồng bộ.' : syncStatus === 'running' ? 'Đang đồng bộ…' : state.sync_message;
    setState('facebook-state', feedback?.text ?? fallback, feedback?.error ?? syncStatus === 'error');
    renderReels(unmatched);
    if (current) renderPublish();
    renderConnection('facebook', state, busy);
  }

  async function action(endpoint, body, success, refresh = false) {
    busy = true;
    feedback = { text: endpoint === 'sync/facebook' ? 'Đang đồng bộ…' : 'Đang lưu…' };
    render(data);
    try {
      data = await api(endpoint, 'POST', body);
      feedback = data.sync_status === 'error' && endpoint === 'sync/facebook' ?
        { text: data.sync_message, error: true } : { text: success };
      if (refresh) await reload();
    } catch (error) {
      feedback = { text: error.message, error: true };
      try { data = (await api('connections')).facebook; } catch {}
    } finally {
      busy = false;
      render(data);
      if (endpoint === 'sync/facebook') toast(feedback?.error ? 'Không thể đồng bộ Facebook.' : 'Đã đồng bộ Facebook.');
    }
  }

  $('facebook-picker').onsubmit = event => {
    event.preventDefault();
    if (!busy) void action('connect/facebook/page', { page_id: $('facebook-pages').value }, 'Đã kết nối Facebook.');
  };
  $('facebook-sync').onclick = () => action('sync/facebook', {}, 'Đã đồng bộ.', true);
  $('facebook-disconnect').onclick = () => action('connect/facebook/disconnect', {}, 'Đã ngắt kết nối Facebook.');

  function renderPublish() {
    const enabled = data?.connected;
    $('publish-account').textContent = enabled ? `${data.page.name} · Reel công khai · ${data.publish_count}/${data.publish_limit} Reel đã gửi trong 24 giờ` :
      !data?.configured ? 'Chưa cấu hình' : data.needs_reconnect ? 'Cần kết nối lại' : 'Chưa kết nối';
    form.hidden = !enabled;
    fields.disabled = !enabled || publishing.has(current.id);
    setBusy(submit, publishing.has(current.id));
    const message = messages.get(current.id);
    const post = current.posts.find(post => post.platform === 'facebook' && post.processing_status);
    const saved = post?.status === 'scheduled' ? `Hẹn giờ ${time(post.scheduled_at)}. ` : '';
    setState('publish-status', message?.text ?? (post ? saved + processingLabels[post.processing_status] : ''),
      message?.error ?? post?.processing_status === 'error');
    const scheduled = current.posts.filter(post => post.platform === 'facebook' && post.status === 'scheduled' && post.scheduled_at);
    const dates = $('publish-scheduled');
    dates.hidden = !scheduled.length;
    dates.replaceChildren(...scheduled.map(post => {
      const item = document.createElement('li');
      item.textContent = `Hẹn giờ ${time(post.scheduled_at)}`;
      item.insertAdjacentHTML('beforeend', ` ${versionBadge(post.version)}`);
      return item;
    }));
    const scheduling = mode.value === 'schedule';
    $('publish-schedule').hidden = !scheduling;
    schedule.required = scheduling;
    if (scheduling) showInputDate(schedule);
    $('publish-window').textContent = enabled ? `Sau hơn ${data.schedule_min_minutes} phút, trong vòng ${data.schedule_max_days} ngày.` : '';
    submit.textContent = scheduling ? 'Hẹn giờ' : 'Đăng ngay';
  }

  function publishMessage(video, text, error = false) {
    messages.set(video.id, { text, error });
    if (current?.id === video.id) renderPublish();
  }

  async function poll(video, post) {
    if (polling.has(post.id)) return;
    polling.add(post.id);
    try {
      for (const ms of [0, 1100, 1900]) {
        if (ms) await delay(ms);
        const next = await api(`connect/facebook/posts/${post.id}/status`);
        updatePost(video, next);
        const prefix = next.status === 'scheduled' ? `Hẹn giờ ${time(next.scheduled_at)}. ` : '';
        publishMessage(video, prefix + processingLabels[next.processing_status], next.processing_status === 'error');
        if (!['processing', 'ready'].includes(next.processing_status)) break;
      }
    } catch (error) {
      publishMessage(video, error.message, true);
    } finally {
      polling.delete(post.id);
    }
  }

  function requestKey(key) {
    try {
      const previous = sessionStorage.getItem(key);
      if (previous) return previous;
    } catch {}
    return requests.get(key) ?? crypto.randomUUID();
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (!data?.connected || publishing.has(current.id)) return;
    const scheduled = mode.value === 'schedule';
    const question = scheduled ? `Hẹn giờ đăng Reel công khai lên Page ${data.page.name}?` : `Đăng Reel công khai lên Page ${data.page.name} ngay bây giờ?`;
    if (!window.confirm(question)) return;
    const video = current;
    const key = `dlv-facebook-${data.page.id}-${video.id}`;
    const requestId = requestKey(key);
    requests.set(key, requestId);
    try { sessionStorage.setItem(key, requestId); } catch {}
    const body = { ...Object.fromEntries(new FormData(form)), request_id: requestId };
    publishing.add(video.id);
    publishMessage(video, 'Đang gửi Reel lên Facebook…');
    try {
      const post = await api(`videos/${video.id}/facebook/publish`, 'POST', body);
      updatePost(video, post);
      requests.delete(key);
      try { sessionStorage.removeItem(key); } catch {}
      publishMessage(video, post.status === 'scheduled' ? `Hẹn giờ ${time(post.scheduled_at)}. Facebook đang xử lý Reel.` :
        'Đã gửi Reel. Facebook đang xử lý.');
      void poll(video, post);
    } catch (error) {
      publishMessage(video, error.message, true);
    } finally {
      publishing.delete(video.id);
      try { render((await api('connections')).facebook); }
      catch { if (current?.id === video.id) renderPublish(); }
    }
  };

  mode.onchange = renderPublish;
  const selectVersion = preferred => setVersionSelect(version, current, availableVersion(current, preferred));
  return {
    render,
    selectVersion,
    open(video, preferred, caption) {
      current = video;
      form.reset();
      selectVersion(preferred);
      description.value = [caption, `Luyện thử miễn phí: ${video.links.facebook}`].filter(Boolean).join('\n\n');
      renderPublish();
      const post = video.posts.find(post => post.platform === 'facebook' && (['processing', 'ready'].includes(post.processing_status) ||
        (post.status === 'scheduled' && Date.parse(post.scheduled_at) <= Date.now() && post.processing_status !== 'error')));
      if (post && data?.connected) void poll(video, post);
    },
    close() { current = null; },
  };
}
