export const tiktokMigration = `
ALTER TABLE tokens ADD COLUMN refresh_token_enc TEXT;
ALTER TABLE tokens ADD COLUMN refresh_expires_at TEXT;
CREATE TABLE tiktok_uploads (
  account_id TEXT NOT NULL, request_id TEXT NOT NULL, video_id TEXT NOT NULL REFERENCES videos(id),
  version TEXT NOT NULL, post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  publish_id TEXT, PRIMARY KEY(account_id, request_id)
);`;

export function tiktokStore(db, transaction) {
  const token = db.prepare("SELECT * FROM tokens WHERE provider = 'tiktok'");
  const saveToken = db.prepare(`INSERT INTO tokens (provider, account_id, account_name, token_enc, expires_at,
    scopes, updated_at, refresh_token_enc, refresh_expires_at)
    VALUES ('tiktok', ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(provider) DO UPDATE SET
    account_id = excluded.account_id, account_name = excluded.account_name, token_enc = excluded.token_enc,
    expires_at = excluded.expires_at, scopes = excluded.scopes, updated_at = excluded.updated_at,
    refresh_token_enc = excluded.refresh_token_enc, refresh_expires_at = excluded.refresh_expires_at, needs_reconnect = 0`);
  const removeToken = db.prepare("DELETE FROM tokens WHERE provider = 'tiktok'");
  const invalidate = db.prepare("UPDATE tokens SET needs_reconnect = 1 WHERE provider = 'tiktok' AND token_enc = ?");
  const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const saveSetting = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const removeSetting = db.prepare('DELETE FROM settings WHERE key = ?');
  const add = db.prepare(`INSERT INTO posts (video_id, platform, url, external_id, posted_at, status,
    source, note, created_at, updated_at, processing_status, version)
    VALUES (?, 'tiktok', ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?) RETURNING *`);
  const link = db.prepare(`UPDATE posts SET url = COALESCE(url, ?), external_id = ?,
    posted_at = COALESCE(?, posted_at), status = 'published', updated_at = ?
    WHERE id = ? RETURNING *`);
  const setProcessing = db.prepare("UPDATE posts SET processing_status = ? WHERE id = ? AND status = 'draft' RETURNING *");
  const upload = db.prepare('SELECT * FROM tiktok_uploads WHERE account_id = ? AND request_id = ?');
  const reserve = db.prepare('INSERT INTO tiktok_uploads (account_id, request_id, video_id, version) VALUES (?, ?, ?, ?)');
  const release = db.prepare('DELETE FROM tiktok_uploads WHERE account_id = ? AND request_id = ?');
  const finish = db.prepare('UPDATE tiktok_uploads SET post_id = ?, publish_id = ? WHERE account_id = ? AND request_id = ?');
  return {
    transaction,
    token: () => token.get(), saveToken: (...args) => saveToken.run(...args), removeToken: () => removeToken.run(),
    invalidate: encrypted => invalidate.run(encrypted),
    read: key => JSON.parse(setting.get(key)?.value ?? 'null'),
    write: (key, value) => saveSetting.run(key, JSON.stringify(value)),
    remove: key => removeSetting.run(key),
    recover: () => db.exec("UPDATE sync_log SET status = 'interrupted', finished_at = started_at WHERE provider = 'tiktok' AND status = 'running'"),
    matchPost(videoId, post, video, at) {
      return post ? link.get(video.url, video.id, video.posted_at, at, post.id) :
        add.get(videoId, video.url, video.id, video.posted_at, 'published', null, at, at, null, null);
    },
    upload: (...args) => upload.get(...args),
    reserve: (...args) => reserve.run(...args),
    release: (...args) => release.run(...args),
    saveDraft(accountId, requestId, videoId, publishId, at, version) {
      return transaction(() => {
        const post = add.get(videoId, null, null, null, 'draft', `TikTok publish_id: ${publishId}`, at, at, 'processing', version);
        finish.run(post.id, publishId, accountId, requestId);
        return post;
      });
    },
    setProcessing: (...args) => setProcessing.get(...args),
  };
}
