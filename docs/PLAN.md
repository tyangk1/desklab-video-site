# DeskLab video manager — plan (2026-12-01)

Goal: one private page where the owner sees every DeskLab short video, what is posted where, how each post performs on TikTok / Facebook, and how many visitors each post sends to desklab.yan.io.vn. Later: publish/schedule from the page.

Roles: Codex writes code and runs all tests. Claude plans, advises and does the final gate (diff review, browser check, deploy). Owner creates platform apps and sets secrets.

## Architecture (fixed)

- One Node 22 app, **zero runtime dependencies**: `node:http`, `node:sqlite` (DatabaseSync), `node:crypto`, global `fetch`. Tests with `node:test`; browser e2e with the Playwright already installed at `../excel-lab/node_modules/playwright`.
- Docker `node:22-alpine`, non-root, port **3000**, `HEALTHCHECK /healthz`.
- Mounts on the VPS (Coolify directory mounts):
  - `/data/desklab-video` → `/app/media` (videos + covers, public at `/media/*`, unchanged layout `cases/`, `cases-sfx/`, `flagship/`).
  - `/data/desklab-video-db` → `/app/data` (SQLite `manager.db`, `secret.key`, daily JSON backups).
- Catalog: `site/manager-data.js` stays the source of truth for the video list (built by `motion-guide/build-manager.mjs` + `export-site.mjs`); the server upserts it into SQLite on boot.
- Auth: single owner password from env `MANAGER_PASSWORD` (set by the owner in Coolify, never by Claude/Codex). Signed HttpOnly session cookie. Everything except `/healthz`, `/login`, `/media/*` needs a session. `/media/*` stays public because Facebook (`file_url`) and TikTok (`PULL_FROM_URL`) must fetch the files.
- Secrets at rest (platform tokens) encrypted with AES-256-GCM using `data/secret.key` (generated on first boot, 0600).
- Everything noindex.

## Phases

### P1 — shared tracking + web clicks (no platform API) — Codex run V1
1. Server, auth, SQLite schema (videos, posts, stats_snapshots, web_visits, settings, tokens, sync_log), catalog upsert, JSON API, daily backup, Dockerfile.
2. Posted status on the server (both devices see the same), one-time import of the old localStorage status.
3. Per post: platform, link, posted date, manual stats entry (views, likes, comments, shares) as dated snapshots.
4. Umami sync — OPTIONAL, hidden unless configured (owner 2026-12-01: personal tool, no Umami) (env `UMAMI_URL`, `UMAMI_USERNAME`, `UMAMI_PASSWORD`, `UMAMI_WEBSITE_ID`): visitors/visits per `utm_content` × `utm_source`, hourly + "Cập nhật" button.
5. UI tabs: **Video** (current grid + dialog with "Bài đã đăng"), **Thống kê** (KPI cards, sortable per-video table, date range, simple SVG trend), **Kết nối** (status of Umami/Facebook/TikTok with setup steps). CSV export.

### P2 — Facebook Page (Graph API) — Codex run V2, after the owner creates the Meta app
- Connect: Facebook Login → long-lived Page token (stored encrypted).
- Stats: list Page reels, match to videos (stored id, link, or `utm_content` in the description), pull Reels insights every 6 h into snapshots.
- Publish: Reels upload with `file_url` = our `/media/...` URL, description = caption + UTM link, publish now or schedule. Limit 30 API posts / 24 h.

### P3 — TikTok (Display API + Content Posting API) — Codex run V3, after the owner registers the TikTok app
- Connect: Login Kit OAuth v2 (access 24 h, refresh token), scopes `user.info.basic`, `video.list`, `video.upload`.
- Stats: `/v2/video/list/` with view/like/comment/share counts every 6 h; match by share URL or caption.
- "Gửi vào nháp TikTok": inbox upload (`PULL_FROM_URL`, needs the `desklab-video.yan.io.vn` URL prefix verified in the TikTok portal). The owner finishes in the app (music). Direct public posting only after TikTok's audit.

### P4 — reports
- Weekly summary (best video, views → web visits rate, posting-time heatmap), "đăng tiếp theo" suggestion using results, content calendar.

## Owner steps (not automatable)
- P1: `MANAGER_PASSWORD` in Coolify (owner allowed Claude to generate and set it). No Umami.
- P2: Meta for Developers account, app (Business type), add the DeskLab Page, set `META_APP_ID` / `META_APP_SECRET` env, add redirect URL `https://desklab-video.yan.io.vn/api/connect/facebook/callback`.
- P3: TikTok for Developers app, Login Kit + Content Posting API products, redirect URL `https://desklab-video.yan.io.vn/api/connect/tiktok/callback`, verify the URL prefix, `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` env, submit for review.

## Rules
- No scraping of TikTok/Facebook pages; official APIs only.
- RAM budget on the VPS: app ≤ 120 MB RSS.
- Never log tokens, passwords or cookies.
