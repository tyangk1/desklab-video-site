export const isVideoId = value => typeof value === 'string' && /^\d{1,32}$/.test(value);
export const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function tiktokUrl(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
        /(^|\.)tiktok\.com$/i.test(url.hostname)) return url;
  } catch {}
  return null;
}

export function tiktokVideoId(value) {
  const id = tiktokUrl(value)?.pathname.match(/^\/(?:@[^/]+\/)?video\/(\d+)\/?$/)?.[1];
  return isVideoId(id) ? id : null;
}

export function videoDetails(item) {
  const raw = {
    id: item.id, share_url: tiktokUrl(item.share_url)?.href ?? null, create_time: count(item.create_time),
    title: typeof item.title === 'string' ? item.title : '',
    video_description: typeof item.video_description === 'string' ? item.video_description : '',
    view_count: count(item.view_count), like_count: count(item.like_count),
    comment_count: count(item.comment_count), share_count: count(item.share_count),
  };
  const time = raw.create_time == null ? null : new Date(raw.create_time * 1000);
  return {
    id: raw.id, url: raw.share_url, description: raw.video_description || raw.title,
    posted_at: time && Number.isFinite(+time) ? time.toISOString() : null, raw,
  };
}

export function matchedPost(id, posts) {
  const tiktok = posts.filter(post => post.platform === 'tiktok');
  return tiktok.find(post => post.external_id === id) ??
    tiktok.find(post => !post.external_id && tiktokVideoId(post.url) === id);
}

function normalize(text = '') {
  return text.toLowerCase().replace(/https?:\/\/\S+|#[\p{L}\p{N}_]+/gu, ' ')
    .normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function similarity(first, second) {
  if (Math.min(first.length, second.length) < 12) return 0;
  if (first === second) return 1;
  if ((first.startsWith(second) || second.startsWith(first)) && Math.min(first.length, second.length) >= 35) return 0.95;
  const a = new Set(first.split(' '));
  const b = new Set(second.split(' '));
  const overlap = [...a].filter(word => b.has(word)).length;
  return overlap / (a.size + b.size - overlap);
}

export function suggestVideo(description, videos) {
  const caption = normalize(description);
  const ranked = videos.map(video => ({
    id: video.id,
    score: Math.max(similarity(caption, normalize(video.caption ?? '')),
      similarity(caption, normalize(video.caption_override ?? ''))),
  })).sort((a, b) => b.score - a.score);
  const [first, second] = ranked;
  return first?.score >= 0.65 && first.score - (second?.score ?? 0) >= 0.08 ? first.id : null;
}

export function saveMatch(store, targetId, post, video, takenAt) {
  const saved = store.tiktok.matchPost(targetId, post, video, takenAt);
  const { view_count, like_count, comment_count, share_count } = video.raw;
  if (view_count != null) store.addStats(saved.id, {
    taken_at: takenAt, views: view_count, likes: like_count, comments: comment_count,
    shares: share_count, extra_json: JSON.stringify(video.raw),
  }, 'api');
}
