export const platforms = ['tiktok', 'facebook'];

export function trackingLinks(video) {
  return Object.fromEntries(platforms.map(platform => {
    const prefix = platform === 'tiktok' ? 'tt' : 'fb';
    const url = new URL(video ? `/tinh-huong/${encodeURIComponent(video.slug)}` : '/', 'https://desklab.yan.io.vn');
    url.search = new URLSearchParams({
      utm_source: platform,
      utm_medium: 'social',
      utm_campaign: video?.id === '00' ? 'launch' : 'cases',
      utm_content: `${prefix}-${video?.id ?? 'bio'}`,
    });
    return [platform, url.href];
  }));
}
