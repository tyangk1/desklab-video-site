# DeskLab Video V4

Use the desktop overview mockup for the sidebar, KPI cards, toolbar and video rows. Use the drawer mockup for the right-side detail view and the mobile mockup for the compact list, quick actions and bottom navigation. UI labels use Vietnamese. Covers come from the catalog, and platforms use text and generic line icons.

- The dashboard uses a 14px system font, 13px metadata and tabular numerals. The palette is background `#F6F8F7`, white surfaces, ink `#10201B`, muted `#5B6B65`, borders `#DDE5E1`, jade `#0C7D62`, mint `#E6F3EE`, marker `#FFF1A8` and danger `#B3261E`. Use darker jade on mint for text contrast.
- At 1024px the shell has a 232px sidebar. Tablets use an expandable icon rail. Below 640px the header and five-item bottom bar use safe-area spacing. The mobile video library always uses the list.
- Tổng quan shows five KPIs, up to three videos still missing a publication, platform connections and recent post and snapshot activity. Seven-day changes use the dashboard API’s available comparisons. Lịch đăng groups scheduled Facebook Reels and published posts or TikTok drafts chronologically in Vietnam time.
- Video keeps status filters, sorting, audio selection and CSV export. The list uses sticky column labels, top-aligned 48×85 covers and keyboard navigation. The grid preference is stored locally.
- The 600px drawer keeps the list visible behind it. The mobile sheet fills the viewport and shows publishing shortcuts. The player starts paused. Đăng bài includes the existing publishing and scheduling actions, post records, caption and tracking links. Số liệu holds the latest metrics, history and manual snapshots. Ghi chú holds the memo. Escape closes and restores focus.
- Thống kê keeps range controls, charts, sortable data and conditional Umami reports. Kết nối holds account details, sync and account actions, matching and collapsed setup instructions.
- Dates use dd/mm/yyyy and Vietnam time for timestamps. Native date controls show a formatted companion value. Loading skeletons, busy states, inline errors and status toasts provide feedback. Icons use a 1.75 stroke. Transitions use 150–220ms ease-out and honor reduced motion.

Run `node tests/e2e.mjs --screenshots` to regenerate the eight captures under `docs/mockups/after/`. The browser uses local fake platform accounts, seeded API records and read-only copies of catalog covers.
