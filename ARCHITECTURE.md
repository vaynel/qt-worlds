# QT 월드: architecture

A Korean devotional ("QT", 큐티) multiplayer world in the browser. People walk a low-poly 3D village,
read today's word (오늘의 말씀), meditate (묵상), share meditations as lanterns (등불), chat at the
campfire, pray in voice rooms, write and read testimonies and diaries in the library (이야기 도서관),
and exchange letters (✉️ 답장 편지). The outdoor 찬양 상영터 beside the campfire plays a shared song with distance-based
volume. Members can request songs and guests can listen.

- **Client:** `client/`. A single page built with Vite, TypeScript and three.js. There is no framework;
  the DOM is built with `el()`/`button()`.
- **Server:** `server/`. Node with `http`, `ws` and `better-sqlite3`. One process serves `/api` (HTTP JSON),
  `/ws` (the realtime world), the built client and Web Push.
- **Contract:** `shared/protocol.ts`. Wire messages, validation and shared constants, imported by both sides.
- **Live:** https://qt.log2u.me. The Docker container `qt-worlds` (port 5181 inside, `127.0.0.1:5190` on the host)
  runs behind a Cloudflare tunnel (`qt-tunnel`). See `deploy/README.md`.

The measured performance baselines are in `docs/perf/2026-11-13-optimization-audit.md`. Product plans are in
`PLAN.md` and `docs/plans/`, and known issues are in `docs/BACKLOG.md`.

---

## 1. Code map

Line counts are approximate, as of 2026-11-13.

### Client (`client/src`)

