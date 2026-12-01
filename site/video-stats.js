import { formatNumber } from './statistics.js';
import { icon, sum } from './ui.js';

const compactNumber = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
const signed = value => `${value >= 0 ? '+' : '−'}${formatNumber(Math.abs(value))}`;

export function compact(value) {
  if (value == null || value < 1000) return formatNumber(value);
  if (value >= 1e9) return `${compactNumber.format(value / 1e9)} Tỷ`;
  if (value >= 999950) return `${compactNumber.format(value / 1e6)} Tr`;
  return `${compactNumber.format(value / 1e3)} N`;
}

export function videoKpis({ kpis, week }, total) {
  const engagement = ['comments', 'shares'];
  const hasEngagementBaseline = engagement.every(key => kpis[key] == null || week[key] != null);
  return [
    ['Lượt xem TikTok', formatNumber(kpis.tt_views), week.tt_views, 'send'],
    ['Lượt xem Facebook', formatNumber(kpis.fb_views), week.fb_views, 'video'],
    ['Lượt thích', formatNumber(kpis.likes), week.likes, 'heart'],
    ['Bình luận + chia sẻ', formatNumber(sum(kpis.comments, kpis.shares)), hasEngagementBaseline ? sum(week.comments, week.shares) : null, 'message'],
    ['Đã đăng', `${kpis.posted}/${total}`, week.posted, 'check'],
  ].map(([label, value, change, symbol]) => `<div class="stat">
    <span class="icon-box">${icon(symbol)}</span><div class="stat-main"><small>${label}</small><b>${value}</b></div>
    ${symbol === 'check' && total ? `<progress value="${kpis.posted}" max="${total}" aria-label="Tiến độ đăng"></progress>` : ''}
    ${change == null ? '' : `<small class="stat-delta">${signed(change)} so với 7 ngày trước</small>`}
  </div>`).join('');
}

export function sparkline(snapshots) {
  if (!snapshots.length) return '';
  const history = [...snapshots].reverse();
  const first = Date.parse(history[0].taken_at);
  const span = Date.parse(history.at(-1).taken_at) - first;
  const max = Math.max(...history.map(point => point.views), 1);
  const points = history.map((point, i) => {
    const ratio = span ? (Date.parse(point.taken_at) - first) / span : (i + 1) / (history.length + 1);
    return `${2 + 116 * ratio},${28 - 26 * point.views / max}`;
  });
  const [x, y] = points[0].split(',');
  return `<svg class="sparkline" viewBox="0 0 120 30" role="img" aria-label="Lượt xem theo thời gian">
    ${points.length === 1 ? `<circle cx="${x}" cy="${y}" r="2"/>` : `<polyline points="${points.join(' ')}"/>`}
  </svg>`;
}
