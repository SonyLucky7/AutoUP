# autoup.dev (Auto UP) — Design Specification

**Date:** 2026-12-22  
**Project Root:** `D:\Antigravity projects\Auto UP` *(strictly isolated from `D:\CarLabXxx\oldd`)*  
**License & Distribution:** Open-Source (`MIT`), self-hostable, free for everyone (zero paywalls or SaaS feature locks), with optional non-intrusive project Sponsor links.

---

## 1. Product Vision & Scope

**autoup.dev** is an open-source, self-hostable developer-first creator scheduling web app built around high-volume short-form automation (YouTube Shorts, Instagram Reels, Facebook Page Reels). It combines a clean `autoup.dev` developer dashboard with durable background execution and battle-tested media delivery.

### v1 Scope (In)
- **Platforms:** YouTube Shorts (`YouTube Data API v3`), Instagram Reels (`Meta Graph API`), Facebook Page Reels (`/{page_id}/video_reels`).
- **Connection Model (Hybrid OAuth + BYOK):**
  - App-level OAuth buttons (`/api/oauth/google`, `/api/oauth/meta`) for instant 1-click connection by the instance owner and testers (and public users once verified).
  - Workspace-level BYOK & direct credential paste (custom Google/Meta Client ID+Secret, Google Drive Service Account JSON, or direct long-lived Meta Page/User tokens) so anyone self-hosting needs zero App Review wait.
- **Media Sources ($0 Storage First):**
  - **Google Drive Bulk Import:** Scan any connected Drive folder by ID/picker, sort naturally (`001..N`), store only Drive file IDs & metadata in Postgres, and stream bytes only at publish time.
  - **Cloudflare R2 (S3-Compatible) Direct Upload:** Browser-to-R2 presigned `PUT` uploads (or local MinIO in Docker dev), serving lossless HD `video_url` endpoints without touching app server memory.
- **AI Viral SEO Engine:** Live trend fetcher (`Meta /{hashtag_id}/top_media` scoring + optional YouTube keyword search + optional user BYOK LLM key for Gemini/OpenAI), enforcing per-workspace rules (e.g., strictly `5` lowercase Instagram tags, `<= 100` char YouTube titles, share CTAs).
- **Bulk Queue & Slot Rules:** Per-workspace timezone, daily time slots (e.g., `12:30`, `20:30`), target platforms, playlist routing, and Postgres-locked slot deduplication.
- **Open-Source Sponsor Support:** `.github/FUNDING.yml`, README Sponsor section, and a subtle optional sidebar/footer Sponsor link driven by `NEXT_PUBLIC_SPONSOR_URL` (renders only when configured; zero popups or nagware).

### Deferred to v2 (Explicitly Out of v1)
- Paid subscriptions, Stripe/Razorpay billing, usage paywalls.
- Agency multi-seat approvals / client magic review links.
- TikTok `video.publish` (requires TikTok App Audit) and X / LinkedIn adapters.

---

## 2. System Architecture & Deployment Topology

`autoup.dev` uses a **TypeScript Monorepo** targeting **Cloudflare Workers (`autoup.dev` web UI + edge API)** and a **long-running Node Background Worker** sharing a single **Postgres** database:

```text
  Browser UI (autoup.dev)
         │
         ▼
  apps/web (Next.js / vinext on Cloudflare Workers + Workers Static Assets)
    ├── Auth.js (Google + Email), Workspace API, OAuth callbacks
    ├── Presigned R2 Direct Uploads + Google Drive Browser
    ├── Observability: logs + traces enabled (wrangler/cloudflare config)
         │
         ├──────────────────────────┐
         ▼                          ▼
   Postgres Database          Cloudflare R2 / Google Drive
   (Neon / Supabase / Docker)  (Video MP4 Storage)
         ▲                          ▲
         │ SKIP LOCKED (15s poll)   │ Stream 100MB+ MP4
         └──────────┬───────────────┘
                    │
             apps/worker (Node TypeScript Daemon)
               ├── OAuth Token Auto-Refresh & CryptoVault (AES-256-GCM)
               ├── Viral SEO Trend Cache & Generator
               └── Adapters: YouTube | Instagram (video_url -> rupload) | FacebookPage
```

