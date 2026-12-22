# Contributing to autoup.dev (`AutoUP`)

Thank you for helping improve `autoup.dev`! This project is MIT-licensed, BYOK-first, and built to stay **$0/month** for creators and self-hosters with zero paywalls.

## Local Setup (Under 2 Minutes, Zero Docker)

Prerequisites: **Node.js 22+** and **npm**.

```bash
git clone https://github.com/SonyLucky7/AutoUP.git
cd AutoUP
cp .env.example .env
npm install
npm run db:bootstrap
```

Run the web app and background worker in two terminals:

```bash
# Terminal 1: Web UI & APIs (http://localhost:3000)
npm run dev

# Terminal 2: Publishing Worker
npm run dev:worker
```

## Monorepo Layout

- `packages/core` (`@autoup/core`) — AES-256-GCM crypto vault, Drizzle libSQL schema & queue locks, slot scheduler, Viral SEO sanitizer, Google Drive client, and YouTube/Instagram/Facebook adapters.
- `apps/web` (`@autoup/web`) — Next.js App Router dashboard bundled with `vinext` for Cloudflare Workers.
- `apps/worker` (`@autoup/worker`) — Background Node.js publishing worker (`start` daemon or `--once` cron mode).

## Architecture Rules

1. **No paywalls or proprietary lock-in** — keep all core features free under MIT and `$0` Google Drive-first.
2. **Edge-safe web bundles** — never import `node:fs` or `@autoup/core/node` inside `apps/web/src/**`.
3. **Never leak secrets** — all user credentials must be encrypted with `CryptoVault` (`AES-256-GCM`) and masked in API DTOs and logs.
4. **Tests required** — add unit/integration tests for every new feature or bug fix.

## Verification Before Opening a PR

```bash
npm test
npm run typecheck
npm run build
```

All tests, TypeScript checks, and the Cloudflare Workers `vinext` build must pass with `0` errors.

## High-Impact Ideas Welcome

- Additional platform adapters (TikTok Content Posting API, LinkedIn Video, Pinterest Idea Pins, Bluesky, X)
- Bulk CSV/JSON metadata overrides during Drive import
- Optional webhook templates for Discord, Telegram, and Slack alerts
- One-click self-host templates (Docker / Fly.io / Railway for the continuous worker)
