"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Save } from "lucide-react";
import type { PublishPlatform } from "@autoup/core/db";
import { NavShell } from "@/components/nav-shell";
import { useWorkspaceSession } from "@/components/workspace-context";
import {
  COMMON_TIMEZONES,
  isAbortError,
  parseApiError,
  PUBLISH_PLATFORM_OPTIONS,
  type ScheduleRuleDto,
  type WorkspaceDto,
} from "@/lib/ui-helpers";

const TIME_SLOT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export default function SettingsPage() {
  const session = useWorkspaceSession();

  // Workspace form state
  const [wsName, setWsName] = useState("");
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [dryRun, setDryRun] = useState(true);
  const [webhookInput, setWebhookInput] = useState("");
  const [wsSaving, setWsSaving] = useState(false);
  const [wsNotice, setWsNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Schedule rule form state
  const [slotsText, setSlotsText] = useState("12:30, 20:30");
  const [platforms, setPlatforms] = useState<PublishPlatform[]>(["instagram", "youtube"]);
  const [maxHashtags, setMaxHashtags] = useState(5);
  const [lowercaseTagsOnly, setLowercaseTagsOnly] = useState(true);
  const [igKeywordTemplate, setIgKeywordTemplate] = useState("");
  const [ytDefaultPlaylistId, setYtDefaultPlaylistId] = useState("");
  const [ytUseNativeSchedule, setYtUseNativeSchedule] = useState(true);
  const [graceMinutes, setGraceMinutes] = useState(180);
  const [ruleLoading, setRuleLoading] = useState(false);
  const [ruleSaving, setRuleSaving] = useState(false);
  const [ruleNotice, setRuleNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const activeWorkspaceIdRef = useRef<string | null>(null);

  activeWorkspaceIdRef.current = session.activeWorkspaceId;

  useEffect(() => {
    setWsSaving(false);
    setWebhookInput("");
    setWsNotice(null);
    if (!session.activeWorkspace) {
      setWsName("");
      setTimezone("Asia/Kolkata");
      setDryRun(true);
      return;
    }
    setWsName(session.activeWorkspace.name);
    setTimezone(session.activeWorkspace.timezone);
    setDryRun(session.activeWorkspace.dryRun);
  }, [session.activeWorkspace?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRule = useCallback(async (workspaceId: string, signal: AbortSignal) => {
    setRuleLoading(true);
    setRuleNotice(null);
    try {
      const response = await fetch(`/api/rules?workspaceId=${encodeURIComponent(workspaceId)}`, {
        credentials: "same-origin",
        signal,
      });
      const data: unknown = await response.json().catch(() => null);
      if (signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      if (!response.ok || !data || typeof data !== "object" || !("rule" in data)) {
        throw new Error(parseApiError(data, "Failed to load schedule rules"));
      }
      const rule = (data as { rule: ScheduleRuleDto }).rule;
      setSlotsText(rule.slotsJson.join(", "));
      setPlatforms(rule.platformsJson);
      setMaxHashtags(rule.maxHashtags);
      setLowercaseTagsOnly(rule.lowercaseTagsOnly);
      setIgKeywordTemplate(rule.igKeywordTemplate ?? "");
      setYtDefaultPlaylistId(rule.ytDefaultPlaylistId ?? "");
      setYtUseNativeSchedule(rule.ytUseNativeSchedule);
      setGraceMinutes(rule.graceMinutes);
    } catch (err) {
      if (isAbortError(err) || signal.aborted || activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      setRuleNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to load schedule rules",
      });
    } finally {
      if (!signal.aborted && activeWorkspaceIdRef.current === workspaceId) {
        setRuleLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setSlotsText("12:30, 20:30");
    setPlatforms(["instagram", "youtube"]);
    setMaxHashtags(5);
    setLowercaseTagsOnly(true);
    setIgKeywordTemplate("");
    setYtDefaultPlaylistId("");
    setYtUseNativeSchedule(true);
    setGraceMinutes(180);
    setRuleNotice(null);
    setRuleSaving(false);

    if (!session.activeWorkspaceId) {
      setRuleLoading(false);
      return;
    }

    const controller = new AbortController();
    void loadRule(session.activeWorkspaceId, controller.signal);
    return () => {
      controller.abort();
    };
  }, [session.activeWorkspaceId, loadRule]);

  async function saveWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    setWsSaving(true);
    setWsNotice(null);
    try {
      const payload: Record<string, unknown> = {
        name: wsName.trim(),
        timezone: timezone.trim(),
        dryRun,
      };
      if (webhookInput.trim()) {
        payload.webhookUrl = webhookInput.trim();
      }

      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data !== "object" || !("workspace" in data)) {
        throw new Error(parseApiError(data, "Failed to save workspace settings"));
      }
      const updated = (data as { workspace: WorkspaceDto }).workspace;
      session.updateWorkspaceInList(updated);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setWebhookInput("");
      setWsNotice({ kind: "ok", text: "Workspace settings saved." });
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setWsNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to save workspace settings",
      });
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setWsSaving(false);
      }
    }
  }

  async function clearWebhook() {
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    setWsSaving(true);
    setWsNotice(null);
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ webhookUrl: null }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data !== "object" || !("workspace" in data)) {
        throw new Error(parseApiError(data, "Failed to clear webhook"));
      }
      session.updateWorkspaceInList((data as { workspace: WorkspaceDto }).workspace);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setWebhookInput("");
      setWsNotice({ kind: "ok", text: "Alert webhook cleared." });
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setWsNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to clear webhook",
      });
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setWsSaving(false);
      }
    }
  }

  function togglePlatform(platform: PublishPlatform) {
    setPlatforms((prev) => {
      if (prev.includes(platform)) {
        return prev.length > 1 ? prev.filter((p) => p !== platform) : prev;
      }
      return [...prev, platform];
    });
  }

  async function saveRules(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const workspaceId = session.activeWorkspaceId;
    if (!workspaceId) return;
    setRuleNotice(null);

    const parsedSlots = slotsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsedSlots.length === 0) {
      setRuleNotice({ kind: "error", text: "Enter at least one daily slot in HH:mm format." });
      return;
    }
    const badSlot = parsedSlots.find((s) => !TIME_SLOT_RE.test(s));
    if (badSlot) {
      setRuleNotice({
        kind: "error",
        text: `Invalid slot "${badSlot}". Use 24-hour HH:mm format (e.g. 12:30, 20:30).`,
      });
      return;
    }

    setRuleSaving(true);
    try {
      const response = await fetch("/api/rules", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          slotsJson: parsedSlots,
          platformsJson: platforms,
          maxHashtags: Number(maxHashtags),
          lowercaseTagsOnly,
          igKeywordTemplate: igKeywordTemplate.trim() || null,
          ytDefaultPlaylistId: ytDefaultPlaylistId.trim() || null,
          ytUseNativeSchedule,
          graceMinutes: Number(graceMinutes),
        }),
      });
      const data: unknown = await response.json().catch(() => null);
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      if (!response.ok || !data || typeof data !== "object" || !("rule" in data)) {
        throw new Error(parseApiError(data, "Failed to save schedule rules"));
      }
      const saved = (data as { rule: ScheduleRuleDto }).rule;
      setSlotsText(saved.slotsJson.join(", "));
      setPlatforms(saved.platformsJson);
      setRuleNotice({ kind: "ok", text: "Schedule and SEO rules saved." });
    } catch (err) {
      if (activeWorkspaceIdRef.current !== workspaceId) return;
      setRuleNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to save schedule rules",
      });
    } finally {
      if (activeWorkspaceIdRef.current === workspaceId) {
        setRuleSaving(false);
      }
    }
  }

  return (
    <NavShell
      activePath="/settings"
      workspaces={session.workspaces}
      activeWorkspaceId={session.activeWorkspaceId}
      onSelectWorkspace={session.selectWorkspace}
      onCreateWorkspace={session.createWorkspace}
      onLogout={session.logout}
      userEmail={session.user?.email}
      sponsorUrl={session.sponsorUrl}
    >
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">Settings</h1>
          <p className="mt-1 text-xs text-zinc-400">
            Configure workspace timezone, Dry-Run simulator mode, encrypted alerts, and daily
            publishing rules.
          </p>
        </div>

        <form
          onSubmit={saveWorkspace}
          className="space-y-5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-5"
        >
          <div className="border-b border-zinc-800 pb-3">
            <h2 className="text-sm font-semibold text-zinc-100">Workspace</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Channel identity, local scheduling timezone, and safe Dry-Run publishing toggle.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ws-name" className="block text-xs font-medium text-zinc-300">
                Workspace Name
              </label>
              <input
                id="ws-name"
                type="text"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                required
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-zinc-600"
              />
            </div>

            <div>
              <label htmlFor="ws-timezone" className="block text-xs font-medium text-zinc-300">
                IANA Timezone
              </label>
              <input
                id="ws-timezone"
                type="text"
                list="autoup-timezones"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Asia/Kolkata"
                required
                className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-zinc-600"
              />
              <datalist id="autoup-timezones">
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="flex items-start justify-between gap-4 rounded-md border border-zinc-800 bg-zinc-950/70 p-4">
            <div>
              <p className="text-xs font-medium text-zinc-200">Dry-Run Simulator</p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                When enabled, the worker simulates uploads and records <code className="font-mono">[DRY RUN]</code>{" "}
                logs without publishing live to social APIs.
              </p>
            </div>
            <label className="relative inline-flex shrink-0 cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
                className="h-4 w-4 accent-amber-400"
              />
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                  dryRun
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                }`}
              >
                {dryRun ? "DRY RUN" : "LIVE"}
              </span>
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="ws-webhook" className="block text-xs font-medium text-zinc-300">
                Alert Webhook URL <span className="text-zinc-500">(encrypted at rest)</span>
              </label>
              {session.activeWorkspace?.hasWebhook ? (
                <div className="flex items-center gap-2">
                  <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    Configured
                  </span>
                  <button
                    type="button"
                    onClick={() => void clearWebhook()}
                    disabled={wsSaving}
                    className="font-mono text-[10px] text-zinc-400 hover:text-rose-300 disabled:opacity-50"
                  >
                    Clear Webhook
                  </button>
                </div>
              ) : null}
            </div>
            <input
              id="ws-webhook"
              type="url"
              value={webhookInput}
              onChange={(e) => setWebhookInput(e.target.value)}
              placeholder={
                session.activeWorkspace?.hasWebhook
                  ? "Enter a new URL to replace existing webhook..."
                  : "https://hooks.example.com/autoup-alerts"
              }
              className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
            />
          </div>

          {wsNotice ? (
            <div
              role="status"
              className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                wsNotice.kind === "ok"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/40 bg-rose-500/10 text-rose-200"
              }`}
            >
              {wsNotice.kind === "ok" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{wsNotice.text}</span>
            </div>
          ) : null}

          <button
            type="submit"
            disabled={wsSaving || !session.activeWorkspaceId}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{wsSaving ? "Saving..." : "Save Workspace"}</span>
          </button>
        </form>

        <form
          onSubmit={saveRules}
          className="space-y-5 rounded-lg border border-zinc-800 bg-zinc-900/40 p-5"
        >
          <div className="border-b border-zinc-800 pb-3">
            <h2 className="text-sm font-semibold text-zinc-100">Schedule &amp; SEO Rules</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Defaults applied during bulk Drive scans and strict publish-time caption checks.
            </p>
          </div>

          {ruleLoading ? (
            <p className="text-xs text-zinc-500">Loading schedule rules...</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="rule-slots" className="block text-xs font-medium text-zinc-300">
                    Daily Time Slots <span className="font-mono text-zinc-500">(HH:mm)</span>
                  </label>
                  <input
                    id="rule-slots"
                    type="text"
                    value={slotsText}
                    onChange={(e) => setSlotsText(e.target.value)}
                    placeholder="12:30, 20:30"
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-zinc-600"
                  />
                </div>

                <div>
                  <label htmlFor="rule-grace" className="block text-xs font-medium text-zinc-300">
                    Grace Window <span className="text-zinc-500">(minutes)</span>
                  </label>
                  <input
                    id="rule-grace"
                    type="number"
                    min={1}
                    max={1440}
                    value={graceMinutes}
                    onChange={(e) => setGraceMinutes(Number(e.target.value))}
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-zinc-600"
                  />
                </div>
              </div>

              <fieldset>
                <legend className="text-xs font-medium text-zinc-300">Default Platforms</legend>
                <div className="mt-2 flex flex-wrap gap-2">
                  {PUBLISH_PLATFORM_OPTIONS.map((option) => {
                    const checked = platforms.includes(option.id);
                    return (
                      <label
                        key={option.id}
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                          checked
                            ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                            : "border-zinc-800 bg-zinc-950 text-zinc-400"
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
                </div>
              </fieldset>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="rule-max-tags"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    Max Hashtags (exact count for Instagram)
                  </label>
                  <input
                    id="rule-max-tags"
                    type="number"
                    min={0}
                    max={30}
                    value={maxHashtags}
                    onChange={(e) => setMaxHashtags(Number(e.target.value))}
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-zinc-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="rule-yt-playlist"
                    className="block text-xs font-medium text-zinc-300"
                  >
                    YouTube Default Playlist ID <span className="text-zinc-500">(optional)</span>
                  </label>
                  <input
                    id="rule-yt-playlist"
                    type="text"
                    value={ytDefaultPlaylistId}
                    onChange={(e) => setYtDefaultPlaylistId(e.target.value)}
                    placeholder="PLxxxxxxxxxxxx"
                    className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-3 py-2.5 text-xs text-zinc-200">
                  <input
                    type="checkbox"
                    checked={lowercaseTagsOnly}
                    onChange={(e) => setLowercaseTagsOnly(e.target.checked)}
                    className="h-3.5 w-3.5 accent-zinc-100"
                  />
                  <span>Enforce strictly lowercase hashtags</span>
                </label>

                <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-3 py-2.5 text-xs text-zinc-200">
                  <input
                    type="checkbox"
                    checked={ytUseNativeSchedule}
                    onChange={(e) => setYtUseNativeSchedule(e.target.checked)}
                    className="h-3.5 w-3.5 accent-zinc-100"
                  />
                  <span>Use YouTube native publishAt schedule</span>
                </label>
              </div>

              <div>
                <label
                  htmlFor="rule-ig-template"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Instagram Keyword Template <span className="text-zinc-500">(optional)</span>
                </label>
                <textarea
                  id="rule-ig-template"
                  rows={2}
                  value={igKeywordTemplate}
                  onChange={(e) => setIgKeywordTemplate(e.target.value)}
                  placeholder="{title} — daily {category} highlights featuring {subjects}"
                  className="mt-1.5 w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                />
                <p className="mt-1 font-mono text-[10px] text-zinc-500">
                  Variables: {"{title}"}, {"{subjects}"}, {"{subject}"}, {"{category}"}, {"{index}"},{" "}
                  {"{filename}"}
                </p>
              </div>
            </>
          )}

          {ruleNotice ? (
            <div
              role="status"
              className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                ruleNotice.kind === "ok"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/40 bg-rose-500/10 text-rose-200"
              }`}
            >
              {ruleNotice.kind === "ok" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{ruleNotice.text}</span>
            </div>
          ) : null}

          <button
            type="submit"
            disabled={ruleSaving || ruleLoading || !session.activeWorkspaceId}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-2 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{ruleSaving ? "Saving..." : "Save Schedule Rules"}</span>
          </button>
        </form>
      </div>
    </NavShell>
  );
}
