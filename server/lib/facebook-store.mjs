export const facebookMigration = `CREATE TABLE tokens (
  provider TEXT PRIMARY KEY, account_id TEXT NOT NULL, account_name TEXT NOT NULL, token_enc TEXT NOT NULL,
  expires_at TEXT, scopes TEXT NOT NULL, updated_at TEXT NOT NULL, needs_reconnect INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE posts ADD COLUMN scheduled_at TEXT;
ALTER TABLE posts ADD COLUMN processing_status TEXT;
CREATE TABLE facebook_publishes (
  account_id TEXT NOT NULL, request_id TEXT NOT NULL, video_id TEXT NOT NULL REFERENCES videos(id),
  started_at TEXT NOT NULL, publish_at TEXT NOT NULL, status TEXT NOT NULL,
  external_id TEXT, post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  PRIMARY KEY (account_id, request_id)
);
CREATE INDEX facebook_publish_times ON facebook_publishes(account_id, started_at, publish_at);`;

export function facebookStore(db, transaction) {
  const token = db.prepare("SELECT * FROM tokens WHERE provider = 'facebook'");
  const setToken = db.prepare(`INSERT INTO tokens (provider, account_id, account_name, token_enc, expires_at, scopes, updated_at)
    VALUES ('facebook', ?, ?, ?, ?, ?, ?) ON CONFLICT(provider) DO UPDATE SET account_id = excluded.account_id,
    account_name = excluded.account_name, token_enc = excluded.token_enc, expires_at = excluded.expires_at,
    scopes = excluded.scopes, updated_at = excluded.updated_at, needs_reconnect = 0`);
  const deleteToken = db.prepare("DELETE FROM tokens WHERE provider = 'facebook'");
  const invalidate = db.prepare("UPDATE tokens SET needs_reconnect = 1 WHERE provider = 'facebook' AND token_enc = ?");
  const setting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const saveSetting = db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const add = db.prepare(`INSERT INTO posts
    (video_id, platform, url, external_id, posted_at, status, source, created_at, updated_at, scheduled_at, processing_status, version)
    VALUES (?, 'facebook', ?, ?, ?, ?, 'api', ?, ?, ?, ?, ?) RETURNING *`);
  const link = db.prepare(`UPDATE posts SET url = COALESCE(?, url), external_id = ?,
    posted_at = COALESCE(posted_at, ?, scheduled_at), status = 'published', updated_at = ?
    WHERE id = ? AND platform = 'facebook' AND (external_id IS NULL OR external_id = '') RETURNING *`);
  const updateLinked = db.prepare(`UPDATE posts SET url = COALESCE(?, url),
    posted_at = COALESCE(posted_at, ?, scheduled_at), status = 'published', updated_at = ?,
    processing_status = CASE WHEN processing_status IS NOT NULL THEN 'published' END
    WHERE id = ? AND platform = 'facebook' AND external_id = ? RETURNING *`);
  const processing = db.prepare('UPDATE posts SET processing_status = ? WHERE id = ? RETURNING *');
  const request = db.prepare('SELECT * FROM facebook_publishes WHERE account_id = ? AND request_id = ?');
  const active = db.prepare(`SELECT 1 FROM facebook_publishes
    WHERE account_id = ? AND video_id = ? AND status IN ('uploading', 'finishing') LIMIT 1`);
  const count = db.prepare(`SELECT COUNT(*) AS count FROM facebook_publishes
    WHERE account_id = ? AND started_at > ? AND status <> 'failed'`);
  const times = db.prepare(`SELECT publish_at FROM facebook_publishes
    WHERE account_id = ? AND publish_at > ? AND publish_at < ? AND status <> 'failed' ORDER BY publish_at`);
  const reserve = db.prepare(`INSERT INTO facebook_publishes
    (account_id, request_id, video_id, started_at, publish_at, version, status) VALUES (?, ?, ?, ?, ?, ?, 'uploading')
    ON CONFLICT(account_id, request_id) DO UPDATE SET started_at = excluded.started_at,
    publish_at = excluded.publish_at, version = excluded.version, status = 'uploading', external_id = NULL, post_id = NULL`);
  const update = db.prepare(`UPDATE facebook_publishes SET status = ?, external_id = ?, post_id = ?
    WHERE account_id = ? AND request_id = ?`);
  const finishing = db.prepare("SELECT * FROM facebook_publishes WHERE account_id = ? AND status = 'finishing' AND external_id = ?");

  return {
    token: () => token.get(), setToken: (...values) => setToken.run(...values),
    deleteToken: () => deleteToken.run(), invalidate: encrypted => invalidate.run(encrypted),
    read: key => JSON.parse(setting.get(key)?.value ?? 'null'),
    write: (key, value) => saveSetting.run(key, JSON.stringify(value)),
    addPost(id, reel, status = 'published', scheduledAt = null, processingStatus = null, version = null) {
      const now = new Date().toISOString();
      return add.get(id, reel.url, reel.id, reel.posted_at, status, now, now, scheduledAt, processingStatus, version);
    },
    linkPost(post, reel) {
      const now = new Date().toISOString();
      if (post.external_id === reel.id) return updateLinked.get(reel.url, reel.posted_at, now, post.id, reel.id);
      return link.get(reel.url, reel.id, reel.posted_at, now, post.id);
    },
    processing: (...args) => processing.get(...args),
    transaction, request: (...args) => request.get(...args), active: (...args) => active.get(...args),
    count: (...args) => count.get(...args).count, times: (...args) => times.all(...args),
    reserve: (...args) => reserve.run(...args), update: (...args) => update.run(...args),
    finishing: (...args) => finishing.get(...args),
    recover() {
      db.exec("UPDATE facebook_publishes SET status = 'failed' WHERE status = 'uploading'");
      db.exec("UPDATE sync_log SET status = 'interrupted', finished_at = started_at WHERE provider = 'facebook' AND status = 'running'");
    },
  };
}
