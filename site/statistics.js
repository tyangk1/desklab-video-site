import { dateLabel, sum, versionNames } from './ui.js';

const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
export const formatNumber = value => value == null ? '—' : number.format(value);

function renderChart(chart, series, kpis, web) {
  const label = web ? 'Lượt vào web' : 'Lượt xem';
  if (!series.some(day => day.tt != null || day.fb != null)) {
    chart.innerHTML = `<p class="note">Chưa có dữ liệu ${label.toLowerCase()}.</p>`;
    return;
  }
  const left = 54, right = 336, top = 12, bottom = 126;
  const peak = series.reduce((max, { tt, fb }) => Math.max(max, tt ?? 0, fb ?? 0), 0);
  const step = Math.max(1, Math.ceil(peak / 4));
  const x = i => series.length === 1 ? (left + right) / 2 : left + i * (right - left) / (series.length - 1);
  const y = value => bottom - (value / (4 * step)) * (bottom - top);
  const xTicks = [...new Set([0, Math.floor((series.length - 1) / 2), series.length - 1])];
  const { tt, fb } = series.at(-1);
  const summary = `${label} từ ${dateLabel(series[0].day)} đến ${dateLabel(series.at(-1).day)}. TikTok ${formatNumber(web ? kpis.tt_web : tt)}, Facebook ${formatNumber(web ? kpis.fb_web : fb)}.`;
  const lines = ['tt', 'fb'].map(key => {
    let path = '';
    const dots = [];
    series.forEach((day, i) => {
      if (day[key] == null) return;
      const isolated = series[i - 1]?.[key] == null;
      const px = x(i).toFixed(2), py = y(day[key]).toFixed(2);
      path += `${isolated ? 'M' : 'L'}${px},${py}`;
      if (isolated && series[i + 1]?.[key] == null) dots.push(`<circle cx="${px}" cy="${py}" r="2.5"/>`);
    });
    return `<g class="chart-${key}"><path d="${path}"/>${dots.join('')}</g>`;
  }).join('');

  chart.innerHTML = `<svg class="web-chart" viewBox="0 0 358 166" role="img" aria-label="${summary}">
    ${Array.from({ length: 5 }, (_, i) => `<line x1="${left}" x2="${right}" y1="${y(i * step)}" y2="${y(i * step)}"/>
      <text x="${left - 5}" y="${y(i * step) + 3}" text-anchor="end">${formatNumber(i * step)}</text>`).join('')}
    ${lines}
    ${xTicks.map(i => `<text x="${Math.max(60, Math.min(x(i), 323))}" y="141" text-anchor="middle">${dateLabel(series[i].day)}</text>`).join('')}
    <text transform="translate(11 69) rotate(-90)" text-anchor="middle">${label}</text>
    <text x="${(left + right) / 2}" y="160" text-anchor="middle">Ngày (giờ Việt Nam)</text>
  </svg>
  <div class="row chart-legend"><span class="chart-tt">TikTok</span><span class="chart-fb">Facebook</span></div>
  <table class="sr-only"><caption>${label} theo ngày</caption>
    <thead><tr><th scope="col">Ngày</th><th scope="col">TikTok</th><th scope="col">Facebook</th></tr></thead>
    <tbody>${series.map(({ day, tt, fb }) => `<tr><th scope="row">${dateLabel(day)}</th><td>${formatNumber(tt)}</td><td>${formatNumber(fb)}</td></tr>`).join('')}</tbody>
  </table>`;
}

