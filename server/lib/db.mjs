import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { facebookMigration, facebookStore } from './facebook-store.mjs';
import { tiktokMigration, tiktokStore } from './tiktok-store.mjs';

const migrations = [
  `CREATE TABLE videos (
    id TEXT PRIMARY KEY, position INTEGER, slug TEXT NOT NULL, title TEXT NOT NULL,
    caption TEXT, hashtags TEXT, seconds REAL, mb REAL, silent TEXT, sfx TEXT, cover TEXT
  );
  CREATE TABLE posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id TEXT NOT NULL REFERENCES videos(id),
    platform TEXT NOT NULL CHECK (platform IN ('tiktok', 'facebook')),
    url TEXT, external_id TEXT, posted_at TEXT,
    status TEXT NOT NULL DEFAULT 'published', source TEXT NOT NULL DEFAULT 'manual', note TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX posts_video_platform ON posts(video_id, platform);
  CREATE TABLE video_notes (video_id TEXT PRIMARY KEY REFERENCES videos(id), memo TEXT, caption_override TEXT);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE sync_log (
    id INTEGER PRIMARY KEY, provider TEXT NOT NULL, started_at TEXT NOT NULL,
    finished_at TEXT, status TEXT NOT NULL, message TEXT
  );`,
  `CREATE TABLE stats_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    taken_at TEXT NOT NULL,
    views INTEGER NOT NULL CHECK (views >= 0),
    likes INTEGER CHECK (likes >= 0), comments INTEGER CHECK (comments >= 0),
    shares INTEGER CHECK (shares >= 0), reach INTEGER CHECK (reach >= 0), extra_json TEXT,
    source TEXT NOT NULL CHECK (source IN ('manual', 'api'))
  );
  CREATE INDEX stats_post_date ON stats_snapshots(post_id, taken_at DESC, id DESC);
  CREATE TABLE web_visits (
    day TEXT NOT NULL, utm_content TEXT NOT NULL, views INTEGER NOT NULL CHECK (views >= 0),
    updated_at TEXT NOT NULL, PRIMARY KEY(day, utm_content)
  );
  CREATE TABLE umami_days (day TEXT PRIMARY KEY);`,
  facebookMigration,
  tiktokMigration,
  `ALTER TABLE videos ADD COLUMN voice TEXT;
  ALTER TABLE posts ADD COLUMN version TEXT CHECK (version IN ('silent', 'sfx', 'voice'));
  ALTER TABLE facebook_publishes ADD COLUMN version TEXT CHECK (version IN ('silent', 'sfx', 'voice'));
  UPDATE posts SET version = (
    SELECT version FROM tiktok_uploads WHERE post_id = posts.id AND version IN ('silent', 'sfx')
  ) WHERE platform = 'tiktok';`,
];

