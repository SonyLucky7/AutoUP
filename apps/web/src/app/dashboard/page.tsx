"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  Play,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import type { PublishJobStatus } from "@autoup/core/db";
import { NavShell } from "@/components/nav-shell";
import { JobStatusBadge, LogLevelBadge, PlatformBadge } from "@/components/status-badge";
import { useWorkspaceSession } from "@/components/workspace-context";
import {
  formatSlotDate,
  getJobRowActions,
  getPlatformLabel,
  getSafeExternalUrl,
  getSetupReadiness,
  isAbortError,
  parseApiError,
  withWorkspaceParam,
  type ConnectionDto,
  type JobDto,
} from "@/lib/ui-helpers";

type FilterTab = "ALL" | "QUEUED" | "PUBLISHED" | "RETRY" | "NEEDS_ACTION" | "FAILED";

const FILTER_TABS: readonly FilterTab[] = [
  "ALL",
  "QUEUED",
  "PUBLISHED",
  "RETRY",
  "NEEDS_ACTION",
  "FAILED",
];

function matchesFilter(status: PublishJobStatus, tab: FilterTab): boolean {
  if (tab === "ALL") return true;
  if (tab === "QUEUED") return status === "QUEUED" || status === "RUNNING";
  return status === tab;
}

export default function DashboardPage() {
  const session = useWorkspaceSession();
  const [jobs, setJobs] = useState<JobDto[]>([]);
  const [connections, setConnections] = useState<ConnectionDto[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [filter, setFilter] = useState<FilterTab>("ALL");
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});
  const activeWorkspaceIdRef = useRef<string | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);

  activeWorkspaceIdRef.current = session.activeWorkspaceId;

  const loadWorkspaceData = useCallback(async (workspaceId: string, externalSignal?: AbortSignal) => {
    if (loadAbortRef.current && loadAbortRef.current.signal !== externalSignal) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
    const ownedController = externalSignal ? null : new AbortController();
    const activeSignal = externalSignal ?? ownedController!.signal;
    if (ownedController) {
      loadAbortRef.current = ownedController;
    }

    setLoadingData(true);
    try {
      const [jobsRes, connsRes] = await Promise.all([
        fetch(`/api/jobs?workspaceId=${encodeURIComponent(workspaceId)}`, {
          credentials: "same-origin",
          signal: activeSignal,
        }),
        fetch(`/api/connections?workspaceId=${encodeURIComponent(workspaceId)}`, {
          credentials: "same-origin",
          signal: activeSignal,
        }),
      ]);
      const jobsJson: unknown = await jobsRes.json().catch(() => null);
      const connsJson: unknown = await connsRes.json().catch(() => null);

      if (activeSignal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }

      if (!jobsRes.ok) {
        throw new Error(parseApiError(jobsJson, "Failed to load queue jobs"));
      }
      if (!connsRes.ok) {
        throw new Error(parseApiError(connsJson, "Failed to load platform connections"));
      }

      setJobs(
        jobsJson && typeof jobsJson === "object" && "jobs" in jobsJson
          ? ((jobsJson as { jobs: JobDto[] }).jobs ?? [])
          : []
      );
      setConnections(
        connsJson && typeof connsJson === "object" && "connections" in connsJson
          ? ((connsJson as { connections: ConnectionDto[] }).connections ?? [])
          : []
      );
    } catch (err) {
      if (isAbortError(err) || activeSignal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to load dashboard data",
      });
    } finally {
      if (ownedController && loadAbortRef.current === ownedController) {
        loadAbortRef.current = null;
      }
      if (!activeSignal.aborted && activeWorkspaceIdRef.current === workspaceId) {
        setLoadingData(false);
      }
    }
  }, []);

  useEffect(() => {
    setJobs([]);
    setConnections([]);
    setNotice(null);
    setExpandedLogIds({});
    setActionBusy(null);

    if (!session.activeWorkspaceId) {
      setLoadingData(false);
      return;
    }

    const controller = new AbortController();
    void loadWorkspaceData(session.activeWorkspaceId, controller.signal);

    return () => {
      controller.abort();
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [session.activeWorkspaceId, loadWorkspaceData]);

  const needsActionConnections = useMemo(
    () => connections.filter((c) => c.status === "NEEDS_ACTION"),
    [connections]
  );
  const connectionMap = useMemo(
    () => new Map(connections.map((c) => [c.id, c])),
    [connections]
  );
  const readiness = useMemo(() => getSetupReadiness(connections), [connections]);

  const counts = useMemo(() => {
    let queued = 0;
    let published = 0;
    let needsAction = 0;
    let retry = 0;
    let failed = 0;

    for (const job of jobs) {
      if (job.status === "QUEUED" || job.status === "RUNNING") queued += 1;
      if (job.status === "PUBLISHED") published += 1;
      if (job.status === "RETRY") retry += 1;
      if (job.status === "NEEDS_ACTION") needsAction += 1;
      if (job.status === "FAILED") failed += 1;
    }
    return { queued, published, retry, needsAction, failed };
  }, [jobs]);

  const filteredJobs = useMemo(
    () => jobs.filter((job) => matchesFilter(job.status, filter)),
    [jobs, filter]
  );

  async function handleRunNow(jobId?: string) {
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    setActionBusy(jobId ? `run-${jobId}` : "run-next");
    setNotice(null);
    try {
      const response = await fetch("/api/jobs/run-now", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          ...(jobId ? { jobId } : {}),
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      if (!response.ok) {
        throw new Error(parseApiError(data, "No pending job available to run now"));
      }
      setNotice({
        kind: "ok",
        text: "Job queued for immediate pickup by the background worker.",
      });
      await loadWorkspaceData(workspaceId);
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to trigger job",
      });
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setActionBusy(null);
      }
    }
  }

  async function handleRetry(jobId: string, reconnect: boolean) {
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    setActionBusy(`retry-${jobId}`);
    setNotice(null);
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reconnect }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      if (!response.ok) {
        throw new Error(parseApiError(data, "Failed to retry job"));
      }
      setNotice({
        kind: "ok",
        text: reconnect
          ? "Connection marked active and job re-queued."
          : "Job re-queued for dispatch.",
      });
      await loadWorkspaceData(workspaceId);
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to retry job",
      });
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setActionBusy(null);
      }
    }
  }

  function toggleLogs(jobId: string) {
    setExpandedLogIds((prev) => ({ ...prev, [jobId]: !prev[jobId] }));
  }

  return (
    <NavShell
      activePath="/dashboard"
      workspaces={session.workspaces}
      activeWorkspaceId={session.activeWorkspaceId}
      onSelectWorkspace={session.selectWorkspace}
      onCreateWorkspace={session.createWorkspace}
      onLogout={session.logout}
      userEmail={session.user?.email}
      sponsorUrl={session.sponsorUrl}
    >
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
                {session.activeWorkspace?.name ?? "Queue Dashboard"}
              </h1>
              {session.activeWorkspace ? (
                <>
                  <span className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                    {session.activeWorkspace.timezone}
                  </span>
                  <a
                    href={withWorkspaceParam("/settings", session.activeWorkspaceId)}
                    title="Toggle Dry-Run or Live Publishing in Settings"
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors ${
                      session.activeWorkspace.dryRun
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                    }`}
                  >
                    {session.activeWorkspace.dryRun ? "DRY RUN" : "LIVE"}
                  </a>
                </>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Monitor scheduled slots, worker execution logs, and retry failed dispatches.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (session.activeWorkspaceId) void loadWorkspaceData(session.activeWorkspaceId);
              }}
              disabled={!session.activeWorkspaceId || loadingData}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingData ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRunNow()}
              disabled={!session.activeWorkspaceId || actionBusy === "run-next"}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{actionBusy === "run-next" ? "Triggering..." : "Run Next Now"}</span>
            </button>
          </div>
        </div>

        {session.error ? (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {session.error}
          </div>
        ) : null}

        {needsActionConnections.length > 0 ? (
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <div className="text-xs text-amber-100">
                <p className="font-medium">
                  {needsActionConnections.length === 1
                    ? `${getPlatformLabel(needsActionConnections[0].platform)} needs reconnection`
                    : `${needsActionConnections.length} platform connections need attention`}
                </p>
                <p className="mt-0.5 text-amber-200/80">
                  {needsActionConnections
                    .map((c) => `${getPlatformLabel(c.platform)}: ${c.lastError ?? "Token expired or revoked"}`)
                    .join(" · ")}
                </p>
              </div>
            </div>
            <a
              href={withWorkspaceParam("/connections", session.activeWorkspaceId)}
              className="inline-flex shrink-0 items-center justify-center rounded-md border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/25"
            >
              Fix in Connections
            </a>
          </div>
        ) : null}

        {notice ? (
          <div
            role="status"
            className={`rounded-md border px-3.5 py-2.5 text-xs ${
              notice.kind === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {notice.text}
          </div>
        ) : null}

        {!loadingData && session.activeWorkspaceId && (!readiness.readyToImport || jobs.length === 0) ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  Quickstart · BYOK $0 Setup
                </p>
                <h2 className="mt-0.5 text-sm font-semibold text-zinc-100">
                  Start auto-posting in 3 steps
                </h2>
              </div>
              <a
                href={withWorkspaceParam(
                  !readiness.hasDrive
                    ? "/connections?setup=gdrive"
                    : !readiness.hasPublisher
                      ? "/connections?setup=youtube"
                      : "/import",
                  session.activeWorkspaceId
                )}
                className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
              >
                <span>
                  {!readiness.hasDrive
                    ? "Step 1: Connect Drive"
                    : !readiness.hasPublisher
                      ? "Step 2: Connect Social"
                      : "Step 3: Import Videos"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              <a
                href={withWorkspaceParam("/connections?setup=gdrive", session.activeWorkspaceId)}
                className="flex items-center gap-2 rounded-md border border-zinc-800/90 bg-zinc-950/60 px-3 py-2 text-xs transition-colors hover:border-zinc-700"
              >
                {readiness.hasDrive ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
                )}
                <span className={readiness.hasDrive ? "text-zinc-200" : "text-zinc-400"}>
                  1. Connect Google Drive
                </span>
              </a>
              <a
                href={withWorkspaceParam("/connections?setup=youtube", session.activeWorkspaceId)}
                className="flex items-center gap-2 rounded-md border border-zinc-800/90 bg-zinc-950/60 px-3 py-2 text-xs transition-colors hover:border-zinc-700"
              >
                {readiness.hasPublisher ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
                )}
                <span className={readiness.hasPublisher ? "text-zinc-200" : "text-zinc-400"}>
                  2. Connect YT / IG / FB
                </span>
              </a>
              <a
                href={withWorkspaceParam("/import", session.activeWorkspaceId)}
                className="flex items-center gap-2 rounded-md border border-zinc-800/90 bg-zinc-950/60 px-3 py-2 text-xs transition-colors hover:border-zinc-700"
              >
                {jobs.length > 0 ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
                )}
                <span className={jobs.length > 0 ? "text-zinc-200" : "text-zinc-400"}>
                  3. Import &amp; Queue Batch
                </span>
              </a>
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">Queued</p>
            <p className="mt-2 font-mono text-2xl font-semibold text-zinc-100">
              {counts.queued + counts.retry}
            </p>
            <p className="mt-1 text-[11px] text-zinc-500">{counts.retry} waiting retry</p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              Published
            </p>
            <p className="mt-2 font-mono text-2xl font-semibold text-emerald-400">
              {counts.published}
            </p>
            <p className="mt-1 text-[11px] text-zinc-500">Dispatched cleanly</p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">
              Needs Action
            </p>
            <p
              className={`mt-2 font-mono text-2xl font-semibold ${
                counts.needsAction + counts.failed > 0 ? "text-amber-300" : "text-zinc-100"
              }`}
            >
              {counts.needsAction + counts.failed}
            </p>
            <p className="mt-1 text-[11px] text-zinc-500">
              {counts.failed} failed · {counts.needsAction} auth paused
            </p>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
            <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500">Mode</p>
            <div className="mt-2">
              {session.activeWorkspace?.dryRun ? (
                <span className="inline-flex items-center rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-sm font-semibold text-amber-300">
                  DRY RUN
                </span>
              ) : (
                <span className="inline-flex items-center rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 font-mono text-sm font-semibold text-emerald-300">
                  LIVE
                </span>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-500">
              <a
                href={withWorkspaceParam("/settings", session.activeWorkspaceId)}
                className="underline decoration-zinc-700 underline-offset-2 hover:text-zinc-300"
              >
                Toggle in Settings
              </a>
            </p>
          </div>
        </div>

        <section className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/30">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
            <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Filter jobs">
              {FILTER_TABS.map((tab) => {
                const count =
                  tab === "ALL"
                    ? jobs.length
                    : tab === "QUEUED"
                      ? counts.queued
                      : tab === "PUBLISHED"
                        ? counts.published
                        : tab === "RETRY"
                          ? counts.retry
                          : tab === "NEEDS_ACTION"
                            ? counts.needsAction
                            : counts.failed;
                const active = filter === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(tab)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                      active
                        ? "border-zinc-700 bg-zinc-800 text-zinc-100"
                        : "border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                    }`}
                  >
                    <span>{tab}</span>
                    <span className="text-zinc-500">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {session.loading || loadingData ? (
            <div className="px-6 py-12 text-center text-xs text-zinc-500">Loading queue...</div>
          ) : filteredJobs.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-zinc-300">No jobs in this view</p>
              <p className="mt-1 text-xs text-zinc-500">
                Scan a Google Drive folder to populate your publishing queue.
              </p>
              <a
                href={withWorkspaceParam("/import", session.activeWorkspaceId)}
                className="mt-4 inline-flex items-center rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
              >
                Import from Google Drive
              </a>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-xs">
                <thead className="border-b border-zinc-800 bg-zinc-950/60 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Slot</th>
                    <th className="px-4 py-2.5 font-medium">Platform</th>
                    <th className="px-4 py-2.5 font-medium">Video</th>
                    <th className="px-4 py-2.5 font-medium">Caption / Title</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {filteredJobs.map((job) => {
                    const expanded = Boolean(expandedLogIds[job.id]);
                    const permalink = getSafeExternalUrl(job.publishedPermalink);
                    const conn = connectionMap.get(job.connectionId);
                    const { canRetry, showReconnect, canRunNow } = getJobRowActions(
                      job.status,
                      conn?.status
                    );
                    const previewText =
                      job.platform === "youtube"
                        ? job.resolvedTitle || job.resolvedCaption || "—"
                        : job.resolvedCaption || job.resolvedTitle || "—";

                    return (
                      <Fragment key={job.id}>
                        <tr className="hover:bg-zinc-900/50">
                          <td className="whitespace-nowrap px-4 py-3 align-top">
                            <div className="font-mono text-zinc-200">
                              {formatSlotDate(job.scheduledAt, session.activeWorkspace?.timezone)}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                              {job.slotKey}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 align-top">
                            <PlatformBadge platform={job.platform} />
                          </td>
                          <td className="max-w-[180px] px-4 py-3 align-top">
                            <div
                              className="truncate font-mono text-[11px] text-zinc-200"
                              title={job.filename}
                            >
                              {job.filename}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
                              attempts {job.attempts}/{job.maxAttempts}
                            </div>
                          </td>
                          <td className="max-w-[260px] px-4 py-3 align-top">
                            <p className="line-clamp-2 text-zinc-300" title={previewText}>
                              {previewText}
                            </p>
                            {job.lastErrorMessage ? (
                              <p className="mt-1 line-clamp-1 font-mono text-[10px] text-rose-400">
                                {job.lastErrorCode ? `[${job.lastErrorCode}] ` : ""}
                                {job.lastErrorMessage}
                              </p>
                            ) : null}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 align-top">
                            <JobStatusBadge status={job.status} />
                            {permalink ? (
                              <a
                                href={permalink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="mt-1.5 flex items-center gap-1 font-mono text-[10px] text-emerald-400 hover:underline"
                              >
                                <span>Permalink</span>
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            ) : null}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right align-top">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {canRunNow ? (
                                <button
                                  type="button"
                                  disabled={actionBusy === `run-${job.id}`}
                                  onClick={() => void handleRunNow(job.id)}
                                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                                >
                                  <Play className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>Run</span>
                                </button>
                              ) : null}
                              {canRetry ? (
                                <button
                                  type="button"
                                  disabled={actionBusy === `retry-${job.id}`}
                                  onClick={() => void handleRetry(job.id, false)}
                                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[10px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>Retry</span>
                                </button>
                              ) : null}
                              {showReconnect ? (
                                <button
                                  type="button"
                                  disabled={actionBusy === `retry-${job.id}`}
                                  onClick={() => void handleRetry(job.id, true)}
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 font-mono text-[10px] text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                                >
                                  <span>Reconnect &amp; Retry</span>
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => toggleLogs(job.id)}
                                aria-expanded={expanded}
                                className="inline-flex items-center gap-1 rounded border border-zinc-800 px-2 py-1 font-mono text-[10px] text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                              >
                                {expanded ? (
                                  <ChevronDown className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" aria-hidden="true" />
                                )}
                                <span>Logs ({job.logs?.length ?? 0})</span>
                              </button>
                            </div>
                          </td>
                        </tr>

                        {expanded ? (
                          <tr className="bg-zinc-950/70">
                            <td colSpan={6} className="px-4 py-3">
                              {job.logs && job.logs.length > 0 ? (
                                <div className="space-y-1.5 rounded-md border border-zinc-800 bg-zinc-950 p-3">
                                  {job.logs.map((log) => (
                                    <div
                                      key={log.id}
                                      className="flex flex-wrap items-start gap-2 font-mono text-[11px]"
                                    >
                                      <span className="text-zinc-500">
                                        {formatSlotDate(
                                          log.createdAt,
                                          session.activeWorkspace?.timezone
                                        )}
                                      </span>
                                      <LogLevelBadge level={log.level} />
                                      <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                                        {log.step}
                                      </span>
                                      <span className="min-w-0 flex-1 break-words text-zinc-200">
                                        {log.message}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <p className="font-mono text-[11px] text-zinc-500">
                                  No publish_logs recorded yet for this job.
                                </p>
                              )}
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </NavShell>
  );
}
