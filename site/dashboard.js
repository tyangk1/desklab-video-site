import { badge, dateLabel, escape, icon, mediaUrl, platformNames, published, sum, timeLabel, vietnamDay } from './ui.js';

const $ = id => document.getElementById(id);
const statuses = {
  published: 'Đã đăng', scheduled: 'Đã hẹn giờ', draft: 'Bản nháp', processing: 'Đang xử lý', error: 'Lỗi xử lý',
};

export function postState(post) {
  return post.processing_status === 'error' && post.status !== 'published' ? 'error' : post.status;
}

export function platformState(video, platform) {
  if (published(video, platform).length) return 'published';
  const posts = video.posts.filter(post => post.platform === platform);
  return posts.find(post => post.processing_status !== 'error')?.status ?? (posts.length ? 'error' : '');
}

export function statusBadge(state) {
  return badge(statuses[state] ?? 'Chưa đăng', state);
}

export function cover(video) {
  return video.cover ? `<img loading="lazy" src="${escape(mediaUrl(video.cover))}" alt="">` : icon('video');
}

function postEvents(videos) {
  return videos.flatMap((video, i) => video.posts.map(post => ({
    i, video, post,
    at: post.status === 'scheduled' ? post.scheduled_at : post.posted_at ?? post.created_at,
  }))).filter(event => event.at);
}

const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at);
const videoLabel = video => `${escape(video.id)}. ${escape(video.title)}`;
const empty = (message, action = '') => `<div class="empty"><p>${message}</p>${action}</div>`;

export function renderQueue(videos) {
  const queue = videos.flatMap((video, i) => {
    const missing = Object.keys(platformNames).filter(platform => ['', 'error'].includes(platformState(video, platform)));
    return missing.length ? [{ video, i, missing }] : [];
  });
  const next = $('open-next');
  next.disabled = !queue.length;
  next.dataset.openVideo = queue[0]?.i ?? '';
  $('next').innerHTML = queue.slice(0, 3).map(({ video, i, missing }) => `
    <article class="queue-row">
      <div class="queue-cover">${cover(video)}</div>
      <div class="queue-body"><strong>${videoLabel(video)}</strong>
        <div class="queue-platforms">${missing.map(platform => badge(platformNames[platform])).join('')}</div>
        <div class="queue-actions">
          ${missing.includes('tiktok') ? `<button class="btn" type="button" data-open-video="${i}" data-action="tiktok">${icon('send')}Gửi nháp TikTok</button>` : ''}
          ${missing.includes('facebook') ? `<button class="btn" type="button" data-open-video="${i}" data-action="facebook">${icon('video')}Đăng Facebook</button>` : ''}
        </div>
      </div>
      <button class="btn open-video" type="button" data-open-video="${i}">Mở${icon('right')}</button>
    </article>`).join('') || empty('Không còn video chờ đăng.');
}

export function renderCalendar(videos) {
  const days = new Map();
  for (const event of postEvents(videos).filter(({ post }) => ['scheduled', 'published', 'draft'].includes(post.status)).sort(byTime)) {
    const day = vietnamDay(new Date(event.at));
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(event);
  }
  $('calendar-results').innerHTML = [...days].map(([day, events]) => `
    <section class="panel calendar-day">
      <h2>${icon('calendar')} <time datetime="${day}">${dateLabel(day)}</time></h2>
      ${events.map(({ i, video, at, post }) => `<button class="calendar-row" type="button" data-open-video="${i}">
        <span class="calendar-time">${timeLabel(at).split(' · ')[1]}</span>
        <strong>${videoLabel(video)}</strong>
        <span>${platformNames[post.platform]}</span>${statusBadge(postState(post))}
      </button>`).join('')}
    </section>`).join('') || `<div class="panel">${empty('Chưa có bài đăng, lịch hẹn hoặc bản nháp.', '<button type="button" class="btn primary" data-next>Bài tiếp theo</button>')}</div>`;
  $('calendar-results').querySelector('[data-next]')?.toggleAttribute('disabled', $('open-next').disabled);
}

export function renderActivity(videos, snapshots) {
  const activity = [
    ...postEvents(videos).filter(event => event.post.status !== 'scheduled' && Date.parse(event.at) <= Date.now()),
    ...snapshots,
  ].sort((a, b) => byTime(b, a)).slice(0, 4);
  $('activity').innerHTML = activity.map(({ i, video, post, at, snapshot }) => `
    <button class="activity-row" type="button" data-open-video="${i}" ${snapshot ? 'data-action="metrics"' : ''}>
      <span class="icon-box">${icon(snapshot ? 'chart' : 'calendar')}</span>
      <span><strong>${videoLabel(video)}</strong><small>${platformNames[post.platform]} · ${snapshot ? 'Ghi nhận số liệu' : statuses[postState(post)]}</small></span>
      <time datetime="${escape(at)}">${timeLabel(at)}</time>
    </button>`).join('') || empty('Bài đăng và lần ghi nhận số liệu sẽ xuất hiện ở đây.');
}

export async function recentSnapshots(videos, api) {
  const posts = postEvents(videos).filter(({ post }) => post.status === 'published');
  const results = await Promise.allSettled(posts.map(async event => {
    const snapshots = await api(`posts/${event.post.id}/stats`);
    return snapshots.slice(0, 4).map(snapshot => ({ ...event, at: snapshot.taken_at, snapshot: true }));
  }));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

export function totals(row) {
  return {
    views: sum(row?.tiktok.views, row?.facebook.views),
    likes: sum(row?.tiktok.likes, row?.facebook.likes),
  };
}