function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openStore(directory, catalog) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'manager.db'));
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  transaction(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(db.prepare('SELECT version FROM migrations').all().map(row => row.version));
    const record = db.prepare('INSERT INTO migrations VALUES (?, ?)');
    migrations.forEach((sql, index) => {
      const version = index + 1;
      if (applied.has(version)) return;
      db.exec(sql);
      record.run(version, new Date().toISOString());
    });
  });

  const upsert = db.prepare(`INSERT INTO videos (id, position, slug, title, caption, hashtags, seconds, mb, silent, sfx, voice, cover)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET position=excluded.position, slug=excluded.slug, title=excluded.title,
    caption=excluded.caption, hashtags=excluded.hashtags, seconds=excluded.seconds, mb=excluded.mb,
    silent=excluded.silent, sfx=excluded.sfx, voice=excluded.voice, cover=excluded.cover`);
  transaction(db, () => {
    db.exec('UPDATE videos SET position = NULL');
    catalog.videos.forEach((v, position) => upsert.run(v.id, position, v.slug, v.title, v.caption ?? null,
      v.hashtags ?? null, v.seconds ?? null, v.mb ?? null, v.silent ?? null, v.sfx ?? null, v.voice ?? null, v.cover ?? null));
  });

  const selectVideos = db.prepare(`SELECT v.id, v.slug, v.title, v.caption, v.hashtags, v.seconds, v.mb, v.silent, v.sfx, v.voice, v.cover,
    n.memo, n.caption_override FROM videos v LEFT JOIN video_notes n ON n.video_id = v.id
    WHERE v.position IS NOT NULL ORDER BY v.position`);
  const selectPosts = db.prepare("SELECT * FROM posts ORDER BY posted_at DESC, id DESC");
  const videoExists = db.prepare('SELECT 1 FROM videos WHERE id = ? AND position IS NOT NULL');
  const selectNote = db.prepare('SELECT * FROM video_notes WHERE video_id = ?');
  const upsertNote = db.prepare(`INSERT INTO video_notes (video_id, memo, caption_override) VALUES (?, ?, ?)
    ON CONFLICT(video_id) DO UPDATE SET memo = excluded.memo, caption_override = excluded.caption_override`);
  const selectPost = db.prepare('SELECT * FROM posts WHERE id = ?');
  const insertPost = db.prepare(`INSERT INTO posts (video_id, platform, url, posted_at, note, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`);
  const updatePost = db.prepare(`UPDATE posts SET platform = ?, url = ?, external_id = ?, posted_at = ?, status = ?,
    note = ?, version = ?, updated_at = ? WHERE id = ? RETURNING *`);
  const deletePost = db.prepare('DELETE FROM posts WHERE id = ?');
  const hasPost = db.prepare('SELECT 1 FROM posts WHERE video_id = ? AND platform = ? LIMIT 1');
  const allNotes = db.prepare('SELECT * FROM video_notes ORDER BY video_id');
  const selectStats = db.prepare('SELECT * FROM stats_snapshots WHERE post_id = ? ORDER BY taken_at DESC, id DESC');
  const insertStats = db.prepare(`INSERT INTO stats_snapshots (post_id, taken_at, views, likes, comments, shares, reach, extra_json, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`);
  const deleteStats = db.prepare('DELETE FROM stats_snapshots WHERE id = ?');
  const allStats = db.prepare('SELECT * FROM stats_snapshots ORDER BY id');
  const snapshotSeries = db.prepare('SELECT post_id, taken_at, views, likes, comments, shares FROM stats_snapshots ORDER BY taken_at, id');
  const latestStats = db.prepare(`SELECT post_id, views, likes, comments, shares FROM (
    SELECT post_id, views, likes, comments, shares, ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY taken_at DESC, id DESC) AS rank
    FROM stats_snapshots WHERE taken_at >= ? AND taken_at < ?
  ) WHERE rank = 1`);
  const selectVisits = db.prepare('SELECT day, utm_content, views FROM web_visits WHERE day BETWEEN ? AND ? ORDER BY day');
  const upsertVisit = db.prepare(`INSERT INTO web_visits (day, utm_content, views, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(day, utm_content) DO UPDATE SET views = excluded.views, updated_at = excluded.updated_at`);
  const pruneVisits = db.prepare('DELETE FROM web_visits WHERE day = ? AND utm_content NOT IN (SELECT value FROM json_each(?))');
  const countVisits = db.prepare('SELECT COUNT(*) AS rows FROM web_visits');
  const recordDay = db.prepare('INSERT OR IGNORE INTO umami_days (day) VALUES (?)');
  const selectDays = db.prepare('SELECT day FROM umami_days WHERE day BETWEEN ? AND ? ORDER BY day');
  const startSync = db.prepare("INSERT INTO sync_log (provider, started_at, status) VALUES (?, ?, 'running')");
  const finishSync = db.prepare('UPDATE sync_log SET finished_at = ?, status = ?, message = ? WHERE id = ?');
  const lastSync = db.prepare(`SELECT status, message, (
    SELECT finished_at FROM sync_log WHERE provider = ? AND finished_at IS NOT NULL ORDER BY id DESC LIMIT 1
  ) AS last_sync_at FROM sync_log WHERE provider = ? ORDER BY id DESC LIMIT 1`);
  const successfulSync = db.prepare("SELECT 1 FROM sync_log WHERE provider = 'umami' AND status = 'ok' LIMIT 1");

  function videos() {
    const rows = selectVideos.all().map(row => ({ ...row, posts: [] }));
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const post of selectPosts.all()) byId.get(post.video_id)?.posts.push(post);
    return rows;
  }

  function saveNote(id, changes) {
    return transaction(db, () => {
      const previous = selectNote.get(id);
      return storeNote(id, { memo: previous?.memo ?? null, caption_override: previous?.caption_override ?? null, ...changes });
    });
  }

  function storeNote(id, { memo, caption_override }) {
    upsertNote.run(id, memo, caption_override);
    return { memo, caption_override };
  }

  function addPost(id, input) {
    const now = new Date().toISOString();
    return insertPost.get(id, input.platform, input.url ?? null, input.posted_at ?? now, input.note ?? null, input.version ?? null, now, now);
  }

  function changePost(id, changes) {
    return transaction(db, () => {
      const previous = selectPost.get(id);
      if (!previous) return null;
      const { platform, url, external_id, posted_at, status, note, version } = { ...previous, ...changes };
      return updatePost.get(platform, url, external_id, posted_at, status, note, version, new Date().toISOString(), id);
    });
  }

  function importStatus(entries) {
    return transaction(db, () => {
      const counts = { posts: 0, notes: 0 };
      for (const [id, { posts, note }] of entries) {
        for (const post of posts) {
          if (hasPost.get(id, post.platform)) continue;
          addPost(id, post);
          counts.posts += 1;
        }
        const previous = selectNote.get(id);
        const missing = Object.entries(note).filter(([key, value]) => previous?.[key] == null && value != null);
        if (missing.length) {
          storeNote(id, { memo: previous?.memo ?? null, caption_override: previous?.caption_override ?? null, ...Object.fromEntries(missing) });
          counts.notes += 1;
        }
      }
      return counts;
    });
  }

  function saveVisits(day, visits, updatedAt) {
    transaction(db, () => {
      for (const [content, views] of visits) upsertVisit.run(day, content, views, updatedAt);
      pruneVisits.run(day, JSON.stringify([...visits.keys()]));
      recordDay.run(day);
    });
  }

  function backup(day = new Date().toISOString().slice(0, 10)) {
    const folder = join(directory, 'backups');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const snapshot = transaction(db, () => ({ posts: selectPosts.all(), notes: allNotes.all(), stats_snapshots: allStats.all() }));
    const temporary = join(folder, `.backup-${randomBytes(12).toString('hex')}`);
    try {
      writeFileSync(temporary, JSON.stringify(snapshot, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      renameSync(temporary, join(folder, `${day}.json`));
    } finally {
      rmSync(temporary, { force: true });
    }
    const backups = readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().reverse();
    for (const name of backups.slice(14)) rmSync(join(folder, name), { force: true });
  }

  return {
    videos, hasVideo: id => Boolean(videoExists.get(id)), saveNote, addPost, changePost,
    removePost: id => Boolean(deletePost.run(id).changes), importStatus, backup, close: () => db.close(),
    hasPost: id => Boolean(selectPost.get(id)), post: id => selectPost.get(id), stats: id => selectStats.all(id),
    addStats: (id, stats, source = 'manual') => insertStats.get(id, stats.taken_at, stats.views, stats.likes, stats.comments, stats.shares,
      stats.reach ?? null, stats.extra_json ?? null, source),
    snapshots: () => snapshotSeries.all(),
    removeStats: id => Boolean(deleteStats.run(id).changes), latestStats: (start, end) => latestStats.all(start, end),
    saveVisits, visits: (start, end) => selectVisits.all(start, end), visitCount: () => countVisits.get().rows,
    visitDays: (start, end) => selectDays.all(start, end),
    startSync: (start, provider = 'umami') => startSync.run(provider, start).lastInsertRowid,
    finishSync: (id, end, status, message) => finishSync.run(end, status, message, id),
    lastSync: (provider = 'umami') => lastSync.get(provider, provider) ?? null,
    hasSuccessfulSync: () => Boolean(successfulSync.get()),
    facebook: facebookStore(db, run => transaction(db, run)),
    tiktok: tiktokStore(db, run => transaction(db, run)),
  };
}
