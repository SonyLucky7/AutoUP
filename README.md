# autoup.dev

[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](LICENSE)

**Open-source, `$0` Google Drive-only social video scheduler and publisher for YouTube Shorts, Instagram Reels, and Facebook Reels.**

`autoup.dev` runs entirely on open-source infrastructure with **zero paywalls, zero SaaS tiers, and no paid object storage required**. Keep 100% of your `.mp4` videos in your own Google Drive (`$0`), run Postgres on Neon/Supabase free tier or Docker, host the web control plane on Cloudflare Workers free tier, and run the publishing worker on any Node.js host, Docker container, or VPS.

---

## Core Principles

- **MIT License & Zero Paywalls:** Every feature—multi-workspace scheduling, encrypted credential vault, bulk Drive folder import, SEO sanitization, and retry logs—is unlocked out of the box. No billing tables, no Stripe locks.
- **`$0` Google Drive-Only Media Storage:** No paid Cloudflare R2 bucket or credit card required. Videos live in your own Google Drive folder and are streamed/published directly by the worker.
- **Hybrid Auth (OAuth + BYOK):** Connect via app-level OAuth credentials or workspace-scoped BYOK (Bring Your Own Key) OAuth apps, direct long-lived tokens, or `$0` Google Service Account JSON.
- **Encrypted Credential Vault:** All OAuth tokens, refresh tokens, Service Account JSON keys, and BYOK secrets are encrypted at rest with `AES-256-GCM` (`AUTOUP_MASTER_KEY`). API and UI responses only return masked DTOs.
- **Double-Post Prevention:** Postgres `UNIQUE (workspace_id, platform, slot_key)` slot locks and `FOR UPDATE SKIP LOCKED` worker claiming guarantee a slot is never published twice even across concurrent workers.

---

## Architecture Overview

```text
┌─────────────────────────────┐      ┌─────────────────────────────────────┐
│   apps/web (@autoup/web)    │      │    apps/worker (@autoup/worker)     │
│  vinext / Cloudflare Worker │      │  Node.js Daemon (SKIP LOCKED queue) │
│  Dashboard, Auth, OAuth,    │      │  Google Drive download, SEO/tags,   │
│  Import & Schedule APIs     │      │  YouTube / IG / FB publishing       │
└──────────────┬──────────────┘      └──────────────────┬──────────────────┘
               │                                        │
               └──────────────────┬─────────────────────┘
                                  ▼
               ┌─────────────────────────────────────┐
               │   packages/core (@autoup/core)      │
               │  AES-256-GCM Vault, Drizzle Schema, │
               │  Queue & Slot Locks, SEO Sanitizer, │
               │  Drive Adapter, Platform Adapters   │
               └──────────────────┬──────────────────┘
                                  ▼
               ┌─────────────────────────────────────┐
               │         PostgreSQL 16+              │
               │   (Docker, Neon, or Supabase)       │
               └─────────────────────────────────────┘
```