export function setupStatistics(api) {
  const sorts = [...document.querySelectorAll('[data-sort]')];
  const state = $('stats-state');
  const empty = $('stats-empty');
  const results = $('stats-results');
  const versionFilter = $('stats-version');
  let range = '30';
  let request = 0;
  let rows = [];
  let key = 'id';
  let direction = 1;

  function renderRows() {
    for (const button of sorts) {
      const th = button.closest('th');
      if (button.dataset.sort === key) th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
      button.querySelector('span').textContent = button.dataset.sort !== key ? '' : direction === 1 ? ' ↑' : ' ↓';
    }
    const sorted = [...rows].sort((a, b) => {
      const first = a[key], second = b[key];
      if (first == null || second == null) return Number(first == null) - Number(second == null);
      return direction * (typeof first === 'number' ? first - second : first.localeCompare(second, 'vi', { numeric: true }));
    });
    $('stats-rows').replaceChildren(...sorted.map(row => {
      const tr = document.createElement('tr');
      for (const button of sorts.filter(button => !button.closest('th').hidden)) {
        const value = row[button.dataset.sort];
        tr.insertCell().textContent = button.dataset.sort.endsWith('_date') ? dateLabel(value)
          : typeof value === 'number' ? formatNumber(value) : value ?? '—';
      }
      return tr;
    }));
  }

  async function load(keepVisible = false) {
    const id = ++request;
    const version = versionFilter.value;
    state.textContent = 'Đang tải số liệu…';
    state.setAttribute('aria-busy', 'true');
    empty.hidden = true;
    if (!keepVisible) results.hidden = true;
    try {
      const data = await api(`stats/summary?range=${range}${version ? `&version=${version}` : ''}`);
      if (id !== request) return;
      state.textContent = '';
      empty.hidden = data.posted;
      if (!data.posted) {
        results.hidden = true;
        return;
      }
      const { kpis, series, web } = data;
      document.querySelectorAll('[data-umami]').forEach(element => {
        element.hidden = !web || (Boolean(version) && !element.classList.contains('chart-panel'));
      });
      $('stats-chart-title').textContent = web ? 'Lượt vào web theo ngày' : 'Lượt xem theo ngày';
      const top = kpis.top_video;
      $('stats-kpis').replaceChildren(...[
        ['Lượt xem TikTok', formatNumber(kpis.tt_views)], ['Lượt xem Facebook', formatNumber(kpis.fb_views)],
        ['Lượt thích', formatNumber(sum(...data.rows.map(row => row.likes)))],
        ['Bình luận + chia sẻ', formatNumber(sum(...data.rows.flatMap(row => [row.comments, row.shares])))],
        ...(web ? [['Lượt vào web từ TikTok', formatNumber(kpis.tt_web)], ['Lượt vào web từ Facebook', formatNumber(kpis.fb_web)],
          ['Video dẫn nhiều lượt vào web nhất', top ? `${top.id}. ${top.title}` : '—', top && `${formatNumber(top.web)} lượt`]] : []),
      ].map(([label, value, detail]) => {
        const card = document.createElement('div');
        card.className = detail ? 'stat top-video' : 'stat';
        const name = document.createElement('small');
        name.textContent = label;
        const amount = document.createElement('b');
        amount.textContent = value;
        card.append(name, amount);
        if (detail) card.append(detail);
        return card;
      }));
      $('version-kpis').replaceChildren(...Object.entries(data.by_version).map(([key, group]) => {
        const card = document.createElement('div');
        card.className = 'stat';
        card.dataset.version = key;
        const label = document.createElement('small');
        label.textContent = versionNames[key];
        const average = document.createElement('b');
        average.textContent = formatNumber(group.average_views);
        card.append(label, average, `${formatNumber(group.posts)} bài có số liệu`);
        return card;
      }));
      rows = (data.filtered_rows ?? data.rows).map(row => ({
        ...row, versions: row.versions.map(key => versionNames[key]).join(' · ') || null,
      }));
      $('stats-version-empty').hidden = Boolean(rows.length);
      renderRows();
      renderChart($('stats-chart'), series, kpis, web);
      if (web) renderChart($('stats-views-chart'), data.view_series, kpis, false);
      results.hidden = false;
    } catch (error) {
      if (id === request) state.textContent = `Không thể tải số liệu. ${error.message}`;
    } finally {
      if (id === request) state.setAttribute('aria-busy', 'false');
    }
  }

  for (const button of sorts) button.onclick = () => {
    direction = key === button.dataset.sort ? -direction : 1;
    key = button.dataset.sort;
    renderRows();
  };
  versionFilter.onchange = () => { void load(true); };
  const chips = [...$('stats-ranges').querySelectorAll('button')];
  for (const chip of chips) chip.onclick = () => {
    range = chip.dataset.range;
    for (const button of chips) button.setAttribute('aria-pressed', String(button === chip));
    void load();
  };
  return load;
}
