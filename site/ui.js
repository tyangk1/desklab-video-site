const paths = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2"/>',
  chart: '<path d="M3 3v18h18M8 16v-3m5 3V8m5 8V5"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .5l4-4a4 4 0 0 0-5.7-5.7l-2 2m1.7 5.2a4 4 0 0 0-6-.5l-4 4a4 4 0 0 0 5.7 5.7l2-2"/>',
  logout: '<path d="M10 17l5-5-5-5m5 5H3m11-8h6v16h-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  send: '<path d="m22 2-7 20-4-9-9-4zm0 0L11 13"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/>',
  message: '<path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 9 9 0 0 1-3.5-.7L3 21l1.7-5A8.7 8.7 0 0 1 3 11.5 8.8 8.8 0 0 1 12 3a8.8 8.8 0 0 1 9 8.5Z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  download: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  sync: '<path d="M20 7v5h-5M4 17v-5h5m-4-2a7.5 7.5 0 0 1 13-4l2 3M4 15l2 3a7.5 7.5 0 0 0 13-4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v5h5M8 15h8"/>',
  expand: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
};

export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;

export const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export const mediaUrl = file => '/' + file.split('/').map(encodeURIComponent).join('/');
export const platformNames = { tiktok: 'TikTok', facebook: 'Facebook' };
export const versionNames = { silent: 'Không tiếng', sfx: 'Có tiếng nhẹ', voice: 'Lời đọc', unknown: 'Chưa rõ' };
export const noVoice = 'Video này chưa có bản lời đọc.';
export const availableVersion = (video, preferred) => [preferred, 'sfx', 'silent', 'voice'].find(key => video[key]);
export const versionBadge = version => `<span class="pill version-badge">${versionNames[version ?? 'unknown']}</span>`;

export function setVersionSelect(select, video, version) {
  for (const option of select.options) {
    option.disabled = Boolean(option.value) && !video[option.value];
    if (option.value === 'voice') option.title = video.voice ? '' : noVoice;
  }
  select.title = video.voice ? '' : noVoice;
  select.value = version ?? '';
}

export const published = (video, platform) => video.posts.filter(post => post.platform === platform && post.status === 'published');
export const sum = (...values) => values.every(value => value == null) ? null : values.reduce((total, value) => total + (value ?? 0), 0);

const timeZone = 'Asia/Ho_Chi_Minh';
const dayOptions = { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' };
const dateFormat = new Intl.DateTimeFormat('vi-VN', dayOptions);
const clockFormat = new Intl.DateTimeFormat('vi-VN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const vietnamDate = new Intl.DateTimeFormat('sv-SE', { timeZone });
export const vietnamDay = date => vietnamDate.format(date);
export function dateLabel(value) {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split('-').reverse().join('/');
  return dateFormat.format(new Date(value));
}
export const timeLabel = value => value ? `${dateLabel(value)} · ${clockFormat.format(new Date(value))}` : '—';

export function showInputDate(input) {
  let output = input.nextElementSibling;
  if (!output?.matches('.date-value')) {
    output = document.createElement('span');
    output.className = 'date-value note';
    output.id = `date-value-${++dateFieldId}`;
    input.insertAdjacentElement('afterend', output);
    input.setAttribute('aria-describedby', output.id);
    input.addEventListener('input', () => showInputDate(input));
  }
  const [day, time] = input.value.split('T');
  output.textContent = day ? `${dateLabel(day)}${time ? ` · ${time}` : ''}` : 'dd/mm/yyyy';
}
let dateFieldId = 0;

export function setBusy(button, busy) {
  button.disabled = busy;
  button.setAttribute('aria-busy', String(busy));
}

export function badge(name, state = '') {
  const tone = state === 'published' ? ' on' : state ? ' pending' : '';
  const mark = state === 'published' ? 'check' : state ? 'clock' : name === 'TikTok' ? 'send' : 'video';
  return `<span class="pill${tone}">${icon(mark)}${escape(name)}</span>`;
}
