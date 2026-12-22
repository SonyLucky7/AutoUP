<p align="center">
  <img src="docs/assets/hero-banner.svg" alt="autoup.dev — Open-source $0/mo short-form video scheduler" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/SonyLucky7/AutoUP/actions/workflows/ci.yml">
    <img src="https://github.com/SonyLucky7/AutoUP/actions/workflows/ci.yml/badge.svg" alt="CI Status" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-zinc.svg" alt="License: MIT" />
  </a>
  <a href="https://app.autoupdev.workers.dev">
    <img src="https://img.shields.io/badge/Live_App-app.autoupdev.workers.dev-10b981.svg" alt="Live Demo" />
  </a>
  <img src="https://img.shields.io/badge/Database-Turso_libSQL-27272a.svg" alt="Turso libSQL" />
  <img src="https://img.shields.io/badge/Storage-Google_Drive_$0-27272a.svg" alt="Google Drive $0 Storage" />
</p>

<p align="center">
  <strong>Open-source, $0/month short-form video scheduler & auto-publisher for YouTube Shorts, Instagram Reels, and Facebook Reels.</strong><br/>
  Powered by your own Google Drive, Cloudflare Workers, always-on Turso (libSQL), and GitHub Actions — zero paywalls, zero SaaS lock-in, zero S3 fees.
</p>

<p align="center">
  <a href="https://app.autoupdev.workers.dev"><strong>Try Live App</strong></a> ·
  <a href="#2-minute-local-quickstart-zero-docker"><strong>Self-Host in 2 Min</strong></a> ·
  <a href="#0-forever-cloud-stack"><strong>$0 Cloud Deploy</strong></a> ·
  <a href="CONTRIBUTING.md"><strong>Contribute</strong></a>
</p>

---

## Why `autoup.dev`?

| Feature | **`autoup.dev` (AutoUP)** | Paid SaaS Schedulers (Buffer, Hootsuite, Later) |
| :--- | :--- | :--- |
| **Monthly Cost** | **$0 / month** (MIT open source) | $30 – $99+ / month |
| **Video Storage** | **Your own Google Drive ($0)** | Paid storage / upload size caps |
| **Channels & Workspaces** | **Unlimited** | Charged per channel / workspace |
| **API Quota & Privacy** | **BYOK-First (100% private quota, AES-256-GCM encrypted)** | Shared SaaS tokens & vendor lock-in |
| **Instagram & YouTube SEO** | **Built-in Viral SEO + exact lowercase hashtag validator** | Basic caption box or paid add-on |
| **Database** | **Local SQLite or Free Always-On Turso (never sleeps)** | Proprietary closed cloud |
| **Double-Post Protection** | **DB `UNIQUE` slot locks + atomic worker claiming** | Black-box queue |

---

## Key Features

- **BYOK-First Guided Setup Wizard (`/connections`):** Step-by-step in-app guides with 1-click copyable OAuth Redirect URIs, `.json` Service Account key upload with automatic `client_email` extraction, and copyable Meta Graph API scopes — so every user keeps their own private API quota.
- **$0 Google Drive Bulk Importer (`/import`):** Naturally sorts `.mp4` batches from any Drive folder (`001`, `002`, ..., `300`), maps sequential timezone slots (e.g. `12:30` & `20:30`), previews captions/titles inline, and commits atomically without duplicates.
- **Viral SEO & Strict Platform Validators:** Deterministic `$0` SEO generator (plus optional BYOK Gemini/OpenAI enrichment) with live Instagram `5/5` lowercase hashtag enforcement and `100`-character YouTube Shorts title validation.
- **Resilient Publishing Worker (`apps/worker`):**
  - Atomic conditional `UPDATE ... RETURNING *` claiming + stale lock recovery so concurrent workers never double-post.
  - Automatic OAuth token refresh for Google & Meta.
  - Instagram Reels `video_url` primary upload with automatic Meta `rupload` resumable fallback.
  - Automatic `NEEDS_ACTION` circuit-breaker on Meta security checkpoints (`5258005`) and invalid tokens so queues pause safely and alert your webhook instead of burning retries.
  - Workspace **Dry-Run Mode** to test schedules end-to-end safely before flipping live.
- **Built-in `$0` Cloud Cron (`.github/workflows/publish-worker.yml`):** Fork the repo, add 3 GitHub Secrets, and GitHub Actions automatically dispatches due videos every 15 minutes with zero VPS cost.

---

## Architecture Overview

```text
┌─────────────────────────────┐      ┌────────────────────────────────────────┐
│   apps/web (@autoup/web)    │      │      apps/worker (@autoup/worker)      │
│  Next.js / vinext on        │      │  GitHub Actions Cron ($0) or Node VPS  │
│  Cloudflare Workers ($0)    │      │  Streams .mp4 from Google Drive, runs  │
│  Guided BYOK UI, Bulk Drive │      │  Viral SEO, publishes YT / IG / FB     │
│  Importer, Queue & Logs     │      │                                        │
└──────────────┬──────────────┘      └───────────────────┬────────────────────┘
               │ (HTTP fetch)                            │ (libSQL)
               └───────────────────┬─────────────────────┘
                                   ▼
                ┌──────────────────────────────────────┐
                │   packages/core (@autoup/core)       │
                │  AES-256-GCM Vault · Drizzle Schema  │
                │  Slot Locks · SEO · Drive & Adapters │
                └──────────────────┬───────────────────┘
                                   ▼
                ┌──────────────────────────────────────┐
                │        Turso / libSQL (SQLite)       │
                │  Local file:./autoup.db (dev) or     │
                │  Free Always-On Turso Cloud (prod)   │
                └──────────────────────────────────────┘
```