### Why Web on Cloudflare Workers + Separate Node Worker?
1. **`apps/web` on Cloudflare Workers (`vinext` + Workers Static Assets):** Serves the developer dashboard cleanly at `autoup.dev` on Cloudflare's global edge, connects to Postgres via **Hyperdrive** (or `postgres`/HTTP driver), and handles presigned R2 uploads (`@aws-sdk/s3-request-presigner` or native `R2Bucket` binding for server actions).
2. **`apps/worker` as a Lightweight Node Process (Docker / Railway / Fly / VPS):** Streaming `100–500 MB` `.mp4` files from Google Drive into YouTube resumable chunks or Meta `rupload` exceeds short serverless CPU/execution budgets. Keeping heavy streaming inside `apps/worker` backed by Postgres avoids Redis, avoids external paid step orchestrators, and prevents timeouts.
3. **1-Command Local Development:** `docker compose up -d` starts local Postgres + MinIO (S3-compatible R2 emulator), and `npm run dev` runs both `apps/web` and `apps/worker` locally with zero cloud accounts needed.

### Cloudflare Workers Defaults (`apps/web`)
- Current `compatibility_date` (`"2026-12-22"`) with `nodejs_compat` enabled.
- `observability.enabled: true` and `observability.traces.enabled: true`, structured JSON logging, and `upload_source_maps: true`.
- Binding types kept synchronized via generated Worker types (`wrangler types` / `cf types`).

---

## 3. Repository & Module Boundaries

Strict isolation inside `D:\Antigravity projects\Auto UP`:

```text
autoup/
├── LICENSE                         # MIT License
├── .github/FUNDING.yml             # Optional open-source Sponsor targets
├── .env.example                    # Documented env vars (Master key, DB, R2, Sponsor URL)
├── docker-compose.yml              # Local Postgres 16 + MinIO (S3/R2 dev emulator)
├── package.json                    # npm workspaces root
├── packages/
│   └── core/                       # @autoup/core — Domain logic, DB, Crypto, Adapters
│       ├── src/db/                 # Drizzle ORM Postgres schema + migrations + client
│       ├── src/crypto/             # CryptoVault (AES-256-GCM encrypt/decrypt)
│       ├── src/scheduler/          # SlotCalculator, slot_lock, retry classification
│       ├── src/seo/                # Live trend fetcher, keyword/tag rules, AI helper
│       ├── src/media/              # MediaSource interface (GoogleDriveSource, R2Source)
│       ├── src/adapters/           # PlatformAdapter interface + YT, IG, FB, DryRun adapters
│       └── tests/                  # Vitest unit + contract + DB integration suites
├── apps/
│   ├── web/                        # autoup.dev Next.js App Router (vinext / Cloudflare target)
│   │   ├── src/app/                # Dashboard, Calendar/Queue, Importer, Connections, Settings
│   │   ├── src/app/api/            # Auth, OAuth callbacks, R2 presign, Drive scan, Job triggers
│   │   └── cloudflare.config.ts    # Cloudflare Workers + Static Assets + Observability config
│   └── worker/                     # Always-on Node TypeScript job runner & heartbeat
│       └── src/index.ts            # 15s SKIP LOCKED queue consumer + stale lock recovery
└── docs/
    └── superpowers/specs/          # Design specifications
```

### Module Contracts
- **`CryptoVault` (`@autoup/core/crypto`):** Takes `AUTOUP_MASTER_KEY` (32-byte hex/base64). Exposes `encryptJson(obj) -> string` (`v1:iv:tag:ciphertext`) and `decryptJson(payload) -> obj`. Raw secrets never cross API boundaries to React client components.
- **`MediaSource` (`@autoup/core/media`):** Exposes `listFiles(folderRef)`, `openReadStream(asset)`, and `getPublicHttpsUrl(asset, ttlSeconds)` (returns R2 presigned GET URL directly when stored in R2; streams locally to temp file for Drive assets).
- **`PlatformAdapter` (`@autoup/core/adapters`):** Single interface `publish(ctx: PublishContext) -> Promise<PublishOutcome>` implemented uniformly by `YouTubeAdapter`, `InstagramAdapter`, `FacebookPageAdapter`, and `DryRunAdapter`.

---

## 4. Database Schema (Postgres + Drizzle ORM)

