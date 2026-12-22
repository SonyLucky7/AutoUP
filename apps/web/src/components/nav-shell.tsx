"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import {
  FolderDown,
  LayoutDashboard,
  LogOut,
  Menu,
  Plug,
  Plus,
  Settings,
  Terminal,
  X,
} from "lucide-react";
import { SponsorLink } from "@/components/sponsor-link";
import { withWorkspaceParam, type WorkspaceDto } from "@/lib/ui-helpers";

export type AppNavPath = "/dashboard" | "/import" | "/connections" | "/settings";

const NAV_ITEMS: ReadonlyArray<{
  href: AppNavPath;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { href: "/dashboard", label: "Queue", icon: LayoutDashboard },
  { href: "/import", label: "Import Drive", icon: FolderDown },
  { href: "/connections", label: "Connections", icon: Plug },
  { href: "/settings", label: "Settings", icon: Settings },
];

export interface NavShellProps {
  activePath: AppNavPath;
  children: ReactNode;
  workspaces?: WorkspaceDto[];
  activeWorkspaceId?: string | null;
  onSelectWorkspace?: (workspaceId: string) => void;
  onCreateWorkspace?: (input: { name: string; timezone?: string }) => Promise<boolean | void>;
  onLogout?: () => void;
  userEmail?: string | null;
  sponsorUrl?: string | null;
}

export function NavShell({
  activePath,
  children,
  workspaces = [],
  activeWorkspaceId,
  onSelectWorkspace,
  onCreateWorkspace,
  onLogout,
  userEmail,
  sponsorUrl,
}: NavShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onCreateWorkspace) return;
    const trimmed = newName.trim();
    if (!trimmed) {
      setCreateError("Enter a workspace name");
      return;
    }
    setSubmitting(true);
    setCreateError(null);
    try {
      const result = await onCreateWorkspace({ name: trimmed });
      if (result !== false) {
        setNewName("");
        setCreating(false);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create workspace");
    } finally {
      setSubmitting(false);
    }
  }

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3.5">
        <a href="/" className="flex items-center gap-2 text-zinc-100">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded border border-zinc-700 bg-zinc-900">
            <Terminal className="h-3.5 w-3.5 text-zinc-200" aria-hidden="true" />
          </span>
          <span className="font-mono text-sm font-semibold tracking-tight">autoup.dev</span>
        </a>
        <span className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
          MIT
        </span>
      </div>

      <div className="border-b border-zinc-800 p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <label
            htmlFor="autoup-workspace-select"
            className="font-mono text-[10px] uppercase tracking-wider text-zinc-500"
          >
            Workspace
          </label>
          {onCreateWorkspace ? (
            <button
              type="button"
              onClick={() => {
                setCreating((prev) => !prev);
                setCreateError(null);
              }}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>New</span>
            </button>
          ) : null}
        </div>

        <select
          id="autoup-workspace-select"
          value={activeWorkspaceId ?? workspaces[0]?.id ?? ""}
          onChange={(e) => onSelectWorkspace?.(e.target.value)}
          disabled={workspaces.length === 0}
          className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none transition-colors focus:border-zinc-600 disabled:opacity-50"
        >
          {workspaces.length === 0 ? (
            <option value="">No workspace</option>
          ) : (
            workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))
          )}
        </select>

        {creating && onCreateWorkspace ? (
          <form onSubmit={handleCreateSubmit} className="mt-2 space-y-1.5">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Shorts Channel"
              autoFocus
              className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-500"
            />
            {createError ? <p className="text-[11px] text-rose-400">{createError}</p> : null}
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
              >
                {submitting ? "Creating..." : "Create"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreating(false);
                  setCreateError(null);
                  setNewName("");
                }}
                className="rounded-md border border-zinc-800 px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}
      </div>

      <nav className="flex-1 space-y-1 p-3" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const isActive = activePath === item.href;
          const Icon = item.icon;
          return (
            <a
              key={item.href}
              href={withWorkspaceParam(item.href, activeWorkspaceId)}
              aria-current={isActive ? "page" : undefined}
              className={`flex items-center gap-2.5 rounded-md border px-2.5 py-2 text-xs font-medium transition-colors ${
                isActive
                  ? "border-zinc-700 bg-zinc-900 text-zinc-100"
                  : "border-transparent text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </a>
          );
        })}
      </nav>

      <div className="space-y-2.5 border-t border-zinc-800 p-3">
        <SponsorLink
          sponsorUrl={sponsorUrl}
          className="flex w-full items-center justify-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/50 px-2.5 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100"
        />

        {userEmail || onLogout ? (
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="truncate font-mono text-[11px] text-zinc-500" title={userEmail ?? ""}>
              {userEmail ?? "Signed in"}
            </span>
            {onLogout ? (
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-zinc-100"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign out</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="hidden border-r border-zinc-800 bg-zinc-950 lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950 px-4 py-3 lg:hidden">
          <a href="/" className="flex items-center gap-2 text-zinc-100">
            <Terminal className="h-4 w-4 text-zinc-200" aria-hidden="true" />
            <span className="font-mono text-sm font-semibold">autoup.dev</span>
          </a>
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
            className="rounded-md border border-zinc-800 p-1.5 text-zinc-300 hover:bg-zinc-900"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </header>

        {mobileOpen ? (
          <div className="border-b border-zinc-800 bg-zinc-950 lg:hidden">{sidebarContent}</div>
        ) : null}

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
