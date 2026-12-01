import { formatNumber } from './statistics.js';
import { availableVersion, setBusy, setVersionSelect, timeLabel, versionBadge } from './ui.js';

const $ = id => document.getElementById(id);
const callbackMessages = {
  state: 'Phiên kết nối đã hết hạn hoặc đã được dùng. Vui lòng thử lại.',
  denied: 'Bạn đã hủy kết nối TikTok hoặc chưa cấp quyền.',
  permissions: 'TikTok chưa cấp quyền đọc thông tin tài khoản.',
  failed: 'Không thể kết nối TikTok. Vui lòng kiểm tra cấu hình và thử lại.',
  unconfigured: 'TikTok chưa cấu hình.',
  connected: 'Đã kết nối TikTok.',
};
const draftMessages = {
  processing: 'TikTok đang xử lý video. Hãy kiểm tra Hộp thư trong app TikTok.',
  inbox: 'Đã gửi vào Hộp thư TikTok.',
  error: 'TikTok báo lỗi khi xử lý video. Bạn có thể gửi lại.',
};

function setMessage(id, message, error = false) {
  $(id).textContent = message ?? '';
  $(id).classList.toggle('error', error);
}

export function setupTikTok(api, { videos, reload, updatePost, renderConnection, toast }) {
  const form = $('tiktok-draft-form');
  const fields = form.querySelector('fieldset');
  const version = form.elements.namedItem('version');
  const publishing = new Set();
  const messages = new Map();
  const requests = new Map();
  let data, current, busy = false;
  const url = new URL(location.href);
  const callback = url.searchParams.get('tiktok');
  if (callback) {
    url.searchParams.delete('tiktok');
    history.replaceState(null, '', url);
  }
  let feedback = callbackMessages[callback] ? { text: callbackMessages[callback], error: callback !== 'connected' } : null;

  function renderMatches() {
    $('tiktok-unmatched').hidden = !data.unmatched.length;
    $('tiktok-matches').replaceChildren(...data.unmatched.map(video => {
      const match = document.createElement('form');
      match.className = 'reel-match';
      const label = document.createElement(video.url ? 'a' : 'span');
      if (video.url) {
        label.href = video.url;
        label.target = '_blank';
        label.rel = 'noopener noreferrer';
      }
      label.textContent = video.description.trim().slice(0, 110) || `Video TikTok ${video.id}`;
      const controls = document.createElement('div');
      controls.className = 'row';
      const select = document.createElement('select');
      select.className = 'field';
      select.required = true;
      select.disabled = busy;
      select.setAttribute('aria-label', `Video để ghép với TikTok ${video.id}`);
      select.append(new Option('Chọn video'), ...videos().map(v => new Option(`${v.id}. ${v.title}`, v.id)));
      select.options[0].value = '';
      if (videos().some(v => v.id === video.suggested_video_id)) select.value = video.suggested_video_id;
      const button = document.createElement('button');
      button.className = 'btn';
      button.disabled = busy;
      button.textContent = 'Ghép video';
      controls.append(select, button);
      match.append(label, controls);
      match.onsubmit = event => {
        event.preventDefault();
        if (!busy) void action('connect/tiktok/link', { tiktok_id: video.id, video_id: select.value }, 'Đã ghép video TikTok.', true);
      };
      return match;
    }));
  }

  function draftReason() {
    if (!data?.configured) return 'Chưa cấu hình';
    if (data.needs_reconnect) return 'Cần kết nối lại';
    if (!data.connected) return 'Chưa kết nối';
    if (!data.can_upload) return 'TikTok chưa cấp quyền gửi video. Hãy kết nối lại để cấp quyền video.upload.';
    if (!data.prefix_verified) return 'Chưa xác minh tiền tố URL trong mục Kết nối.';
    return '';
  }

  function renderDraft() {
    if (!current) return;
    const reason = draftReason();
    fields.disabled = Boolean(reason) || publishing.has(current.id);
    setBusy(form.querySelector('button'), publishing.has(current.id));
    setMessage('tiktok-draft-reason', reason);
    const message = messages.get(current.id);
    setMessage('tiktok-draft-state', message?.text, message?.error);
  }

  function render(state) {
    data = state;
    const { configured, connected, needs_reconnect: needsReconnect, account } = state;
    const badge = document.querySelector('[data-connection="tiktok"]');
    badge.textContent = !configured ? 'Chưa cấu hình' : needsReconnect ? 'Cần kết nối lại' : connected ? 'Đã kết nối' : 'Chưa kết nối';
    badge.classList.toggle('on', connected);
    $('tiktok-verification').hidden = !configured;
    if (!busy) $('tiktok-verified').checked = state.prefix_verified;
    $('tiktok-verified').disabled = busy;
    $('tiktok-connect').hidden = !configured || (connected && state.can_sync && state.can_upload);
    $('tiktok-connect').textContent = account ? 'Kết nối lại TikTok' : 'Kết nối TikTok';
    $('tiktok-details').hidden = false;
    $('tiktok-account').textContent = account?.name ?? '—';
    $('tiktok-time').textContent = state.last_sync_at ? timeLabel(state.last_sync_at) : 'Chưa đồng bộ';
    const counts = [account?.follower_count == null ? '' : `${formatNumber(account.follower_count)} người theo dõi`,
      account?.video_count == null ? '' : `${formatNumber(account.video_count)} video công khai`].filter(Boolean);
    $('tiktok-count-label').hidden = $('tiktok-counts').hidden = !counts.length;
    $('tiktok-counts').textContent = counts.join(' · ');
    $('tiktok-sync').hidden = !state.can_sync;
    setBusy($('tiktok-sync'), busy || state.sync_status === 'running');
    $('tiktok-disconnect').hidden = !account;
    $('tiktok-disconnect').disabled = busy;
    const fallback = state.sync_status === 'running' ? 'Đang đồng bộ…' : state.sync_status === 'ok' ? 'Đã đồng bộ.' :
      state.sync_message ?? (connected && !state.can_sync ? 'Kết nối lại để cấp quyền video.list và đồng bộ số liệu.' : '');
    setMessage('tiktok-state', feedback?.text ?? fallback, feedback?.error ?? state.sync_status === 'error');
    renderMatches();
    renderDraft();
    renderConnection('tiktok', state, busy);
  }

  async function action(endpoint, body, success, refresh = false) {
    busy = true;
    feedback = { text: endpoint === 'sync/tiktok' ? 'Đang đồng bộ…' : 'Đang lưu…' };
    render(data);
    try {
      data = await api(endpoint, 'POST', body);
      feedback = endpoint === 'sync/tiktok' && data.sync_status === 'error'
        ? { text: data.sync_message, error: true } : { text: success };
      if (refresh) await reload();
    } catch (error) {
      feedback = { text: error.message, error: true };
      try { data = (await api('connections')).tiktok; } catch {}
    } finally {
      busy = false;
      render(data);
      if (endpoint === 'sync/tiktok') toast(feedback?.error ? 'Không thể đồng bộ TikTok.' : 'Đã đồng bộ TikTok.');
    }
  }

  $('tiktok-verified').onchange = event => action('connect/tiktok/verify-prefix',
    { verified: event.target.checked }, 'Đã lưu xác nhận tiền tố URL.');
  $('tiktok-sync').onclick = () => action('sync/tiktok', {}, 'Đã đồng bộ.', true);
  $('tiktok-disconnect').onclick = () => action('connect/tiktok/disconnect', {}, 'Đã ngắt kết nối TikTok.');

  form.onsubmit = async event => {
    event.preventDefault();
    if (!current || draftReason() || publishing.has(current.id)) return;
    const video = current;
    const key = `dlv-tiktok-${data.account.id}-${video.id}-${version.value}`;
    const requestId = requests.get(key) ?? crypto.randomUUID();
    requests.set(key, requestId);
    const body = { version: version.value, request_id: requestId };
    publishing.add(video.id);
    messages.set(video.id, { text: 'Đang gửi sang TikTok…' });
    renderDraft();
    try {
      const post = await api(`videos/${video.id}/tiktok/draft`, 'POST', body);
      updatePost(video, post);
      requests.delete(key);
      messages.delete(video.id);
    } catch (error) {
      messages.set(video.id, { text: error.message, error: true });
      try { render((await api('connections')).tiktok); } catch {}
    } finally {
      publishing.delete(video.id);
      renderDraft();
    }
  };

  const selectVersion = preferred => setVersionSelect(version, current, availableVersion(current, preferred));
  return {
    render,
    selectVersion,
    open(video, preferred) {
      current = video;
      selectVersion(preferred);
      renderDraft();
    },
    close() { current = null; },
    renderPosts(video) {
      $('tiktok-drafts').replaceChildren(...video.posts.filter(post => post.platform === 'tiktok' && post.status === 'draft').map(post => {
        const row = document.createElement('form');
        row.className = 'reel-match';
        const title = document.createElement('strong');
        title.textContent = 'Bản nháp TikTok';
        const message = document.createElement('p');
        message.className = 'save-state';
        message.classList.toggle('error', post.processing_status === 'error');
        message.setAttribute('role', 'status');
        message.textContent = draftMessages[post.processing_status] ?? '';
        const input = document.createElement('input');
        input.type = 'url';
        input.className = 'field';
        input.required = true;
        input.setAttribute('aria-label', 'Link bài đã đăng từ nháp TikTok');
        input.placeholder = 'https://www.tiktok.com/@…/video/…';
        const button = document.createElement('button');
        button.className = 'btn';
        button.textContent = 'Lưu link bài đã đăng';
        row.append(title, message, input, button);
        title.insertAdjacentHTML('afterend', versionBadge(post.version));
        row.onsubmit = async event => {
          event.preventDefault();
          setBusy(button, true);
          try {
            updatePost(video, await api(`posts/${post.id}`, 'PATCH', { url: input.value }));
          } catch (error) {
            message.textContent = error.message;
            message.classList.add('error');
          } finally { setBusy(button, false); }
        };
        return row;
      }));
    },
  };
}