1. **`users`**: `id`, `email`, `name`, `passwordHash` (nullable for Google sign-in), `avatarUrl`, `createdAt`.
2. **`workspaces`**: `id`, `ownerId` -> `users.id`, `name` (e.g., `"CarLab X"`), `slug`, `timezone` (`"Asia/Kolkata"`), `dryRun` (`boolean`), `webhookUrlEncrypted`, `createdAt`.
3. **`platform_connections`**: `id`, `workspaceId`, `platform` (`youtube | instagram | facebook | gdrive | ai_llm`), `authMode` (`oauth | byok_token | service_account`), `status` (`CONNECTED | NEEDS_ACTION | DISCONNECTED`), `accountLabel`, `externalAccountId`, `credentialsEncrypted`, `byokAppConfigEncrypted` (optional per-workspace Client ID/Secret), `tokenExpiresAt`, `lastError`, `updatedAt`.
4. **`schedule_rules`**: `id`, `workspaceId`, `name`, `slotsJson` (e.g., `["12:30", "20:30"]`), `platformsJson` (`["instagram", "youtube", "facebook"]`), `maxHashtags` (`5`), `lowercaseTagsOnly` (`true`), `igKeywordTemplate`, `ytDefaultPlaylistId`, `ytUseNativeSchedule` (`true`), `graceMinutes` (`180`), `active` (`boolean`).
5. **`media_assets`**: `id`, `workspaceId`, `sourceType` (`gdrive | r2`), `sourceKey` (Drive fileId or R2 object key), `filename`, `sortOrder`, `bytesSize`, `mimeType`, `title`, `description`, `tagsCsv`, `featuredSubjects`, `category`, `status` (`READY | ARCHIVED`), `createdAt`.
6. **`publish_jobs`**: `id`, `workspaceId`, `assetId` -> `media_assets.id`, `connectionId` -> `platform_connections.id`, `platform`, `slotKey` (`"YYYY-MM-DD HH:mm"`), `scheduledAt`, `status` (`QUEUED | RUNNING | RETRY | PUBLISHED | FAILED | NEEDS_ACTION`), `attempts`, `maxAttempts` (`3`), `nextRunAt`, `lockedBy`, `lockedAt`, `resolvedCaption`, `resolvedTitle`, `resolvedTags`, `publishedExternalId`, `publishedPermalink`, `lastErrorCode`, `lastErrorMessage`, `publishedAt`.
   - **Unique Constraint:** `UNIQUE (workspaceId, platform, slotKey)` guarantees **zero double-posting** for any scheduled slot.
7. **`publish_logs`**: `id`, `jobId`, `level` (`INFO | WARN | ERROR`), `step` (`token_refresh | seo | download | init_container | upload | poll | publish`), `message`, `metaJson`, `createdAt`.
8. **`trend_snapshots`**: `id`, `workspaceId`, `platform` (`instagram | youtube`), `seedTagsJson`, `rankedTagsJson`, `samplePostsAnalyzed`, `fetchedAt`, `expiresAt`.

---

## 5. Core Execution & Platform Error Handling

### Slot Publishing Flow (`apps/worker`)
1. Every `15s`, recover any stuck `RUNNING` jobs whose `lockedAt < now() - 15 minutes`, then atomically claim due jobs (`status IN ('QUEUED', 'RETRY') AND nextRunAt <= now()`) with `FOR UPDATE SKIP LOCKED` and connection not in `NEEDS_ACTION`.
2. **Token Freshness:** Refresh Google OAuth tokens when `< 10 minutes` from expiry; exchange short-lived Meta tokens or surface upcoming 60-day expiry warning early.
3. **Live Viral SEO Resolution:** Load valid `trend_snapshots` (`< 6h` old) or refresh live hashtag `top_media` metrics; build final caption/title/hashtags validating `schedule_rules` constraints (e.g., reject/auto-normalize non-lowercase or `!= 5` IG hashtags).
4. **Adapter Delivery:**
   - **Instagram (`InstagramAdapter`):** If a direct HTTPS `video_url` is available (R2 presigned GET URL with `Range` support), initialize `media_type=REELS` via `video_url` first and poll container until `FINISHED`. On transient fetch errors (`2207077`, missing `video_url` when streaming from Drive), stream binary directly via `rupload.facebook.com` and continue polling through `media_publish`.
   - **Facebook Page (`FacebookPageAdapter`):** Exchange User token -> fresh Page Access Token (`/{page_id}`), execute `/{page_id}/video_reels` `start -> rupload -> finish` (`video_state=PUBLISHED`). Independent job record prevents FB errors from blocking IG or YT.
   - **YouTube Shorts (`YouTubeAdapter`):** Stream resumable upload (`videos.insert` with `publishAt` when `ytUseNativeSchedule=true`, plus `playlistItems.insert` if mapped).