| Path | Lines | Purpose |
|---|---|---|
| `main.ts` | 190 | Boot: entry screen → connect → `new Game`. Creates the `AudioEngine`, and sets the `tablet`/`phone-land`/`land-typing` body classes. |
| `game/Game.ts` | 1,520 | **Hub.** Renderer and loop (`tick`), the outdoor world and the library and their transitions, HUD prompts, wiring of every view, test hooks (`installTestHooks`) and `publishDebug`. |
| `game/Social.ts` | 400 | Multiplayer glue: `NetClient` ↔ remote avatars, seats, campfire chat, voice. |
| `game/Devotion.ts` | 210 | Today's word, the daily letter, meditation flow, 말씀 책. |
| `game/Shop.ts`, `game/looks.ts`, `game/Photo.ts` | 260 / 90 / 100 | 나눔 소품 가게 client state; appearance helpers; 📸 photos from the WebGL canvas. |
| `net/NetClient.ts` | 520 | The WebSocket client: hello/welcome, reconnects, message dispatch. |
| `net/RemotePlayers.ts` | 360 | Interpolated remote avatars from snapshots. |
| `net/api.ts` | 60 | `api<T>(method, path, body)`: a fetch wrapper (cookies, JSON, errors). |
| `world/*` | ~3,800 | Terrain chunks (`ChunkManager`, `Heightfield`), `DayNight`, `Landmarks`, `Library` interior, `LanternField`, `ShopStall`, `NameTag`, `config.ts` (world layout). 서울 날씨: `Weather` (looks per kind, sky/light blend into `DayNight`, clouds, lightning, snow cover), `Particles` (GPU particle systems, one draw each), `Seasons` (KST season, blossom trees), `advent.ts` + `Christmas` (대림절 → 주현절 by KST date: the plaza tree, the Advent wreath, path string lights, the Star of Bethlehem), `Nativity` + `nativityStory.ts` + `nativityLayout.ts` (성탄 이야기 in biblical order, same window: Nazareth, Elizabeth's house, Bethlehem with the inn and the stable, the shepherds' field and the roads between them, built on entry and disposed after; the figures' places are a pure function of the KST time; tap/E opens `ui/NativityCard`; the sites are flattened and kept clear of trees all year in `Heightfield`/`ChunkManager`), `surface.ts` (shared shader uniforms: snow, wet, sway, foliage tints; interior window panes). |
| `entities/*` | ~1,300 | `Avatar` (meshes and outfit textures), `PlayerController`, `Props`. |
| `systems/*` | ~370 | `Input` (keyboard, touch joystick), `CameraRig`. |
| `ui/LibraryView.ts` | 1,490 | Library sheets: bookcases, reader, writer, diary/photos, letters, 받은 편지 inbox, reports. 나의 서재 → 한 주 돌아보기 uses `ui/WeeklyMemoView.ts` and the member-only `GET /api/library/weekly-memo` to read the owner’s records by KST week. |
| `ui/PhotoViewer.ts` | 170 | Full-screen photo viewer (오늘 앨범, diary picker 🔍, reader polaroids): swipe / ← →, counter, double-tap zoom, 📥 저장 for own photos; Android back closes it (history entry + `popstate`). |
| `ui/*View.ts`, `ui/*.ts` | ~5,000 | One file per sheet or widget: `WordBookView`, `MeditationView`, `SettingsView`, `NotifySettings`, `GroupsView`, `ShopView`, `CustomizeView`, `OutfitPainter`, `AdminView`, `ReportView`, `Guide`, `Legal`, `Hud`, `ChatPanel`, `VoicePanel`, `EntryScreen` … |
| `ui/dom.ts` | 100 | `el()`, `button()` and **`Modal`** (every sheet: one open at a time, Esc, focus return, `worlds-modal` event). |
| `voice/VoiceClient.ts` | 600 | WebRTC voice rooms (signalling over `/ws`): group prayer rooms, and the 🔥 campfire's public room (room 0, relay-only ICE). |
| `ui/Guide.ts`, `ui/CoachTips.ts` | 250 / 220 | **Onboarding, picture-first.** `Guide`: 5 swipeable picture cards (real screenshots from `client/public/guide/*.webp`, one short line each, 시작하기 on every card, an animated joystick/WASD hint on card 1); once per account (`/api/me/onboarded`) or once per device for guests (`worlds.guide.seen`); ⚙ → ❓ 사용 안내 reopens it with 도움말 다시 보기. `CoachTips`: one-time coach marks in the world (letter, 말씀, seat/door, campfire chat, 😊, lantern hill, library, after the first meditation), asked for in `Game.updateTips`; once per device (`worlds.tips.seen`), one at a time (queue), never under a sheet or over the HUD, gone on tap, on doing the thing or after 8 s. |
| `ui/EmotePicker.ts`, `ui/CampfireVoice.ts` | 100 / 160 | 😊 표현 button and grid (keys 1–8); the campfire voice join button, room-switch prompt and 🚩 음성 신고 sheet. |
| `audio/AudioEngine.ts` | 400 | Ambience and settings (전체 / 환경음 / 효과음 / 음성 volumes, mute); ducks the ambience in voice rooms. |
| `pwa/pwa.ts`, `client/sw/` | 210 | Service worker registration and update toast; `vite.config.ts` generates `dist/sw.js` with the precache list (including the guide pictures under `/guide/`). |
| `legal/pages.ts`, `config/legal.ts` | 540 | `/privacy` and `/terms` (rendered at build time). |
| `admin/*` (+ `client/admin/index.html`, `vite.admin.config.ts`) | 1,700 | 📊 운영 통계 dashboard (`/admin`): a separate Vite build into `dist/admin/` (not in the game bundle or the SW precache), hand-rolled SVG charts (`charts.ts`), own CSS (`admin.css`). |
| `styles.css` | 5,220 | **All CSS in one file**, appended per milestone (see conventions). |
| `vite-env.d.ts` | 35 | `WorldsDebug` (the `__WORLDS_DEBUG__` shape). |

### Server (`server/src`)

| Path | Lines | Purpose |
|---|---|---|
| `index.ts` | 225 | Wiring: env, DB, services, `Api`, `Room`, static client, the `/health`, `/api`, `/ws` routing, timers (shop 1 s, push 1 min, sweep 1 h). |
| `api.ts` | 960 | **Every HTTP route** (about 90) in one class, with rate limiters, calling services and then `room.*Changed()` fan-out. |
| `Room.ts` | 840 | The realtime world: sockets, join, 12 Hz snapshots, seats (logs, benches, desks), campfire chat, voice signalling, footprint sampling, day change. |
| `http.ts` | 470 | `sendJson`/`readJson`, `HttpError`, `RateLimiter`, request info (trusted proxies), `StaticClient` (gzip and brotli, cache headers), `securityHeaders` (CSP). |
| `db.ts` | 450 | `openDb` (pragmas) and the **append-only `MIGRATIONS` array** (`PRAGMA user_version`). |
| `auth.ts`, `account.ts` | 440 / 350 | Sessions, Google OIDC (plus the mock provider), nicknames, consent; export and 회원 탈퇴. |
| `services.ts` | 630 | WordBook, Group, Lantern and GroupChat services. |
| `weather.ts` | 230 | 서울 날씨 from MET Norway Locationforecast 2.0 (https, `api.met.no` allow-list, identifying User-Agent, If-Modified-Since, next fetch at max(15 min, Expires) + jitter, timeout, 512 KB cap), symbol_code → kind, last-good/stale fallback, change-only `room.weatherChanged()`. Off in test mode (`/api/test/weather` override). |
| `stats.ts` | 480 | 📊 운영 통계: `active_days` (KST dates per account, 13 months), `daily_counts` (aggregate counters incl. guest sessions and device class), `concurrency` (5-minute samples), first-time milestones on `users`; the cached (60 s) admin overview with retention/cohort/funnel maths. Aggregates only. |
| `campfireVoice.ts` | 190 | 🔥 campfire voice reports and automatic mutes (3 reporters / 10 min → 24 h, repeat → 7 days), admin list, export, sweep. |
| `library.ts`, `letters.ts`, `diary.ts`, `shots.ts`, `footprints.ts` | 590 / 540 / 160 / 250 / 150 | 이야기 도서관: books, letters, diary drafts, screenshots, 발자취. |
| `shop.ts`, `looks.ts` | 455 / 330 | 나눔 소품 가게 (windows, stock, idempotent rentals); 꾸미기 (appearance, drawn outfits, reports). |
| `push.ts` | 560 | Web Push: subscriptions, preferences, daily/🏮 lantern reactions (prayer/amen/record, merged)/prop/story/letter/reply/diary kinds, and 🌟 성탄 이야기 (one notice per new nativity scene, 08:00 KST / the birth 19:00 Dec 24, claimed per account in `nativity_push`; one in-app `nativity` toast to everyone online per scene, claimed in `nativity_notices`). |
| `dailyWord.ts` | 400 | 오늘의 말씀 from the baked Bible text (`data/bible-krv.json`, `data/curated-verses.json`); from the 1st Sunday of Advent to Jan 6 the 성탄 이야기 reading plan (`data/nativity-plan.json`, validated at startup) and the scripture cards for `GET /api/nativity/scene`. |
| `rateLimit.ts` | 20 | `TokenBucket` for WebSocket messages. |
| `scripts/backup.mjs` | 170 | Online SQLite backup plus the photo mirror and `--restore-photos`. |
| `test/*.test.mjs` | 250 | `node --test` unit tests against `dist/` (curated verses, the nativity schedule/plan/notices, lantern pushes, trusted proxies, KST day change, static encodings). |

### Shared (`shared/protocol.ts`, 1,030 lines)

Wire types (`ClientMessage`, `ServerMessage`), `parseClientMessage` (server-side validation), world coordinates and
seats (`CAMPFIRE`, `LOG_SEATS`, `BENCH_SEATS`, `DESK_SEATS`, `LIBRARY_DOOR`, `seatSpot`), KST helpers (`kstDateOf`,
`kstTimeOf`, `kstDayNumber`, `seoulDate`), the shop catalogue and windows, library and letter types, `TERMS_VERSION`,
and the PII detector. `shared/nativity.ts`: the 성탄 이야기 schedule by KST instant (scenes, notice windows, scripture
cards, the daily-word plan slots), used by the client, the server and the tests. The server compiles both into `server/dist/shared/`.

### Other

- `client/scripts/`: browser end-to-end suites (`*-test.mjs`), the smoke test and `lib/harness.mjs`.
- `client/scripts/make-guide-shots.mjs`: regenerates the picture guide's images (`client/public/guide/*.webp`). It runs a
  production-like server on 5196 (mock login, test mode, throwaway DB) with a fixed time of day, clear weather, a fixed
  season date, posed raw-protocol bots and the HUD hidden, captures 960×720 and writes 640×480 WebP (quality stepped
  down to ≤ 40 KB each; the set stays ≤ 200 KB). No frame shows emoji, because headless Chromium has no emoji font.
  `ONLY=letter,meditation,lanterns,campfire,library` redoes some of the images, and `KEEP_PNG=1` keeps the source PNGs in
  `docs/screenshots/`. The test hook `ownTag(false)` hides your own name tag for these frames.
- `data/`: Bible text and curated verses, baked into the image.
- `deploy/`: the deploy README, the nginx config and **example** env files only.
- `docs/`: audits (`perf/`), plans, QA notes and screenshots written by the tests.

---

## 2. Layers and data flow

```
client/src  ──HTTP /api (JSON, cookie session)──▶  server/src/api.ts ─▶ services (*.ts) ─▶ db.ts (SQLite)
     │                                                    │
     │                                                    └─ room.*Changed() ─┐
     └──WebSocket /ws (shared/protocol.ts messages)──▶  Room.ts ◀─────────────┘
                                                          │
                     12 Hz snapshot (one JSON frame per space, shared by all) ─▶ every client
push.ts (minute tick) ─▶ Web Push service ─▶ service worker (client/sw/sw.js) ─▶ notification ─▶ ?book=… deep link
```

- **Boot:** `main.ts` → `EntryScreen` (guest nickname, or Google sign-in → nickname + consent) → `NetClient.connect()`
  → `welcome` (id, seed, today's word, seats, shop state …) → `new Game(...)` → `game.start()`.
- **HTTP write:** route in `api.ts` (rate limit, `signedIn`) → service method (validation, SQL) → `d.room.<thing>Changed()`
  pushes the change over `/ws` to the people concerned (for example `lanternAdded`, `libraryChanged`, `letters(userId, unread)`).
- **Realtime:** clients send `state` at most 12 Hz, only when something changed. `Room` validates the message
  (`parseClientMessage`, `TokenBucket`) and broadcasts snapshots at `SNAPSHOT_HZ = 12`. Seats, chat and voice
  signalling are separate messages.
- **Spaces:** the outdoor world and the shared library interior. Players in another space are sent
  as hidden.
- **Timers (server):** weather ≥ 15 min (MET Norway, outbound HTTPS to `api.met.no` only), shop clock 1 s, push scheduler 1 min, sweep 1 h (sessions, old chat, photos, stats older than 13 months), footprint
  sample 20 s, online-player sample 5 min (`WORLDS_STATS_SAMPLE_MS`), day change checked every tick (cheap arithmetic; it sends the new 오늘의 말씀 at 00:00 KST).
- **Push:** `push.ts` decides due notifications (daily word time, 🏮 lantern reactions, prop expiry, 공감 batches, letters,
  replies, the diary reminder) per user preferences. `WORLDS_PUSH_MOCK=1` records them instead (tests).
- **🏮 내 등불 반응:** 🤲 기도하기 / 🙏 아멘 / 📌 기록하기 on someone's lantern → `push.lanternReacted` (never self; per-kind
  opt-out `push_prefs.prayer/amen/record`; same person + lantern + kind counted once per 6 h in `lantern_push_seen`).
  One notice per owner per 15 min across kinds (`lantern_push` holds the pending counts and `last_sent_at`, so a
  restart sends nothing extra); several kinds merge into one ("🤲 기도 2 · 🙏 아멘 3 · 📌 기록 1"). Delivery: a
  `lanternNotice` toast on the owner's open connections, plus Web Push **unless** one of them last reported
  `{ t: 'visible', visible: true }` (pages send it on welcome and on `visibilitychange`). Fixed text only.
- **Badges:** the 📬 unread-letters count comes from `GET /api/library/letters/unread` on sign-in (one SQL COUNT),
  then live via the `letters` WS message. The full inbox (`/api/library/letters/inbox`) is fetched only when
  받은 편지 opens.

---

## 3. Conventions

- **DOM:** build with `el(tag, class, text)` and `button(label, class, onClick)`. Never use `innerHTML` with data.
- **Sheets:** every overlay is a `Modal` (`ui/dom.ts`). Only one is open at a time; game input pauses while it's
  open. A full-screen layer above a sheet (the photo viewer) sets `Modal.layerOpen` so it owns Esc.
- **KST time:** Korea is a fixed +9 h (no daylight saving). Use `kstDateOf(ms)`, `kstTimeOf(ms)`, `kstDayNumber(ms)`
  and `seoulDate()` from `shared/protocol.ts`. Don't add a new `+ 9 * 3600_000` copy, and don't use `Intl` in hot
  paths (it cost 77 µs per call).
- **Idempotent writes:** retryable writes carry a client `requestId` (letters: `/^[A-Za-z0-9_-]{8,64}$/` with
  `UNIQUE(user_id, request_id)`; shop rentals: UUID with `rental_requests`). A replay returns the first result and
  never counts against rate limits.
- **Anonymous masking:** anonymous lanterns, books (글쓴이) and letters (익명의 성도) show `ANONYMOUS_NAME`/`BOOK_AUTHOR_NAME`
  to everyone except the author (and admins). **No account id ever leaves the server**; the la/lb/m51 suites
  deep-scan responses for leaks.
- **Reports and auto-hide:** looks, books and letters each have a report table. `*_HIDE_REPORTS` distinct reporters
  hide the item until an admin reviews it (`review = 'kept' | 'restored'`).
- **Consent gating:** signed-in users must agree to the current `TERMS_VERSION` (이용약관, 개인정보처리방침,
  만 14세 이상) before anything is written. `/api/me` reports `needsConsent`.
- **Today's chalkboard:** `?at=chalkboard` starts at the plaza slate. The 3D texture always shows the full
  512×384 canvas. On the sheet, tap a spot to magnify it 3× or tap 칠판 전체 to choose another spot.
  Guests can zoom in to read. Members with current consent can use fine chalk or erase anyone’s marks
  in the enlarged view. Pointer positions map back to pixels on the full board.
  GET and POST `/api/chalkboard` share a daily bitmap. Each accepted brush path updates only the affected pixels
  in a SQLite transaction. Duplicate requests use a receipt. The server starts a fresh board at midnight KST.
- **Campfire worship screening (owner decision, 2026-12-03):** The outdoor screen has a shared playback clock
  and song requests. `?at=worship` starts a visitor at the screen. Guests can enable YouTube locally.
  `WORSHIP_SITE` defines the listening range. The player uses the camera and screen mesh transforms to follow
  all four corners of the cloth. Turning away pauses the video, and leaving the area releases the player.
  `/api/worship` returns the current track, its start time and the waiting list. Consenting members can submit
  a video of up to 15 minutes, with one waiting request per account. `server/src/worship.ts` advances the
  SQLite-backed queue. The three default songs play in order on a shared clock. Requests start when
  the current default song ends, and the next default starts when the queue empties. Consenting members can
  skip a default song or their own playing request for everyone. Admins with consent can also skip another
  member's request. Playback on the local device can be turned off independently. The HUD remains **말씀 · 모임 · ⚙**.
  Legal pages and the admin dashboard use the same-origin script policy.
- **Winter slope:** `?at=slope` opens at the head of the southeast snow run. The station offers a sled, skis
  and a snowboard. A second visitor can take the back of a waiting sled. `Room` processes boarding and steering,
  and publishes the shared ride state. A marked footpath climbs the west shoulder from the plaza.
  The station's 180 m forest S-run drops 30 m between paired flags. The lift also serves Bethlehem's
  broad 216 m lantern-lined sweep (26 m drop) and the library's 240 m three-corner ridge (46 m drop).
  Open-book arches mark the library turns; its steep pitches alternate with shelves. Each course uses
  the same manually controlled steering and speed range per mount. Marked paths lead from the destination
  finishes to the village square and library steps. Crossing either edge returns that party to the station.
  `shared/slopeCourses.ts` defines each course’s axes, centreline, width and height. `shared/slope.ts` positions riders. The terrain, tree
  clearings, markings and flags follow that geometry through the finish line and runout.
- **운영 통계 (`/admin`):** admins only (`WORLDS_ADMIN_EMAILS`, verified email); the page, its files and
  `/api/admin/stats*` are a plain `private, no-store` 404 for everyone else. Responses are aggregates only (never text,
  names, emails, ids or per-user rows; the st suite deep-scans them). New activity counters go through
  `stats.bump(key)` at the write point, plus the key in `shared/stats.ts` `ACTIVITY_KEYS` and the dashboard.
- **Test switches:** `?test=1` turns on client test hooks (`window.__WORLDS_TEST__`) **and** the `__WORLDS_DEBUG__`
  mirror. `&noguide=1` skips the first-time guide **and** the coach tips (every older suite uses it); add `&tips=1` to
  keep the tips. Real players never pay for either. Server: `WORLDS_TEST_MODE`, `WORLDS_AUTH_MOCK`, `WORLDS_ALLOW_TEST_DATES`
  and `WORLDS_PUSH_MOCK`. The server refuses to start with any of them under `NODE_ENV=production`.
- **Migrations:** append a new string to `MIGRATIONS` in `server/src/db.ts`. Never edit an applied one. Use
  `IF NOT EXISTS` for indexes.
- **CSS, the appending problem:** `styles.css` grew one block per milestone, so later blocks win by source order
  and specificity. When you must touch layout:
  - first find **every** rule for that element (`grep -n '#chat' styles.css`);
  - change the existing rule rather than appending an override;
  - if you add a block, add **one** clearly labelled block, scoped to a new class (as the facade block at the end
    does);
  - don't add new body classes;
  - rerun the layout suites (nw, m53, p13, ev).

  The split into per-feature files with `data-*` state is planned (audit §3, Phase 2).
- **Render cost:** the world renders every frame, except behind 꾸미기 (every 4th frame) and behind a sheet that
  covers the screen (`COVERED_FPS` = 8; every phone sheet and near-full ones elsewhere). Phones cap the pixel ratio
  at 1.25, tablets at 1.5 and desktop at 1.75.
- **Copy:** user-facing text is Korean, warm and short. Code comments are English and explain *why*.

---

## 4. How to add X

| X | Files |
|---|---|
| **Seat type** | `shared/protocol.ts` (`SeatKind`, `SEAT_COUNTS`, the seat spots, `seatSpot`) → `Room.ts` (seat array, `seats(kind)`, join/leave, snapshot) → client `Social.ts` / `world/*` (mesh plus the sit prompt in `Game.updateHud`) → a test like `m54-test.mjs`. Benches touched 10 files (commit b4f1a6a): follow it. |
| **Report target** | migration (`<thing>_reports`, `hidden_at`, `review`) → service `report()` with `*_HIDE_REPORTS` → route in `api.ts` with `storyReportLimit`-style limiter → admin list/review (`AdminView.ts`, admin routes) → `ReportView`/a 🚩 button → the account export and delete paths in `account.ts`. Pattern: `letters.ts`. |
| **Push kind** | migration column(s) in `push_prefs` → `PushPayload.kind` and the prefs column lists in `push.ts` (about 4 places) and `account.ts` (export) → the trigger (service or scheduler) → `NotifySettings.ts` toggle → `client/sw/sw.js` if it needs a special click URL → m6/lb push checks. |
| **Sheet (view)** | `ui/<Name>View.ts` owning a `Modal('<name>-overlay', '<한국어 이름>')` → construct and wire it in `Game.ts` (and the HUD/⚙ entry) → CSS in one labelled block → expose `isOpen`/`describe()` in `publishDebug` if tests need it → run nw/p13. |
| **WS message** | `shared/protocol.ts`: add it to `ClientMessage` or `ServerMessage` and validate it in `parseClientMessage` → `Room.handle()` `case` → `NetClient` dispatch → `Social`/`Game` handler. Bump `v` only for breaking changes. |
| **API route** | `api.ts`: `r('METHOD', '/api/...', handler, open?)` with `this.signedIn(user)`, a `RateLimiter` for writes and `readJson` → the service → `d.room.*Changed()` if others must see it. Put typed response shapes in `shared/protocol.ts` when the client reads them. |
| **DB migration** | Append to `MIGRATIONS` (`db.ts`). Never edit old entries. Test on a copy of a real-shaped DB: `openDb()` migrates on start, and the container does it on deploy. |
| **Landmark** | `world/config.ts` (position) → `world/Landmarks.ts` (meshes; merge static parts) → `LANDMARKS` for `?at=`. |
| **Test** | Copy a small suite (for example `m54-test.mjs`) and use `lib/harness.mjs` (`startServer`, `freshDb`, `launch`, `loginJoin`, `until`, `debug`). Pick unused ports in 5182–5189 or 5194–5199, never 5180/5181/5190. Wait on `__WORLDS_DEBUG__` predicates, not sleeps. Always load pages with `?test=1`. |

---

## 5. Tests

| Tier | Command | Time on the N100 | When |
|---|---|---|---|
| Server unit | `cd server && npm run build && npm test` | ~2 s | always |
| **Smoke** | `cd client && npm run build && (cd ../server && npm run build) && npm run test:smoke` | **~1 min** (target < 4) | before every commit |
| One suite | `node client/scripts/<suite>-test.mjs` (after building both) | 1–15 min each | when you touch that area |
| Everything | `cd client && npm run test:all` (smoke, then every suite in order, stopping at the first failure) | hours | per milestone or nightly |

The smoke test (`client/scripts/smoke-test.mjs`) starts one server with `SERVE_CLIENT=1`, mock login, push mock and a
throwaway DB on port 5188, then runs a phone and a desktop browser. It checks:

- `/health`, `/api/me`, the CSP header, brotli/gzip encodings;
- sign-up with consent, the world rendering, and the HUD's three buttons;
- the phone pixel ratio and that the entry area loads no YouTube player;
- `/letters/unread` (and that sign-in never fetches the inbox);
- 말씀 → 묵상 → 등불 (seen live by the other player);
- render-on-demand under a phone sheet;
- campfire chat both ways;
- a library bookcase list;
- the ⚙ pages.

Which suite covers what:

| Suite | Area |
|---|---|
| m2 | multiplayer, snapshots, seats, campfire chat, reconnect, day change |
| m3 | 오늘의 말씀, meditation, word book |
| m41 | first-time guide (shown once per account/device, reopened from ⚙), name tags |
| ob | picture guide (images, swipe/arrows/dots, 시작하기 on any card, sizes, ≤ 200 KB, SW precache) and the first-time coach tips (triggers, one at a time, never under a sheet or over the HUD, reset) |
| m4 | accounts, groups, lanterns, production mode |
| m5v / m52 / m53 / m54 | voice rooms; tablet chat layout; chat fold layouts; benches |
| m51 | anonymous lanterns |
| m6 | Web Push, PWA, offline |
| rx | 🏮 내 등불 반응: 아멘/기록/기도 pushes, merged bursts, 15-min hold, per-kind prefs, anonymity, online toast vs push, live counts |
| chalkboard | desktop and touch drawing on one daily board, cross-member partial erasure, simultaneous strokes and consent |
| slope | two guests boarding and riding one sled, independent ski and snowboard descents, dismounting and disconnects |
| worship | two-browser proximity, guest playback, shared timing, song submission, and leaving the venue |
| m7 | legal pages, consent, backup, external-player CSP and entry-area privacy |
| m8 | 꾸미기, outfit reports, admin |
| m9 | 나눔 소품 가게 |
| m10 | HUD and sheets |
| nw / p13 | no-overlap layout at every size (phone portrait/landscape, tablet, desktop), sheets; phone landscape in depth |
| la / lb | library (books, desks, photos, 발자취, the photo viewer); letters, inbox, backups |
| wx | 서울 날씨 (every kind: particles, fog, clouds, HUD, interiors), quality scaling, render on demand, seasons and Christmas, reduced motion, phone HUD |
| xmas | 대림절과 성탄: the Advent → Christmas → afterglow timeline (other years too), wreath candles and label, tree topper, the Star of Bethlehem vs day/cloud/fog, bulbs by quality, render on demand, walks along every path (no colliders), tree/wreath colliders, the letter, phone HUD |
| nat | 성탄 이야기: every scene of the timeline (other years too), angels and the baby only at their times, monotonic travel (week 3, Dec 26 – Jan 5) and real-time walking legs, nothing before Advent or from Jan 7 (no colliders), walks from the plaza to Bethlehem, the field, Nazareth and Elizabeth's house through the figures, tap/E scripture cards, quality counts, render on demand, the nativity daily-word plan, per-scene push once at its hour (pref off → none) and the toast, the phone HUD |
| ev | 😊 표현 (emotes) and 🔥 campfire public voice (relay-only ICE through a local mini TURN, reports, admin, layout) |
| st | 📊 운영 통계 `/admin`: 404 for guests/non-admins, retention/cohort/funnel numbers on seeded days, privacy deep scan, guest/device counters, export/탈퇴 of `active_days`, phone/desktop/dark layout |
| smoke | the fast cross-section above |

Harness notes: `freshDb(name)` gives each run its own DB under `server/data/test/`. Tests run SwiftShader WebGL, so
frame rates are meaningless; assert state, not fps. Screenshots go to `docs/screenshots/`.

---

## 6. Deploy

- **Dev (do not touch from agents):** Vite on **5180** and the Node server on **5181**, run by the owner with nvm
  Node 20. The container uses Node 22 LTS, and the code runs on both. Moving dev to Node 22 means
  `nvm use 22 && (cd server && npm rebuild better-sqlite3)` and restarting the dev servers, so the owner does it.
- **Live:**
  ```bash
  cd /home/hyun/projects/worlds
  docker exec qt-worlds node server/scripts/backup.mjs     # backup first, always
  docker compose build qt-worlds
  docker compose up -d qt-worlds                          # migrations run on start
  docker compose ps; curl -s http://127.0.0.1:5190/health
  ```
  `qt-tunnel` (cloudflared) is never rebuilt for app changes. Details, restore and nginx/Cloudflare notes are in
  `deploy/README.md`.
- **Throwaway checks:** build under another tag (`docker build -t qt-worlds-check .`), run it on `127.0.0.1:5195`
  with a temporary volume, then remove both. Never reuse the names `qt-worlds`/`qt-tunnel` or the volume
  `qt-worlds-data`.

## 7. Secrets

- Never read, print or copy `deploy/.env.live`, `deploy/.env.tunnel`, `deploy/*token*`, `deploy/*key*`,
  `~/.config/qt-worlds/` or any key file. They are gitignored and the repo is **public**.
- Templates: `deploy/.env.live.example` (live container) and `server/.env.example` (local server).
- Tests generate throwaway VAPID keys and use the mock OIDC provider (`WORLDS_AUTH_MOCK=1`). They never need real
  credentials.
