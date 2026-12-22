import {
  ArrowRight,
  Clock,
  FolderOpen,
  GitBranch,
  HardDrive,
  Lock,
  Sparkles,
  Terminal,
} from "lucide-react";
import { SponsorLink } from "@/components/sponsor-link";
import { GITHUB_REPO_URL } from "@/lib/ui-helpers";

const WORKFLOW_STEPS = [
  {
    index: "01",
    title: "Connect Drive & APIs",
    description:
      "Link your own Google Drive folder via Service Account or OAuth, then connect YouTube, Instagram, and Facebook using 1-click OAuth or BYOK keys.",
    icon: HardDrive,
  },
  {
    index: "02",
    title: "Bulk Scan & Viral SEO",
    description:
      "Naturally sort .mp4 batches from Drive, assign daily timezone slots, and check exact lowercase hashtag counts and 100-char YouTube titles before queueing.",
    icon: Sparkles,
  },
  {
    index: "03",
    title: "Hands-Free Cloud Worker",
    description:
      "Turso / libSQL UNIQUE slot locks and atomic job claiming dispatch each reel reliably with encrypted tokens, dry-run simulation, and full step logs.",
    icon: Clock,
  },
] as const;

const QUICKSTART_LINES = [
  `git clone ${GITHUB_REPO_URL}.git`,
  "cd AutoUP",
  "cp .env.example .env",
  "npm install && npm run db:bootstrap",
  "npm run dev",
];

export function LandingView({ sponsorUrl }: { sponsorUrl?: string | null }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800/90">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <a href="/" className="flex items-center gap-2 text-zinc-100">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded border border-zinc-700 bg-zinc-900">
              <Terminal className="h-3.5 w-3.5 text-zinc-200" aria-hidden="true" />
            </span>
            <span className="font-mono text-sm font-semibold tracking-tight">autoup.dev</span>
          </a>

          <nav className="flex items-center gap-3 text-xs font-medium">
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1.5 text-zinc-400 transition-colors hover:text-zinc-100 sm:inline-flex"
            >
              <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
              <span>GitHub</span>
            </a>
            <a
              href="/login"
              className="rounded-md border border-zinc-800 px-3 py-1.5 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
            >
              Sign in
            </a>
            <a
              href="/dashboard"
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              <span>Dashboard</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-5xl px-6 pb-16 pt-20">
          <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/70 px-3 py-1 font-mono text-[11px] text-zinc-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            <span>MIT License · $0 Google Drive Storage · Self-Hostable</span>
          </div>

          <h1 className="mt-6 max-w-3xl text-3xl font-semibold tracking-tight text-zinc-50 sm:text-5xl sm:leading-[1.1]">
            Open-source short-form scheduler powered by your own Google Drive
          </h1>

          <p className="mt-5 max-w-2xl text-sm leading-6 text-zinc-400 sm:text-base">
            Schedule Instagram Reels, YouTube Shorts, and Facebook Page videos straight from a
            Drive folder. Built on always-on Turso / libSQL slot locks, AES-256-GCM credential
            encryption, hybrid OAuth + BYOK keys, and zero lock-in.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href="/dashboard"
              className="inline-flex items-center gap-2 rounded-md bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              <span>Open Dashboard</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </a>
            <a
              href="/login"
              className="inline-flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-900"
            >
              <span>Sign in / Create account</span>
            </a>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-md border border-zinc-800 px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100"
            >
              <GitBranch className="h-4 w-4" aria-hidden="true" />
              <span>Source Code</span>
            </a>
          </div>

          <dl className="mt-14 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-zinc-800 bg-zinc-800 sm:grid-cols-4">
            <div className="bg-zinc-950 px-5 py-4">
              <dt className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                License
              </dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-zinc-100">MIT</dd>
            </div>
            <div className="bg-zinc-950 px-5 py-4">
              <dt className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                Storage Cost
              </dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-emerald-400">$0 Drive</dd>
            </div>
            <div className="bg-zinc-950 px-5 py-4">
              <dt className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                Locks
              </dt>
              <dd className="mt-1 font-mono text-lg font-semibold text-zinc-100">Zero</dd>
            </div>
            <div className="bg-zinc-950 px-5 py-4">
              <dt className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                Vault
              </dt>
              <dd className="mt-1 flex items-center gap-1.5 font-mono text-lg font-semibold text-zinc-100">
                <Lock className="h-4 w-4 text-zinc-400" aria-hidden="true" />
                <span>AES-256</span>
              </dd>
            </div>
          </dl>
        </section>

        <section className="border-t border-zinc-800/90 bg-zinc-950/60">
          <div className="mx-auto max-w-5xl px-6 py-16">
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Workflow</span>
            </div>
            <h2 className="mt-2 text-xl font-semibold tracking-tight text-zinc-100">
              From raw Drive folder to reliable daily publishing
            </h2>

            <div className="mt-8 grid gap-4 md:grid-cols-3">
              {WORKFLOW_STEPS.map((step) => {
                const Icon = step.icon;
                return (
                  <div
                    key={step.index}
                    className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs text-zinc-500">{step.index}</span>
                      <Icon className="h-4 w-4 text-zinc-300" aria-hidden="true" />
                    </div>
                    <h3 className="mt-4 text-sm font-semibold text-zinc-100">{step.title}</h3>
                    <p className="mt-2 text-xs leading-5 text-zinc-400">{step.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section className="border-t border-zinc-800/90">
          <div className="mx-auto max-w-5xl px-6 py-16">
            <div className="grid gap-8 lg:grid-cols-[1fr_1.3fr] lg:items-start">
              <div>
                <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                  Self-host quickstart
                </p>
                <h2 className="mt-2 text-xl font-semibold tracking-tight text-zinc-100">
                  Run the full stack locally in under a minute
                </h2>
                <p className="mt-3 text-sm leading-6 text-zinc-400">
                  Deploy the web console on Cloudflare Workers or Node and point the background
                  worker at local SQLite or free always-on Turso. Zero Docker, zero sleeping
                  databases, and zero proprietary SaaS dependencies.
                </p>
              </div>

              <div className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/70">
                <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2 font-mono text-[11px] text-zinc-500">
                  <span>shell</span>
                  <span>autoup-quickstart</span>
                </div>
                <pre className="overflow-x-auto p-4 font-mono text-xs leading-6 text-zinc-200">
                  <code>
                    {QUICKSTART_LINES.map((line) => `$ ${line}`).join("\n")}
                  </code>
                </pre>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-800/90">
        <div className="mx-auto flex max-w-5xl flex-col items-start justify-between gap-4 px-6 py-8 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500">
            <span className="font-mono text-zinc-300">autoup.dev</span>
            <span>MIT Licensed Open Source</span>
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-zinc-700 underline-offset-4 transition-colors hover:text-zinc-200"
            >
              GitHub
            </a>
          </div>
          <SponsorLink sponsorUrl={sponsorUrl} />
        </div>
      </footer>
    </div>
  );
}
