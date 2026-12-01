import { formatNumber } from './statistics.js';

const compactNumber = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
const signed = value => `${value >= 0 ? '+' : '−'}${formatNumber(Math.abs(value))}`;
const platforms = { tiktok: 'TikTok', facebook: 'Facebook' };

export function compact(value) {
  if (value == null || value < 1000) return formatNumber(value);
  if (value >= 1e9) return `${compactNumber.format(value / 1e9)} Tỷ`;
  if (value >= 999950) return `${compactNumber.format(value / 1e6)} Tr`;
  return `${compactNumber.format(value / 1e3)} N`;
}

export function videoKpis({ kpis, week }, total) {
  const labels = { tt_views: 'Tổng view TikTok', fb_views: 'Tổng view Facebook', likes: 'Lượt thích',
    comments: 'Bình luận', shares: 'Chia sẻ', posted: 'Video đã đăng / tổng' };
  return Object.entries(labels).map(([key, label]) => {
    const value = key === 'posted' ? `${kpis.posted}/${total}` : formatNumber(kpis[key]);
    const change = week[key];
    return `<div class="stat"><small>${label}</small><b>${value}</b>${change == null ? '' :
      `<small class="stat-delta">${signed(change)} so với 7 ngày trước</small>`}</div>`;
  }).join('');
}

export function platformChips(row) {
  return Object.entries(platforms).filter(([key]) => row?.[key].posted).map(([key, platform]) => {
    const { views, likes, delta } = row[key];
    const change = delta ? `<span class="stat-delta" title="So với lần ghi nhận trước">${delta > 0 ? '↑' : '↓'} ${compact(Math.abs(delta))}</span>` : '';
    const numbers = views == null ? 'Chưa có số liệu' : `${compact(views)} view · ${compact(likes)} thích ${change}`;
    return `<span class="pill card-stat">${platform} · ${numbers}</span>`;
  }).join('');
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
