"use client";

import { useCallback, useEffect, useState } from "react";
import { parseApiError, type UserDto, type WorkspaceDto } from "@/lib/ui-helpers";

const STORAGE_KEY = "autoup_active_workspace_id";
const SESSION_CACHE_KEY = "autoup_session_cache_v1";

interface CachedSession {
  user: UserDto;
  workspaces: WorkspaceDto[];
  sponsorUrl: string;
}

function readCachedSession(): CachedSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<CachedSession>;
    if (
      !candidate.user ||
      typeof candidate.user.id !== "string" ||
      !Array.isArray(candidate.workspaces)
    ) {
      return null;
    }
    return {
      user: candidate.user,
      workspaces: candidate.workspaces,
      sponsorUrl: typeof candidate.sponsorUrl === "string" ? candidate.sponsorUrl : "",
    };
  } catch {
    return null;
  }
}

function writeCachedSession(cache: CachedSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!cache) {
      window.sessionStorage.removeItem(SESSION_CACHE_KEY);
    } else {
      window.sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(cache));
    }
  } catch {
    // Ignore private-mode or storage quota errors.
  }
}

function readInitialWorkspaceId(): string | null {
  if (typeof window === "undefined") return null;
  const fromUrl = new URLSearchParams(window.location.search).get("workspaceId");
  if (fromUrl) return fromUrl;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function persistWorkspaceId(workspaceId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, workspaceId);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
  const url = new URL(window.location.href);
  if (url.searchParams.get("workspaceId") !== workspaceId) {
    url.searchParams.set("workspaceId", workspaceId);
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }
}

export interface WorkspaceSessionState {
  loading: boolean;
  error: string | null;
  user: UserDto | null;
  workspaces: WorkspaceDto[];
  activeWorkspace: WorkspaceDto | null;
  activeWorkspaceId: string | null;
  sponsorUrl: string;
  selectWorkspace: (workspaceId: string) => void;
  createWorkspace: (input: { name: string; timezone?: string }) => Promise<boolean>;
  updateWorkspaceInList: (workspace: WorkspaceDto) => void;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

export function useWorkspaceSession(): WorkspaceSessionState {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<UserDto | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [sponsorUrl, setSponsorUrl] = useState<string>("");

  // Hydrate immediately from tab sessionStorage so page data fetches can run in parallel with /api/auth/me.
  useEffect(() => {
    const cached = readCachedSession();
    if (!cached) return;
    setUser(cached.user);
    setWorkspaces(cached.workspaces);
    setSponsorUrl(cached.sponsorUrl);
    const preferred = readInitialWorkspaceId();
    const matched = cached.workspaces.find((w) => w.id === preferred) ?? cached.workspaces[0] ?? null;
    if (matched) {
      setActiveWorkspaceId(matched.id);
    }
    setLoading(false);
  }, []);

  const loadSession = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (response.status === 401) {
        writeCachedSession(null);
        window.location.assign("/login");
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data !== "object") {
        throw new Error(parseApiError(data, "Failed to load session"));
      }
      const payload = data as {
        user: UserDto;
        workspaces: WorkspaceDto[];
        sponsorUrl?: string;
      };
      const list = Array.isArray(payload.workspaces) ? payload.workspaces : [];
      const nextSponsor = typeof payload.sponsorUrl === "string" ? payload.sponsorUrl : "";
      setUser(payload.user);
      setWorkspaces(list);
      setSponsorUrl(nextSponsor);
      writeCachedSession({ user: payload.user, workspaces: list, sponsorUrl: nextSponsor });

      const preferred = readInitialWorkspaceId();
      const matched = list.find((w) => w.id === preferred) ?? list[0] ?? null;
      if (matched) {
        setActiveWorkspaceId(matched.id);
        persistWorkspaceId(matched.id);
      } else {
        setActiveWorkspaceId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load session");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const selectWorkspace = useCallback((workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
    persistWorkspaceId(workspaceId);
  }, []);

  const createWorkspace = useCallback(
    async (input: { name: string; timezone?: string }): Promise<boolean> => {
      const response = await fetch("/api/workspaces", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: input.name,
          ...(input.timezone ? { timezone: input.timezone } : {}),
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data !== "object" || !("workspace" in data)) {
        throw new Error(parseApiError(data, "Failed to create workspace"));
      }
      const created = (data as { workspace: WorkspaceDto }).workspace;
      setWorkspaces((prev) => {
        const next = [...prev, created];
        const cached = readCachedSession();
        if (cached) writeCachedSession({ ...cached, workspaces: next });
        return next;
      });
      setActiveWorkspaceId(created.id);
      persistWorkspaceId(created.id);
      return true;
    },
    []
  );

  const updateWorkspaceInList = useCallback((updated: WorkspaceDto) => {
    setWorkspaces((prev) => {
      const next = prev.map((w) => (w.id === updated.id ? updated : w));
      const cached = readCachedSession();
      if (cached) writeCachedSession({ ...cached, workspaces: next });
      return next;
    });
  }, []);

  const logout = useCallback(async () => {
    writeCachedSession(null);
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    window.location.assign("/login");
  }, []);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0] ?? null;

  return {
    loading,
    error,
    user,
    workspaces,
    activeWorkspace,
    activeWorkspaceId: activeWorkspace?.id ?? null,
    sponsorUrl,
    selectWorkspace,
    createWorkspace,
    updateWorkspaceInList,
    logout,
    refreshSession: loadSession,
  };
}