---

## 2-Minute Local Quickstart (Zero Docker)

### Prerequisites

- **Node.js 22+** and **npm** (no Docker, no local Postgres, no S3 emulator required)

### 1. Clone & Configure `.env`

```bash
git clone https://github.com/SonyLucky7/AutoUP.git
cd AutoUP
cp .env.example .env
```

Generate a 32-byte hex `AUTOUP_MASTER_KEY` and `AUTOUP_SESSION_SECRET`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

`.env` uses local SQLite (`TURSO_DATABASE_URL=file:./autoup.db`) out of the box.

### 2. Install Dependencies & Bootstrap the Schema

```bash
npm install

# Bash / zsh
set -a && source .env && set +a
npm run db:bootstrap
```

```powershell
# PowerShell
$env:TURSO_DATABASE_URL="file:./autoup.db"
npm run db:bootstrap
```

`db:bootstrap` creates all 8 tables and slot-lock indexes idempotently (`CREATE TABLE IF NOT EXISTS`).

### 3. Run the Web Console & Worker

```bash
# Terminal 1: Web UI & APIs (http://localhost:3000)
npm run dev
```

```bash
# Terminal 2: Background Publishing Worker
npm run dev:worker
```

Visit `http://localhost:3000`, create an account, and follow the built-in 3-step BYOK wizard in `/connections`.

---

## `$0` Forever Cloud Stack

### 1. Always-On Free Database — [Turso](https://turso.tech/)
Free tier includes `5 GB` storage and `500M` row reads/month and **never pauses/sleeps**:

1. Sign in with GitHub at [app.turso.tech](https://app.turso.tech/) and create a database (e.g. `autoup`).
2. Create a Read & Write token and bootstrap the schema:

   ```bash
   TURSO_DATABASE_URL="libsql://your-db.turso.io" \
   TURSO_AUTH_TOKEN="your-turso-token" \
   npm run db:bootstrap
   ```

### 2. Free Edge Web App — Cloudflare Workers
`apps/web/cloudflare.config.ts` is pre-configured for `vinext` + `@cloudflare/vite-plugin` (`compatibility_date: "2026-12-22"`, `nodejs_compat`, observability enabled):

```bash
cd apps/web
npx cf auth login
npx cf deploy
```

Upload your runtime secrets atomically via `cf workers secrets bulk-edit` (or `npx wrangler secret put --name app`):
- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `AUTOUP_MASTER_KEY`
- `AUTOUP_SESSION_SECRET`
- `NEXT_PUBLIC_APP_URL` (your deployed `https://...` URL)
- `NEXT_PUBLIC_SPONSOR_URL` *(optional)*

### 3. Free 24/7 Publishing Worker — GitHub Actions Cron
This repo includes [`.github/workflows/publish-worker.yml`](.github/workflows/publish-worker.yml) running every 15 minutes (`--once` mode).

In your forked repo, go to **Settings → Secrets and variables → Actions** and add:
- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `AUTOUP_MASTER_KEY`

*(Need faster 15-second polling? Run `npm --workspace=@autoup/worker run start` on any Node.js host or VPS.)*

---

## BYOK Connection Quick Reference

Everything is guided step-by-step inside `/connections`, including copyable Redirect URIs and permissions:

1. **Google Drive (`$0` Video Storage — Fastest):** Enable Google Drive API → create a Service Account JSON key → upload the `.json` file in `/connections` → share your `.mp4` Drive folder (`Viewer`) with the service account `client_email`.
2. **YouTube Shorts (BYOK Google OAuth):** Enable YouTube Data API v3 → create a **Web application** OAuth Client ID with Redirect URI `https://<your-app>/api/oauth/google/callback` → add your Gmail under **OAuth consent screen → Test users** → save keys & authorize in `/connections`.
3. **Instagram Reels & Facebook Page:** Create a Meta Business app → generate a long-lived Graph token with `instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement` (and `pages_manage_posts` for Facebook) → save your IG User ID / Page ID + token in `/connections` (or connect via BYOK Meta OAuth).
4. **Optional AI SEO (Gemini / OpenAI):** Deterministic Viral SEO works at `$0` by default; optionally add a free Gemini API key or OpenAI key in `/connections`.

---

## Verification

```bash
npm test
npm run typecheck
npm run build
```

---

## Roadmap & Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

- [x] Google Drive `$0` bulk video importer & natural sorting
- [x] YouTube Shorts, Instagram Reels (`video_url` + `rupload`), and Facebook Page publishing
- [x] Always-on Turso (libSQL) + Cloudflare Workers + `$0` GitHub Actions cron worker
- [x] BYOK-first step-by-step connection wizard with `.json` upload & copyable Redirect URIs
- [ ] TikTok Content Posting API adapter
- [ ] LinkedIn & Pinterest video adapters
- [ ] Discord / Telegram / Slack formatted webhook templates

---

## Support & Sponsor

If `autoup.dev` saves you monthly scheduler fees, please consider **starring the repository** ⭐ or supporting maintenance via [`.github/FUNDING.yml`](.github/FUNDING.yml).

## License

[MIT](LICENSE)