- **`apps/web` (`@autoup/web`)**: Next.js App Router application bundled via `vinext` for Cloudflare Workers (`compatibility_date: "2026-12-22"`, `nodejs_compat`). Provides authentication, workspace management, Google Drive folder import, schedule rule configuration, job queue inspection, and hybrid connection management.
- **`apps/worker` (`@autoup/worker`)**: Long-running Node.js daemon (also supports `--once` for cron-style single ticks). Recovers stale job locks, claims due jobs with `FOR UPDATE SKIP LOCKED`, refreshes OAuth tokens automatically, runs SEO/caption sanitization (enforcing Instagram's `maxHashtags: 5` and lowercase-only rules by default), downloads/streams `.mp4` assets from Google Drive, and publishes to YouTube, Instagram Reels (`video_url` primary with `rupload` fallback), and Facebook Pages.
- **`packages/core` (`@autoup/core`)**: Shared TypeScript library containing the `AES-256-GCM` crypto vault (`@autoup/core/crypto`), Drizzle schema + DDL bootstrapper (`@autoup/core/db`), slot-aligned scheduler (`@autoup/core/scheduler`), caption/hashtag SEO sanitizer (`@autoup/core/seo`), media readers (`@autoup/core/media` & `@autoup/core/node`), and platform publishing adapters (`@autoup/core/adapters`).

---

## 5-Minute Local Quickstart

### Prerequisites

- Node.js 22+ and npm
- Docker (for local PostgreSQL 16) or a free Postgres URL from Neon / Supabase

### 1. Start PostgreSQL

```bash
docker compose up -d
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Update `.env` with strong secrets:

```dotenv
DATABASE_URL=postgres://autoup:autoup@localhost:5432/autoup
AUTOUP_MASTER_KEY=<64-hex-characters-or-32-byte-secret>
AUTOUP_SESSION_SECRET=<random-64-char-session-secret>
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_SPONSOR_URL=https://github.com/sponsors/SonyLucky7
```

Generate a 32-byte hex master key in one command:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

### 3. Install Dependencies & Bootstrap the Database

```bash
npm install
```

Export `DATABASE_URL` in your shell (or load `.env`) and run the idempotent schema bootstrapper:

```bash
# Bash / zsh
set -a && source .env && set +a
npm run db:bootstrap
```

```powershell
# PowerShell
$env:DATABASE_URL="postgres://autoup:autoup@localhost:5432/autoup"
npm run db:bootstrap
```

`db:bootstrap` applies all 8 tables and queue indexes using `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`, so re-running it is always safe.

### 4. Start the Web App & Worker

Open two terminals:

```bash
# Terminal 1: Web UI & API (http://localhost:3000)
npm run dev
```

```bash
# Terminal 2: Publishing Worker Daemon
npm run dev:worker
```

Visit `http://localhost:3000`, register your first account, create a workspace, and connect your Google Drive and social accounts in `/connections`.

---

## Hybrid Connection Guides

Every workspace supports either **server-level OAuth env vars** (`GOOGLE_CLIENT_ID` / `META_APP_ID`) or **per-workspace BYOK credentials** stored encrypted inside your Postgres database.

### 1. Google Cloud (YouTube Data API v3 + Google Drive API)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create (or select) a project.
2. Enable **YouTube Data API v3** and **Google Drive API**.
3. Configure the **OAuth consent screen** (External or Internal) and add the scopes:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/drive.readonly`
4. Choose how you want to connect:
   - **Option A — OAuth Client ID & Secret (YouTube + Google Drive):**
     1. Create an **OAuth 2.0 Client ID** (Web application).
     2. Add the authorized redirect URI:
        - Local: `http://localhost:3000/api/oauth/google/callback`
        - Production: `https://your-domain.example/api/oauth/google/callback`
     3. Either set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`, **or** save them directly per-workspace in `/connections` as BYOK OAuth keys, then click **Connect**.
   - **Option B — `$0` Google Service Account JSON (Google Drive source only):**
     1. In Google Cloud Console, go to **IAM & Admin → Service Accounts** and create a service account.
     2. Create and download a **JSON key**.
     3. Share your Google Drive `.mp4` folder with the service account's `client_email` (`Viewer` access).
     4. In `/connections`, paste the Service Account JSON under **Google Drive (`service_account`)**—it is encrypted with `AES-256-GCM` before storage.

### 2. Meta for Developers (Instagram Reels + Facebook Pages)

1. Open [Meta for Developers](https://developers.facebook.com/) and create a **Business** app.
2. Request/enable the permissions required for Reels & Page publishing:
   - `instagram_basic`
   - `instagram_content_publish`
   - `pages_show_list`
   - `pages_read_engagement`
   - `pages_manage_posts`
3. Choose how you want to connect:
   - **Option A — Meta OAuth App:**
     1. Add **Facebook Login for Business** and set the Valid OAuth Redirect URI:
        - Local: `http://localhost:3000/api/oauth/meta/callback`
        - Production: `https://your-domain.example/api/oauth/meta/callback`
     2. Set `META_APP_ID` and `META_APP_SECRET` in `.env`, **or** configure them per-workspace in `/connections` as BYOK OAuth keys.
   - **Option B — Direct BYOK Token:**
     1. Generate a long-lived Page / Instagram Graph API token in Meta Graph API Explorer or System User settings.
     2. In `/connections`, choose **BYOK Token** for Instagram or Facebook Page, enter your `externalAccountId` (IG User ID or Page ID) and token, and save.

### 3. Optional BYOK AI SEO (Gemini / OpenAI)

Out of the box, `autoup.dev` runs deterministic title/caption/hashtag SEO templates (`$0`, zero external LLM calls) and enforces per-workspace rules (`maxHashtags: 5`, `lowercaseTagsOnly: true` for Instagram).

If you want AI-assisted title/description/tag enrichment:

1. In `/connections`, add an **AI LLM (`ai_llm`)** BYOK connection.
2. Provide your **Gemini** or **OpenAI** API key (encrypted at rest via `AES-256-GCM`).
3. The worker automatically uses your key during the `seo` step and falls back cleanly to deterministic templates if omitted or unavailable.

---

## Deployment Guide (`$0` / Low-Cost Stack)

### 1. Free PostgreSQL (Neon or Supabase)

1. Provision a free PostgreSQL 16+ database on [Neon](https://neon.tech/) or [Supabase](https://supabase.com/).
2. Bootstrap the schema from your terminal:

   ```bash
   DATABASE_URL="postgres://user:pass@host/db?sslmode=require" npm run db:bootstrap
   ```

### 2. Deploy `apps/web` to Cloudflare Workers (`autoup.dev`)

`apps/web/wrangler.jsonc` is pre-configured for `vinext` on Cloudflare Workers (`compatibility_date: "2026-12-22"`, `compatibility_flags: ["nodejs_compat"]`, `observability`, `upload_source_maps: true`).

1. Build the Worker bundle:

   ```bash
   npm --workspace=@autoup/web run build
   ```

2. Set runtime secrets in Cloudflare Workers:

   ```bash
   cd apps/web
   npx wrangler secret put DATABASE_URL
   npx wrangler secret put AUTOUP_MASTER_KEY
   npx wrangler secret put AUTOUP_SESSION_SECRET
   # Optional server-wide OAuth defaults:
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put META_APP_ID
   npx wrangler secret put META_APP_SECRET
   ```

3. Set non-secret vars (`NEXT_PUBLIC_APP_URL`, optional `NEXT_PUBLIC_SPONSOR_URL`) in `wrangler.jsonc` or Cloudflare Dashboard, then deploy:

   ```bash
   npx wrangler deploy
   ```

   *(You can also deploy with `cf deploy` if using the Cloudflare CLI.)*

### 3. Host `apps/worker` (Railway / Render / Fly.io / Docker / VPS)

The publishing worker runs as a lightweight Node.js process that polls Postgres and streams `.mp4` files from Google Drive—no public inbound HTTP port is required.

- **Required env vars:** `DATABASE_URL`, `AUTOUP_MASTER_KEY`
- **Optional env vars:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `META_APP_ID`, `META_APP_SECRET`, `WORKER_POLL_MS` (default `15000`), `WORKER_BATCH_SIZE` (default `5`), `WORKER_STALE_LOCK_MINUTES` (default `15`), `WORKER_ID`
- **Start command (continuous daemon):**

  ```bash
  npm --workspace=@autoup/worker run start
  ```

- **Cron / single-tick mode:**

  ```bash
  npm --workspace=@autoup/worker run start -- --once
  ```

---

## Verification Commands

Run the full monorepo test suite, TypeScript checks, and production build:

```bash
npm test
npm run typecheck
npm run build
```

---

## Sponsoring & Supporting `autoup.dev`

`autoup.dev` is free, MIT-licensed, and built without paywalls. If this project saves you time or hosting cost, you can support ongoing maintenance:

- **GitHub Sponsors & Custom Funding:** Configured via [`.github/FUNDING.yml`](.github/FUNDING.yml) (`github: [SonyLucky7]`, `https://autoup.dev/#sponsor`).
- **Optional UI Footer Link:** Controlled by `NEXT_PUBLIC_SPONSOR_URL` in `.env` (leave unset or empty to hide the sponsor link in self-hosted deployments).

---

## License

[MIT](LICENSE)
