import { dayStart, shiftDay, vietnamDay } from './dates.mjs';
import { platforms } from './links.mjs';

const prefixes = ['tt', 'fb'];
export const ranges = ['7', '30', '90', 'all'];

function add(target, key, value) {
  if (value != null) target[key] = (target[key] ?? 0) + value;
}

const fields = ['views', 'likes', 'comments', 'shares'];
const postedTime = post => post.posted_at ?? post.created_at;

export function dashboard(store, videos, now = Date.now()) {
  const cutoff = new Date(now - 7 * 86_400_000).toISOString();
  const snapshots = new Map();
  for (const row of store.snapshots()) {
    const entry = snapshots.get(row.post_id) ?? {};
    if (row.taken_at <= cutoff) entry.week = row;
    entry.previous = entry.latest;
    entry.latest = row;
    snapshots.set(row.post_id, entry);
  }
  const kpis = { tt_views: null, fb_views: null, likes: null, comments: null, shares: null, posted: 0 };
  const week = { tt_views: null, fb_views: null, likes: null, comments: null, shares: null, posted: 0 };
  const newPosts = {};
  let hasOlderPosts = false;
  const performance = {};
  for (const video of videos) {
    const row = { posted_at: null };
    performance[video.id] = row;
    for (const [i, platform] of platforms.entries()) {
      const posts = video.posts.filter(post => post.platform === platform && post.status === 'published');
      row[platform] = { posted: Boolean(posts.length), views: null, likes: null, delta: null };
      for (const post of posts) {
        const date = postedTime(post);
        if (date && (!row.posted_at || date > row.posted_at)) row.posted_at = date;
        const { latest, previous, week: baseline } = snapshots.get(post.id) ?? {};
        add(row[platform], 'views', latest?.views);
        add(row[platform], 'likes', latest?.likes);
        if (previous) add(row[platform], 'delta', latest.views - previous.views);
        for (const field of fields) {
          const key = field === 'views' ? `${prefixes[i]}_views` : field;
          add(kpis, key, latest?.[field]);
          if (latest?.[field] != null && baseline?.[field] != null) add(week, key, latest[field] - baseline[field]);
          else if (date > cutoff) add(newPosts, key, latest?.[field]);
        }
      }
    }
    const posts = video.posts.filter(post => post.status === 'published');
    if (posts.length) kpis.posted++;
    if (posts.some(post => postedTime(post) <= cutoff)) {
      week.posted++;
      hasOlderPosts = true;
    }
  }
  week.posted = hasOlderPosts || [...snapshots.values()].some(entry => entry.week) ? kpis.posted - week.posted : null;
  for (const [key, value] of Object.entries(newPosts)) if (week[key] != null) add(week, key, value);
  return { performance, dashboard: { kpis, week } };
}

function viewSeries(store, videos, start, today) {
  const posts = new Map(videos.flatMap(video => video.posts.filter(post => post.status === 'published')
    .map(post => [post.id, prefixes[platforms.indexOf(post.platform)]])));
  const updates = store.snapshots().filter(row => posts.has(row.post_id))
    .map(row => ({ ...row, day: vietnamDay(new Date(row.taken_at)) }));
  if (!updates.length || updates[0].day > today) return [];
  const first = start || updates[0].day;
  const totals = { tt: null, fb: null };
  const previous = new Map();
  const series = [];
  let index = 0;
  for (let day = first; day <= today; day = shiftDay(day, 1)) {
    while (index < updates.length && updates[index].day <= day) {
      const { post_id: id, views } = updates[index++];
      add(totals, posts.get(id), views - (previous.get(id) ?? 0));
      previous.set(id, views);
    }
    series.push({ day, ...totals });
  }
  return series;
}

export function summarize(store, videos, range, now = new Date(), web = true, version = null) {
  const today = vietnamDay(now);
  const start = range === 'all' ? '' : shiftDay(today, 1 - Number(range));
  const latest = new Map(store.latestStats(start && dayStart(start), range === 'all' ? '\uffff' : dayStart(shiftDay(today, 1)))
    .map(stats => [stats.post_id, stats]));
  const days = new Map((web ? store.visitDays(start, today) : []).map(({ day }) => [day, { tt: 0, fb: 0 }]));
  const contents = new Map();
  const kpis = { tt_views: null, fb_views: null, tt_web: null, fb_web: null, top_video: null };
  for (const { day, utm_content: content, views } of web ? store.visits(start, today) : []) {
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

  const byVersion = Object.fromEntries(['silent', 'sfx', 'voice', 'unknown'].map(key => [key, { posts: 0, views: 0 }]));
  let posted = false;
  const filtered = [];
  function videoRow(video, posts, includeWeb) {
    const row = { id: video.id, title: video.title, versions: [...new Set(posts.map(post => post.version ?? 'unknown'))].sort(),
      likes: null, comments: null, shares: null };
    if (includeWeb) row.web_rate = null;
    for (const [i, prefix] of prefixes.entries()) {
      const platformPosts = posts.filter(post => post.platform === platforms[i]);
      row[`${prefix}_date`] = platformPosts[0]?.posted_at?.slice(0, 10) ?? null;
      row[`${prefix}_views`] = row[`${prefix}_likes`] = null;
      if (includeWeb) row[`${prefix}_web`] = contents.get(`${prefix}-${video.id}`) ?? null;
      for (const post of platformPosts) {
        const stats = latest.get(post.id);
        add(row, `${prefix}_views`, stats?.views);
        add(row, `${prefix}_likes`, stats?.likes);
        add(row, 'comments', stats?.comments);
        add(row, 'shares', stats?.shares);
      }
      add(row, 'likes', row[`${prefix}_likes`]);
    }
    const views = (row.tt_views ?? 0) + (row.fb_views ?? 0);
    const web = (row.tt_web ?? 0) + (row.fb_web ?? 0);
    if (views && (row.tt_web != null || row.fb_web != null)) row.web_rate = web * 1000 / views;
    return row;
  }
  const rows = videos.map(video => {
    const posts = video.posts.filter(post => post.status === 'published');
    posted ||= posts.length > 0;
    for (const post of posts) {
      const stats = latest.get(post.id);
      if (!stats) continue;
      const group = byVersion[post.version ?? 'unknown'];
      group.posts++;
      group.views += stats.views;
    }
    if (version !== null) {
      const matching = posts.filter(post => (post.version ?? 'unknown') === version);
      if (matching.length) filtered.push(videoRow(video, matching, false));
    }
    const row = videoRow(video, posts, web);
    for (const prefix of prefixes) add(kpis, `${prefix}_views`, row[`${prefix}_views`]);
    const visits = (row.tt_web ?? 0) + (row.fb_web ?? 0);
    if (visits > (kpis.top_video?.web ?? 0)) kpis.top_video = { id: row.id, title: row.title, web: visits };
    return row;
  });
  const by_version = Object.fromEntries(Object.entries(byVersion).map(([key, { posts, views }]) =>
    [key, { posts, average_views: posts ? views / posts : null }]));

  const series = [];
  const first = web && (start || days.keys().next().value);
  if (first) {
    for (let day = first; day <= today; day = shiftDay(day, 1)) {
      series.push({ day, tt: days.get(day)?.tt ?? null, fb: days.get(day)?.fb ?? null });
    }
  }
  const views = viewSeries(store, videos, start, today);
  const report = { posted, web, rows, by_version, ...(version === null ? {} : { filtered_rows: filtered }) };
  if (web) return { ...report, kpis, series, view_series: views };
  const { tt_web, fb_web, top_video, ...viewKpis } = kpis;
  return { ...report, kpis: viewKpis, series: views };
}
