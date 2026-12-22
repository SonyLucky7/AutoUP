"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, FolderSearch, ListPlus, Sparkles } from "lucide-react";
import type { PublishPlatform } from "@autoup/core/db";
import { NavShell } from "@/components/nav-shell";
import { PlatformBadge } from "@/components/status-badge";
import { useWorkspaceSession } from "@/components/workspace-context";
import {
  evaluateCaptionStatus,
  formatBytes,
  formatSlotDate,
  isAbortError,
  parseApiError,
  parseImportCommitResponse,
  PUBLISH_PLATFORM_OPTIONS,
  withWorkspaceParam,
  type ConnectionDto,
  type DrivePreviewFile,
  type DriveScanResponse,
  type ImportCommitResponse,
  type ScheduleRuleDto,
} from "@/lib/ui-helpers";

interface RowDraft {
  selected: boolean;
  overrides: Partial<
    Record<
      PublishPlatform,
      {
        title: string;
        caption: string;
        tagsCsv: string;
      }
    >
  >;
}

const DEFAULT_RULE_LIMITS = {
  maxHashtags: 5,
  lowercaseTagsOnly: true,
};

export default function ImportPage() {
  const session = useWorkspaceSession();
  const [rule, setRule] = useState<ScheduleRuleDto | null>(null);
  const [connections, setConnections] = useState<ConnectionDto[]>([]);
  const [folderUrlOrId, setFolderUrlOrId] = useState("");
  const [category, setCategory] = useState("");
  const [platforms, setPlatforms] = useState<PublishPlatform[]>(["instagram", "youtube"]);
  const [scanning, setScanning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [scanResult, setScanResult] = useState<DriveScanResponse | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [activeEditPlatform, setActiveEditPlatform] = useState<PublishPlatform>("instagram");
  const [error, setError] = useState<string | null>(null);
  const [commitSummary, setCommitSummary] = useState<ImportCommitResponse | null>(null);
  const activeWorkspaceIdRef = useRef<string | null>(null);
  const metaAbortRef = useRef<AbortController | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  activeWorkspaceIdRef.current = session.activeWorkspaceId;

  const loadMeta = useCallback(async (workspaceId: string, signal: AbortSignal) => {
    try {
      const [rulesRes, connsRes] = await Promise.all([
        fetch(`/api/rules?workspaceId=${encodeURIComponent(workspaceId)}`, {
          credentials: "same-origin",
          signal,
        }),
        fetch(`/api/connections?workspaceId=${encodeURIComponent(workspaceId)}`, {
          credentials: "same-origin",
          signal,
        }),
      ]);

      if (signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }

      if (rulesRes.ok) {
        const rulesData: unknown = await rulesRes.json().catch(() => null);
        if (
          !signal.aborted &&
          activeWorkspaceIdRef.current === workspaceId &&
          rulesData &&
          typeof rulesData === "object" &&
          "rule" in rulesData
        ) {
          const loadedRule = (rulesData as { rule: ScheduleRuleDto }).rule;
          setRule(loadedRule);
          if (Array.isArray(loadedRule.platformsJson) && loadedRule.platformsJson.length > 0) {
            setPlatforms(loadedRule.platformsJson);
            setActiveEditPlatform(loadedRule.platformsJson[0]);
          }
        }
      }

      if (connsRes.ok) {
        const connsData: unknown = await connsRes.json().catch(() => null);
        if (
          !signal.aborted &&
          activeWorkspaceIdRef.current === workspaceId &&
          connsData &&
          typeof connsData === "object" &&
          "connections" in connsData
        ) {
          setConnections((connsData as { connections: ConnectionDto[] }).connections ?? []);
        }
      }
    } catch (err) {
      if (isAbortError(err)) return;
      // Non-fatal metadata load; defaults remain active.
    }
  }, []);

  useEffect(() => {
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setRule(null);
    setConnections([]);
    setPlatforms(["instagram", "youtube"]);
    setActiveEditPlatform("instagram");
    setScanResult(null);
    setDrafts({});
    setCommitSummary(null);
    setError(null);
    setScanning(false);
    setCommitting(false);

    if (!session.activeWorkspaceId) {
      return;
    }

    const controller = new AbortController();
    metaAbortRef.current = controller;
    void loadMeta(session.activeWorkspaceId, controller.signal);

    return () => {
      controller.abort();
      if (metaAbortRef.current === controller) {
        metaAbortRef.current = null;
      }
      scanAbortRef.current?.abort();
    };
  }, [session.activeWorkspaceId, loadMeta]);

  const gdriveConnection = useMemo(
    () => connections.find((c) => c.platform === "gdrive"),
    [connections]
  );

  const maxHashtags = rule?.maxHashtags ?? DEFAULT_RULE_LIMITS.maxHashtags;
  const lowercaseTagsOnly = rule?.lowercaseTagsOnly ?? DEFAULT_RULE_LIMITS.lowercaseTagsOnly;

  function togglePlatform(platform: PublishPlatform) {
    setPlatforms((prev) => {
      if (prev.includes(platform)) {
        return prev.length > 1 ? prev.filter((p) => p !== platform) : prev;
      }
      return [...prev, platform];
    });
  }

  async function handleScan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    if (!folderUrlOrId.trim()) {
      setError("Paste a Google Drive folder URL or folder ID.");
      return;
    }
    if (platforms.length === 0) {
      setError("Select at least one target platform.");
      return;
    }

    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setScanning(true);
    setError(null);
    setCommitSummary(null);

    try {
      const response = await fetch("/api/import/gdrive", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          workspaceId,
          folderUrlOrId: folderUrlOrId.trim(),
          platforms,
          category: category.trim() || undefined,
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted || activeWorkspaceIdRef.current !== workspaceId) return;
      if (!response.ok || !data || typeof data !== "object" || !("files" in data)) {
        throw new Error(parseApiError(data, "Failed to scan Google Drive folder"));
      }

      const scanned = data as DriveScanResponse;
      setScanResult(scanned);
      if (scanned.platforms.length > 0 && !scanned.platforms.includes(activeEditPlatform)) {
        setActiveEditPlatform(scanned.platforms[0]);
      }

      const nextDrafts: Record<string, RowDraft> = {};
      for (const file of scanned.files) {
        const overrides: RowDraft["overrides"] = {};
        for (const p of scanned.platforms) {
          const seo = file.seo[p];
          overrides[p] = {
            title: seo?.title ?? file.filename,
            caption: seo?.caption ?? "",
            tagsCsv: seo?.tags?.join(",") ?? "",
          };
        }
        nextDrafts[file.sourceKey] = {
          selected: true,
          overrides,
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to scan Google Drive folder");
      setScanResult(null);
      setDrafts({});
    } finally {
      if (!controller.signal.aborted && activeWorkspaceIdRef.current === workspaceId) {
        setScanning(false);
      }
    }
  }

  function updateDraftField(
    sourceKey: string,
    platform: PublishPlatform,
    field: "title" | "caption" | "tagsCsv",
    value: string
  ) {
    setDrafts((prev) => {
      const current = prev[sourceKey];
      if (!current) return prev;
      const existingPlatform = current.overrides[platform] ?? {
        title: "",
        caption: "",
        tagsCsv: "",
      };
      return {
        ...prev,
        [sourceKey]: {
          ...current,
          overrides: {
            ...current.overrides,
            [platform]: {
              ...existingPlatform,
              [field]: value,
            },
          },
        },
      };
    });
  }

  function setRowSelected(sourceKey: string, selected: boolean) {
    setDrafts((prev) => {
      const current = prev[sourceKey];
      if (!current) return prev;
      return { ...prev, [sourceKey]: { ...current, selected } };
    });
  }

  function setAllSelected(selected: boolean) {
    setDrafts((prev) => {
      const next: Record<string, RowDraft> = {};
      for (const [key, draft] of Object.entries(prev)) {
        next[key] = { ...draft, selected };
      }
      return next;
    });
  }

  const validationStats = useMemo(() => {
    if (!scanResult) return { selectedFiles: [] as DrivePreviewFile[], invalidCount: 0 };
    const selectedFiles: DrivePreviewFile[] = [];
    let invalidCount = 0;

    for (const file of scanResult.files) {
      const draft = drafts[file.sourceKey];
      if (!draft?.selected) continue;
      selectedFiles.push(file);

      let rowHasError = false;
      for (const p of scanResult.platforms) {
        const override = draft.overrides[p];
        const evaluation = evaluateCaptionStatus({
          platform: p,
          caption: override?.caption ?? "",
          title: p === "youtube" ? override?.title ?? "" : undefined,
          maxHashtags,
          lowercaseTagsOnly,
        });
        if (!evaluation.valid) {
          rowHasError = true;
        }
      }
      if (rowHasError) invalidCount += 1;
    }

    return { selectedFiles, invalidCount };
  }, [scanResult, drafts, maxHashtags, lowercaseTagsOnly]);

  async function handleCommit() {
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId || !scanResult) return;
    if (validationStats.selectedFiles.length === 0) {
      setError("Select at least one video to queue.");
      return;
    }
    if (validationStats.invalidCount > 0) {
      setError("Fix highlighted SEO/hashtag validation errors before queueing.");
      return;
    }

    setCommitting(true);
    setError(null);
    setCommitSummary(null);

    try {
      const items = validationStats.selectedFiles.map((file) => {
        const draft = drafts[file.sourceKey];
        const overrides: Record<string, { caption: string; title: string; tags: string[] }> = {};
        for (const p of scanResult.platforms) {
          const entry = draft?.overrides[p];
          if (!entry) continue;
          overrides[p] = {
            title: entry.title,
            caption: entry.caption,
            tags: entry.tagsCsv
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
          };
        }

        // Only lock explicit slotKey/scheduledAt when every target platform shares the exact same slot.
        const slotList = scanResult.platforms
          .map((p) => file.slots[p])
          .filter((s): s is { slotKey: string; scheduledAt: string } => Boolean(s));
        const sharedSlot =
          slotList.length === scanResult.platforms.length &&
          slotList.every((s) => s.slotKey === slotList[0].slotKey)
            ? slotList[0]
            : undefined;

        return {
          sourceKey: file.sourceKey,
          filename: file.filename,
          bytesSize: file.bytesSize,
          mimeType: file.mimeType,
          category: category.trim() || undefined,
          ...(sharedSlot
            ? { slotKey: sharedSlot.slotKey, scheduledAt: sharedSlot.scheduledAt }
            : {}),
          overrides,
        };
      });

      const response = await fetch("/api/import/commit", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          platforms: scanResult.platforms,
          items,
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      if (!response.ok) {
        throw new Error(parseApiError(data, "Failed to queue selected videos"));
      }
      const summary = parseImportCommitResponse(data);
      if (!summary) {
        throw new Error("Unexpected response format from import commit");
      }
      setCommitSummary(summary);
      setScanResult(null);
      setDrafts({});
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setError(err instanceof Error ? err.message : "Failed to queue selected videos");
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setCommitting(false);
      }
    }
  }

  return (
    <NavShell
      activePath="/import"
      workspaces={session.workspaces}
      activeWorkspaceId={session.activeWorkspaceId}
      onSelectWorkspace={session.selectWorkspace}
      onCreateWorkspace={session.createWorkspace}
      onLogout={session.logout}
      userEmail={session.user?.email}
      sponsorUrl={session.sponsorUrl}
    >
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
              <span>$0 GOOGLE DRIVE STORAGE</span>
            </div>
            <h1 className="mt-2 text-xl font-semibold tracking-tight text-zinc-100">
              Google Drive Bulk Importer &amp; Viral SEO Studio
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Scan a Google Drive folder of .mp4 clips, preview sequential slots, validate SEO
              rules inline, and queue directly to Turso / libSQL.
            </p>
          </div>
          <div className="font-mono text-[11px] text-zinc-400">
            IG rule: {maxHashtags}/{maxHashtags}{" "}
            {lowercaseTagsOnly ? "lowercase tags" : "tags"}
          </div>
        </div>

        {gdriveConnection?.status !== "CONNECTED" ? (
          <div className="flex flex-col justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-100 sm:flex-row sm:items-center">
            <span>
              Connect Google Drive first (Service Account JSON or OAuth) before scanning folders.
            </span>
            <a
              href={withWorkspaceParam("/connections?setup=gdrive", session.activeWorkspaceId)}
              className="inline-flex shrink-0 items-center justify-center rounded-md border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 font-medium text-amber-100 hover:bg-amber-500/25"
            >
              Connect Google Drive
            </a>
          </div>
        ) : null}

        <form
          onSubmit={handleScan}
          className="space-y-4 rounded-lg border border-zinc-800 bg-zinc-900/40 p-5"
        >
          <div className="grid gap-4 md:grid-cols-[1.6fr_0.9fr]">
            <div>
              <label htmlFor="drive-folder" className="block text-xs font-medium text-zinc-300">
                Google Drive Folder URL or ID
              </label>
              <input
                id="drive-folder"
                type="text"
                value={folderUrlOrId}
                onChange={(e) => setFolderUrlOrId(e.target.value)}
                placeholder="https://drive.google.com/drive/folders/1AbCdEfGhIjKl..."
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
              />
            </div>

            <div>
              <label htmlFor="drive-category" className="block text-xs font-medium text-zinc-300">
                Niche Category <span className="text-zinc-500">(optional)</span>
              </label>
              <input
                id="drive-category"
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="e.g. tech, fitness, finance"
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
              />
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 pt-1 sm:flex-row sm:items-center">
            <fieldset className="flex flex-wrap items-center gap-2">
              <legend className="sr-only">Target platforms</legend>
              <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Targets:
              </span>
              {PUBLISH_PLATFORM_OPTIONS.map((option) => {
                const checked = platforms.includes(option.id);
                return (
                  <label
                    key={option.id}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                      checked
                        ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePlatform(option.id)}
                      className="h-3.5 w-3.5 accent-zinc-100"
                    />
                    <span>{option.label}</span>
                  </label>
                );
              })}
            </fieldset>

            <button
              type="submit"
              disabled={scanning || !session.activeWorkspaceId}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-zinc-100 px-4 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
            >
              <FolderSearch className="h-4 w-4" aria-hidden="true" />
              <span>{scanning ? "Scanning Drive..." : "Scan Drive Folder"}</span>
            </button>
          </div>
        </form>

        {error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}

        {commitSummary ? (
          <div
            role="status"
            className="flex flex-col justify-between gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100 sm:flex-row sm:items-center"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
              <span>
                Queued <strong>{commitSummary.jobsCreated}</strong> jobs across{" "}
                <strong>{commitSummary.assetsCreated}</strong> videos (
                {commitSummary.skippedDuplicates} duplicate slots skipped).
              </span>
            </div>
            <a
              href={withWorkspaceParam("/dashboard", session.activeWorkspaceId)}
              className="inline-flex shrink-0 items-center justify-center rounded-md border border-emerald-400/50 bg-emerald-500/15 px-3 py-1.5 font-medium text-emerald-100 hover:bg-emerald-500/25"
            >
              Open Queue
            </a>
          </div>
        ) : null}

        {scanResult ? (
          <section className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/30">
            <div className="flex flex-col justify-between gap-3 border-b border-zinc-800 px-4 py-3 lg:flex-row lg:items-center">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1" role="tablist" aria-label="Edit platform">
                  {scanResult.platforms.map((p) => {
                    const active = activeEditPlatform === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveEditPlatform(p)}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                          active
                            ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                            : "border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                        }`}
                      >
                        <PlatformBadge platform={p} />
                        <span className="capitalize">{p}</span>
                      </button>
                    );
                  })}
                </div>

                <span className="h-4 w-px bg-zinc-800" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setAllSelected(true)}
                  className="font-mono text-[11px] text-zinc-400 hover:text-zinc-100"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setAllSelected(false)}
                  className="font-mono text-[11px] text-zinc-400 hover:text-zinc-100"
                >
                  Clear
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="font-mono text-[11px] text-zinc-400">
                  <span>{validationStats.selectedFiles.length} selected</span>
                  {validationStats.invalidCount > 0 ? (
                    <span className="ml-2 text-rose-400">
                      {validationStats.invalidCount} with SEO errors
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCommit()}
                  disabled={
                    committing ||
                    validationStats.selectedFiles.length === 0 ||
                    validationStats.invalidCount > 0
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
                >
                  <ListPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{committing ? "Queueing..." : "Queue Selected"}</span>
                </button>
              </div>
            </div>

            {scanResult.files.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-zinc-500">
                No .mp4 video files found in folder <span className="font-mono">{scanResult.folderId}</span>.
              </div>
            ) : (
              <div className="divide-y divide-zinc-800">
                {scanResult.files.map((file) => {
                  const draft = drafts[file.sourceKey];
                  const override = draft?.overrides[activeEditPlatform] ?? {
                    title: file.filename,
                    caption: "",
                    tagsCsv: "",
                  };
                  const slot = file.slots[activeEditPlatform];
                  const status = evaluateCaptionStatus({
                    platform: activeEditPlatform,
                    caption: override.caption,
                    title: activeEditPlatform === "youtube" ? override.title : undefined,
                    maxHashtags,
                    lowercaseTagsOnly,
                  });

                  const otherErrors = scanResult.platforms
                    .filter((p) => p !== activeEditPlatform)
                    .map((p) => {
                      const entry = draft?.overrides[p];
                      const check = evaluateCaptionStatus({
                        platform: p,
                        caption: entry?.caption ?? "",
                        title: p === "youtube" ? entry?.title ?? "" : undefined,
                        maxHashtags,
                        lowercaseTagsOnly,
                      });
                      return check.valid ? null : `${p}: ${check.badgeText}`;
                    })
                    .filter((msg): msg is string => Boolean(msg));

                  return (
                    <div
                      key={file.sourceKey}
                      className={`grid gap-4 p-4 lg:grid-cols-[240px_1fr] ${
                        draft?.selected ? "bg-transparent" : "opacity-55"
                      }`}
                    >
                      <div className="space-y-2">
                        <label className="flex cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={Boolean(draft?.selected)}
                            onChange={(e) => setRowSelected(file.sourceKey, e.target.checked)}
                            className="mt-0.5 h-3.5 w-3.5 accent-zinc-100"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-500">
                              <span>#{file.orderIndex + 1}</span>
                              <span>{formatBytes(file.bytesSize)}</span>
                            </div>
                            <p
                              className="truncate font-mono text-xs font-medium text-zinc-100"
                              title={file.filename}
                            >
                              {file.filename}
                            </p>
                          </div>
                        </label>

                        <div className="ml-6 space-y-1">
                          <div className="rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-300">
                            {slot
                              ? `${slot.slotKey} · ${formatSlotDate(slot.scheduledAt, scanResult.timezone)}`
                              : "Auto slot"}
                          </div>
                          <p
                            className="truncate font-mono text-[10px] text-zinc-500"
                            title={file.sourceKey}
                          >
                            id: {file.sourceKey}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <PlatformBadge platform={activeEditPlatform} />
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                              status.valid
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                            }`}
                          >
                            {status.badgeText}
                          </span>
                          {activeEditPlatform === "youtube" && status.titleBadgeText ? (
                            <span
                              className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                                status.titleValid
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                  : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                              }`}
                            >
                              {status.titleBadgeText}
                            </span>
                          ) : null}
                          {otherErrors.length > 0 ? (
                            <span className="font-mono text-[10px] text-amber-300">
                              Other tabs: {otherErrors.join(", ")}
                            </span>
                          ) : null}
                        </div>

                        {activeEditPlatform === "youtube" ? (
                          <div>
                            <label
                              htmlFor={`title-${file.sourceKey}`}
                              className="sr-only"
                            >
                              YouTube title for {file.filename}
                            </label>
                            <input
                              id={`title-${file.sourceKey}`}
                              type="text"
                              value={override.title}
                              onChange={(e) =>
                                updateDraftField(
                                  file.sourceKey,
                                  activeEditPlatform,
                                  "title",
                                  e.target.value
                                )
                              }
                              placeholder="YouTube Shorts title (max 100 chars)"
                              className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-zinc-600"
                            />
                          </div>
                        ) : null}

                        <div>
                          <label
                            htmlFor={`caption-${file.sourceKey}-${activeEditPlatform}`}
                            className="sr-only"
                          >
                            Caption for {file.filename}
                          </label>
                          <textarea
                            id={`caption-${file.sourceKey}-${activeEditPlatform}`}
                            rows={3}
                            value={override.caption}
                            onChange={(e) =>
                              updateDraftField(
                                file.sourceKey,
                                activeEditPlatform,
                                "caption",
                                e.target.value
                              )
                            }
                            placeholder={
                              activeEditPlatform === "instagram"
                                ? "Hook caption + exact lowercase hashtags..."
                                : "Video description and hashtags..."
                            }
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs leading-5 text-zinc-100 outline-none focus:border-zinc-600"
                          />
                        </div>

                        <div className="flex items-center gap-2">
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
                          <input
                            type="text"
                            value={override.tagsCsv}
                            onChange={(e) =>
                              updateDraftField(
                                file.sourceKey,
                                activeEditPlatform,
                                "tagsCsv",
                                e.target.value
                              )
                            }
                            aria-label={`Tags CSV for ${file.filename}`}
                            placeholder="tag1,tag2,tag3"
                            className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300 outline-none focus:border-zinc-600"
                          />
                        </div>

                        {status.error ? (
                          <p className="font-mono text-[11px] text-rose-400">{status.error}</p>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </NavShell>
  );
}
