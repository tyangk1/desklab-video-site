import { HttpError } from './http.mjs';
import { trackingLinks } from './links.mjs';

export const reelFields = 'id,description,permalink_url,created_time,updated_time';
export const metrics = ['fb_reels_total_plays', 'blue_reels_play_count', 'post_impressions_unique',
  'post_video_likes_by_reaction_type', 'post_video_social_actions'];
export const dayMs = 86_400_000;
export const publishLimit = 30;
export const minScheduleMinutes = 10;
export const maxScheduleDays = 29;
export const graphId = value => typeof value === 'string' && /^\d{1,32}$/.test(value);

function facebookUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value, 'https://www.facebook.com');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !/(^|\.)facebook\.com$|^fb\.watch$/i.test(url.hostname)) return null;
    return url;
  } catch { return null; }
}

function postKey(url) {
  if (!url) return null;
  const id = url.searchParams.get('v') || url.pathname.match(/\/(?:reels?|videos)\/(\d+)\/?$/)?.[1];
  if (graphId(id)) return `video:${id}`;
  return `${url.hostname.replace(/^(www|m|web)\./, '')}${url.pathname.replace(/\/$/, '')}${url.searchParams.get('story_fbid') ?? ''}`;
}

export function reelDetails(reel) {
  const value = reel.created_time ?? reel.updated_time;
  const timestamp = /^\d{9,10}$/.test(value ?? '') ? Number(value) * 1000 : Date.parse(value);
  return {
    id: reel.id,
    description: typeof reel.description === 'string' ? reel.description : '',
    url: (reel.permalink_url && facebookUrl(reel.permalink_url)?.href) || `https://www.facebook.com/reel/${reel.id}`,
    posted_at: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
  };
}

export function matchReel(reel, videos) {
  const posts = videos.flatMap(video => video.posts.filter(post => post.platform === 'facebook'));
  const linked = posts.find(post => post.external_id === reel.id);
  if (linked) return { videoId: linked.video_id, post: linked };
  const key = postKey(facebookUrl(reel.url));
  const pasted = posts.find(post => !post.external_id && ((key && postKey(facebookUrl(post.url)) === key) ||
    postKey(facebookUrl(post.url)) === `video:${reel.id}`));
  const urls = (reel.description.match(/https?:\/\/[^\s<>"']+/gi) ?? []).flatMap(value => {
    try { return [new URL(value.replace(/[),.;!?\]]+$/, ''))]; } catch { return []; }
  });
  const contentIds = [...reel.description.matchAll(/\butm_content=fb-([\w-]+)/g)].map(match => match[1]);
  const tracked = videos.find(video => contentIds.includes(video.id)) ?? videos.find(video => {
    const target = new URL(trackingLinks(video).facebook);
    return urls.some(url => url.origin === target.origin && url.pathname.replace(/\/$/, '') === target.pathname);
  });
  if (tracked) {
    const placeholder = tracked.posts.find(post => post.platform === 'facebook' && post.status === 'published' &&
      !post.external_id && !post.url);
    return { videoId: tracked.id, post: pasted?.video_id === tracked.id ? pasted : placeholder };
  }
  return pasted ? { videoId: pasted.video_id, post: pasted } : null;
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function mapInsights(data, takenAt) {
  const raw = {};
  for (const row of data ?? []) {
    if (!metrics.includes(row.name)) continue;
    const value = row.values?.at(-1)?.value;
    if (count(value) != null) raw[row.name] = value;
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const buckets = /^(like|love|wow|haha|sad|angry|care|sorry|anger|thankful|pride|comment|comments|share|shares|post_comments?|post_shares?|total)$/i;
      raw[row.name] = Object.fromEntries(Object.entries(value).filter(([key, number]) => buckets.test(key) && count(number) != null));
    }
  }
  const views = count(raw.fb_reels_total_plays) ?? count(raw.blue_reels_play_count);
  if (views == null) return null;
  const reactions = raw.post_video_likes_by_reaction_type;
  const likes = count(reactions) ?? (reactions ? count(Object.values(reactions).reduce((sum, value) => sum + value, 0)) : null);
  const actions = Object.fromEntries(Object.entries(raw.post_video_social_actions ?? {}).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    taken_at: takenAt, views, likes,
    comments: actions.comment ?? actions.comments ?? actions.post_comment ?? actions.post_comments ?? null,
    shares: actions.share ?? actions.shares ?? actions.post_share ?? actions.post_shares ?? null,
    reach: count(raw.post_impressions_unique), extra_json: JSON.stringify(raw),
  };
}

export function scheduledTime(value, now) {
  const date = typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) ? new Date(`${value}:00+07:00`) : null;
  const local = date && Number.isFinite(+date) ? new Date(+date + 7 * 3_600_000).toISOString().slice(0, 16) : null;
  if (!local || local !== value || +date - now <= minScheduleMinutes * 60_000 || +date - now > maxScheduleDays * dayMs) {
    throw new HttpError(400, 'Chọn giờ Việt Nam sau hơn 10 phút và trong vòng 29 ngày.');
  }
  return date.toISOString();
}
