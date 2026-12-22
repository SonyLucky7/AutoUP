"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Lock } from "lucide-react";
import { ConnectionCard, type ConnectionCardConfig } from "@/components/connection-card";
import { NavShell } from "@/components/nav-shell";
import { useWorkspaceSession } from "@/components/workspace-context";
import { isAbortError, parseApiError, type ConnectionDto } from "@/lib/ui-helpers";

const CONNECTION_CARDS: readonly ConnectionCardConfig[] = [
  {
    platform: "gdrive",
    title: "Google Drive ($0 Video Storage)",
    description:
      "Read .mp4 batches directly from your own Google Drive folder using a Service Account or OAuth.",
    oauthProvider: "google",
    oauthLabel: "Connect Google Drive",
    supportsServiceAccount: true,
  },
  {
    platform: "youtube",
    title: "YouTube Shorts",
    description:
      "Upload vertical videos with native scheduled publish times, playlists, and Shorts titles.",
    oauthProvider: "google",
    oauthLabel: "Connect YouTube",
  },
  {
    platform: "instagram",
    title: "Instagram Reels",
    description:
      "Publish Reels via Meta Graph API with strict hashtag checks and resumable rupload fallback.",
    oauthProvider: "meta",
    oauthLabel: "Connect Instagram",
  },
  {
    platform: "facebook",
    title: "Facebook Page Reels",
    description: "Cross-post short-form videos to your connected Facebook Page.",
    oauthProvider: "meta",
    oauthLabel: "Connect Facebook",
  },
  {
    platform: "ai_llm",
    title: "Optional AI SEO Key (Gemini / OpenAI)",
    description:
      "Optionally generate hooks and captions with your own API key. Falls back to deterministic SEO when unset.",
  },
];

export default function ConnectionsPage() {
  const session = useWorkspaceSession();
  const [connections, setConnections] = useState<ConnectionDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthBanner, setOauthBanner] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null
  );
  const activeWorkspaceIdRef = useRef<string | null>(null);
  const prevWorkspaceIdRef = useRef<string | null>(null);

  activeWorkspaceIdRef.current = session.activeWorkspaceId;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("connected");
    const oauthError = params.get("error");
    if (connected) {
      setOauthBanner({
        kind: "ok",
        text: `Connected ${connected} via OAuth successfully.`,
      });
    } else if (oauthError) {
      setOauthBanner({
        kind: "error",
        text: `OAuth error: ${oauthError}`,
      });
    }
  }, []);

  const loadConnections = useCallback(async (workspaceId: string, signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/connections?workspaceId=${encodeURIComponent(workspaceId)}`, {
        credentials: "same-origin",
        signal,
      });
      const data: unknown = await response.json().catch(() => null);
      if (signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      if (!response.ok || !data || typeof data !== "object" || !("connections" in data)) {
        throw new Error(parseApiError(data, "Failed to load connections"));
      }
      setConnections((data as { connections: ConnectionDto[] }).connections ?? []);
    } catch (err) {
      if (isAbortError(err) || signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load connections");
    } finally {
      if (!signal.aborted && activeWorkspaceIdRef.current === workspaceId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const nextWorkspaceId = session.activeWorkspaceId;
    if (prevWorkspaceIdRef.current && nextWorkspaceId && prevWorkspaceIdRef.current !== nextWorkspaceId) {
      setOauthBanner(null);
    }
    prevWorkspaceIdRef.current = nextWorkspaceId;

    setConnections([]);
    setError(null);

    if (!nextWorkspaceId) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    void loadConnections(nextWorkspaceId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [session.activeWorkspaceId, loadConnections]);

  const byPlatform = useMemo(
    () => new Map(connections.map((c) => [c.platform, c])),
    [connections]
  );

  async function handleSave(payload: Record<string, unknown>) {
    const requestWorkspaceId =
      typeof payload.workspaceId === "string" ? payload.workspaceId : session.activeWorkspaceId;
    const response = await fetch("/api/connections", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== "object" || !("connection" in data)) {
      throw new Error(parseApiError(data, "Failed to save connection"));
    }
    const saved = (data as { connection: ConnectionDto }).connection;
    if (activeWorkspaceIdRef.current !== requestWorkspaceId) return;
    setConnections((prev) => {
      const others = prev.filter((c) => c.platform !== saved.platform);
      return [saved, ...others];
    });
  }

  async function handleDisconnect(connectionId: string) {
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    const response = await fetch(
      `/api/connections?id=${encodeURIComponent(connectionId)}&workspaceId=${encodeURIComponent(workspaceId)}`,
      {
        method: "DELETE",
        credentials: "same-origin",
      }
    );
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== "object" || !("connection" in data)) {
      throw new Error(parseApiError(data, "Failed to disconnect account"));
    }
    const updated = (data as { connection: ConnectionDto }).connection;
    if (activeWorkspaceIdRef.current !== workspaceId) return;
    setConnections((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  }

  return (
    <NavShell
      activePath="/connections"
      workspaces={session.workspaces}
      activeWorkspaceId={session.activeWorkspaceId}
      onSelectWorkspace={session.selectWorkspace}
      onCreateWorkspace={session.createWorkspace}
      onLogout={session.logout}
      userEmail={session.user?.email}
      sponsorUrl={session.sponsorUrl}
    >
      <div className="space-y-6">
        <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Connections</h1>
            <p className="mt-1 text-xs text-zinc-400">
              Hybrid 1-Click OAuth and BYOK credential wizard. Secrets are encrypted with
              AES-256-GCM at rest and never returned to the browser.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900 px-2.5 py-1 font-mono text-[10px] text-zinc-300">
            <Lock className="h-3 w-3 text-emerald-400" aria-hidden="true" />
            <span>AES-256-GCM Vault</span>
          </span>
        </div>

        {oauthBanner ? (
          <div
            role="status"
            className={`flex items-center gap-2 rounded-md border px-4 py-3 text-xs ${
              oauthBanner.kind === "ok"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {oauthBanner.kind === "ok" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{oauthBanner.text}</span>
          </div>
        ) : null}

        {error ? (
          <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        ) : null}

        {loading && connections.length === 0 ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/30 px-6 py-12 text-center text-xs text-zinc-500">
            Loading connections...
          </div>
        ) : (
          <div className="space-y-4">
            {CONNECTION_CARDS.map((card) => (
              <ConnectionCard
                key={`${session.activeWorkspaceId ?? "none"}-${card.platform}`}
                config={card}
                workspaceId={session.activeWorkspaceId}
                timezone={session.activeWorkspace?.timezone}
                connection={byPlatform.get(card.platform)}
                onSave={handleSave}
                onDisconnect={handleDisconnect}
              />
            ))}
          </div>
        )}
      </div>
    </NavShell>
  );
}