### Smart Error Classification (Self-Healing)
- **Transient Retry (`RETRY` with `2m -> 10m -> 30m` backoff):** HTTP `5xx`, socket timeouts, Meta `2207077`, temporary tunnel/DNS errors within `graceMinutes`.
- **Quota Backoff (`RETRY` + 24h):** YouTube `uploadLimitExceeded` automatically shifts job `nextRunAt` forward 24h (preserving queue order).
- **Pause & Alert (`NEEDS_ACTION`):** Meta `OAuthException` code `190` (expired/revoked), code `200` / subcode `5258005` (security checkpoint), missing `pages_manage_posts`, or invalid Google `invalid_grant` immediately marks the `platform_connection` as `NEEDS_ACTION`, halts retries on that connection so API limits aren't tripped further, displays a dashboard banner with exact fix steps, and fires optional webhook notification.

---

## 6. UI Routes & `autoup.dev` Design Direction

Clean developer-tool aesthetic (`autoup.dev` — crisp typography, light/dark monochrome slate surfaces, status monospace badges, zero cluttered gradients or bloated SaaS marketing filler):

- **`/` (Landing / Workspace Overview):** Clean `autoup.dev` open-source landing page for signed-out visitors (live architecture summary, self-host quickstart snippet, GitHub & Sponsor links) and Workspace overview when signed in.
- **`/dashboard`:** Upcoming slot calendar, live job queue (`QUEUED | RUNNING | RETRY | PUBLISHED | NEEDS_ACTION`), Run-Next-Now action, and expandable `publish_logs` drawer.
- **`/import` (Bulk Queue + SEO Studio):** Google Drive folder URL/ID scanner + multi-file R2 dropzone, auto-assigned slot preview (`2/day`, timezone-aware), inline caption/title/hashtag editor with live rule badges (`5/5 lowercase tags OK`).
- **`/connections`:** Google / Meta OAuth connect buttons + BYOK key/token/Service Account setup tabs, live permission health checks (`instagram_content_publish`, `pages_manage_posts`, `youtube.upload`, `drive.readonly`), Dry-Run simulator toggle.
- **`/settings`:** Workspace timezone, daily time slots, hashtag constraints, webhook URL, and non-intrusive open-source Sponsor footer (`NEXT_PUBLIC_SPONSOR_URL`).

---

## 7. Testing & Verification Plan

- **Unit Tests (`Vitest` in `packages/core`):**
  - `CryptoVault` encrypt/decrypt round-trip + wrong-key failure.
  - `SlotCalculator` timezone/DST boundary & `slotKey` sequential filling without overlaps.
  - `SeoGenerator` strict lowercase & exact tag count enforcement, brand-rule extraction, YouTube title truncation (`<= 100` chars).
  - Error classifier mapping (`5258005`, `190`, `2207077`, `uploadLimitExceeded`).
- **Adapter Contract Tests (Mocked HTTP `msw` / `undici` MockAgent):**
  - Meta `video_url` success path + automatic fallback to `rupload` on `2207077`.
  - Facebook Page 3-step `video_reels` flow (`start -> rupload -> finish`).
  - YouTube resumable upload + `publishAt` + `playlistItems.insert` headers.
- **Worker Concurrency Integration Test (Postgres):**
  - Two concurrent worker claimers against Postgres verify `FOR UPDATE SKIP LOCKED` claims distinct jobs and `UNIQUE (workspaceId, platform, slotKey)` rejects duplicate slot inserts.
- **Web App Smoke & Typecheck:**
  - `npm run typecheck`, `npm test`, and local `DryRunAdapter` end-to-end smoke flow (`import -> queue -> worker claim -> simulated PUBLISHED log`).
