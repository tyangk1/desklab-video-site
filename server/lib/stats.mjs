import { dayStart, shiftDay, vietnamDay } from './dates.mjs';
import { platforms } from './links.mjs';

const prefixes = ['tt', 'fb'];
export const ranges = ['7', '30', '90', 'all'];

function add(target, key, value) {
  if (value != null) target[key] = (target[key] ?? 0) + value;
}

export function summarize(store, videos, range, now = new Date()) {
  const today = vietnamDay(now);
  const start = range === 'all' ? '' : shiftDay(today, 1 - Number(range));
  const latest = new Map(store.latestStats(start && dayStart(start), range === 'all' ? '\uffff' : dayStart(shiftDay(today, 1)))
    .map(stats => [stats.post_id, stats]));
  const days = new Map(store.visitDays(start, today).map(({ day }) => [day, { tt: 0, fb: 0 }]));
  const contents = new Map();
  const kpis = { tt_views: null, fb_views: null, tt_web: null, fb_web: null, top_video: null };
  for (const { day, utm_content: content, views } of store.visits(start, today)) {
    const prefix = prefixes.find(value => content.startsWith(`${value}-`));
    if (!prefix) continue;
    contents.set(content, (contents.get(content) ?? 0) + views);
    add(days.get(day), prefix, views);
    add(kpis, `${prefix}_web`, views);
  }
  if (days.size) {
    kpis.tt_web ??= 0;
    kpis.fb_web ??= 0;
  }

  let posted = false;
  const rows = videos.map(video => {
    const row = { id: video.id, title: video.title, likes: null, web_rate: null };
    for (const [i, prefix] of prefixes.entries()) {
      const posts = video.posts.filter(post => post.platform === platforms[i] && post.status === 'published');
      posted ||= posts.length > 0;
      row[`${prefix}_date`] = posts[0]?.posted_at?.slice(0, 10) ?? null;
      row[`${prefix}_views`] = row[`${prefix}_likes`] = null;
      row[`${prefix}_web`] = contents.get(`${prefix}-${video.id}`) ?? null;
      for (const post of posts) {
        const stats = latest.get(post.id);
        add(row, `${prefix}_views`, stats?.views);
        add(row, `${prefix}_likes`, stats?.likes);
      }
      add(kpis, `${prefix}_views`, row[`${prefix}_views`]);
      add(row, 'likes', row[`${prefix}_likes`]);
    }
    const views = (row.tt_views ?? 0) + (row.fb_views ?? 0);
    const web = (row.tt_web ?? 0) + (row.fb_web ?? 0);
    if (views && (row.tt_web != null || row.fb_web != null)) row.web_rate = web * 1000 / views;
    if (web > (kpis.top_video?.web ?? 0)) kpis.top_video = { id: row.id, title: row.title, web };
    return row;
  });

  const series = [];
  const first = start || days.keys().next().value;
  if (first) {
    for (let day = first; day <= today; day = shiftDay(day, 1)) {
      series.push({ day, tt: days.get(day)?.tt ?? null, fb: days.get(day)?.fb ?? null });
    }
  }
  return { posted, kpis, rows, series };
}
