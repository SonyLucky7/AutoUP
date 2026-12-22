"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  KeyRound,
  Trash2,
  Upload,
} from "lucide-react";
import type { PlatformType } from "@autoup/core/db";
import { ConnectionStatusBadge, PlatformBadge } from "@/components/status-badge";
import { formatSlotDate, type ConnectionDto } from "@/lib/ui-helpers";

type SetupMethod = "service_account" | "oauth" | "token";

export interface ConnectionCardConfig {
  platform: PlatformType;
  title: string;
  description: string;
  oauthProvider?: "google" | "meta";
  oauthLabel?: string;
  supportsServiceAccount?: boolean;
}

export interface ConnectionCardProps {
  config: ConnectionCardConfig;
  workspaceId: string | null;
  timezone?: string;
  connection?: ConnectionDto;
  serverOAuthReady?: boolean;
  redirectUri?: string;
  defaultOpen?: boolean;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onDisconnect: (connectionId: string) => Promise<void>;
}

function getDefaultMethod(config: ConnectionCardConfig, connection?: ConnectionDto): SetupMethod {
  if (config.platform === "ai_llm") return "token";
  if (config.platform === "gdrive") {
    if (connection?.hasByokAppConfig && connection.authMode === "oauth") return "oauth";
    return "service_account";
  }
  if (config.platform === "youtube") return "oauth";
  if (connection?.hasByokAppConfig && connection.authMode === "oauth") return "oauth";
  return "token";
}

function extractServiceAccountEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      parsed &&
      typeof parsed === "object" &&
      "client_email" in parsed &&
      typeof (parsed as { client_email?: unknown }).client_email === "string"
    ) {
      const email = (parsed as { client_email: string }).client_email.trim();
      return email.includes("@") ? email : null;
    }
  } catch {
    return null;
  }
  return null;
}

function CopySnippet({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  }

  return (
    <div className="rounded-md border border-zinc-800 bg-zinc-950/90 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
          {label}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              <span className="text-emerald-300">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <p className="mt-1 break-all font-mono text-[11px] text-zinc-200">{value}</p>
    </div>
  );
}

export function ConnectionCard({
  config,
  workspaceId,
  timezone,
  connection,
  serverOAuthReady = false,
  redirectUri,
  defaultOpen = false,
  onSave,
  onDisconnect,
}: ConnectionCardProps) {
  const [open, setOpen] = useState(defaultOpen || config.platform === "ai_llm");
  const [method, setMethod] = useState<SetupMethod>(() => getDefaultMethod(config, connection));
  const [busy, setBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardOk, setCardOk] = useState<string | null>(null);
  const [fileHint, setFileHint] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);

  // BYOK OAuth app keys
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  // Service Account JSON (Google Drive)
  const [serviceAccountJson, setServiceAccountJson] = useState("");

  // Direct BYOK tokens / IDs
  const [accountLabel, setAccountLabel] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");
  const [pageId, setPageId] = useState("");
  const [igUserId, setIgUserId] = useState("");
  const [aiProvider, setAiProvider] = useState<"gemini" | "openai">("gemini");
  const [apiKey, setApiKey] = useState("");

  useEffect(() => {
    if (defaultOpen) {
      setOpen(true);
      if (config.oauthProvider && config.platform !== "gdrive") {
        setMethod(config.platform === "youtube" ? "oauth" : "token");
      }
      sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    }
  }, [defaultOpen, config.oauthProvider, config.platform]);

  const status = connection?.status ?? "DISCONNECTED";
  const oauthReady = Boolean(
    config.oauthProvider && (connection?.hasByokAppConfig || serverOAuthReady)
  );
  const oauthHref =
    config.oauthProvider && workspaceId
      ? `/api/oauth/${config.oauthProvider}/start?workspaceId=${encodeURIComponent(workspaceId)}&platform=${encodeURIComponent(config.platform)}`
      : null;

  const parsedSaEmail = useMemo(
    () => extractServiceAccountEmail(serviceAccountJson),
    [serviceAccountJson]
  );

  const methodTabs = useMemo<ReadonlyArray<{ id: SetupMethod; label: string; badge?: string }>>(
    () => {
      if (config.platform === "gdrive") {
        return [
          { id: "service_account", label: "Service Account JSON", badge: "Fastest · $0" },
          { id: "oauth", label: "Google OAuth (BYOK)" },
          { id: "token", label: "Direct Token" },
        ];
      }
      if (config.platform === "youtube") {
        return [
          { id: "oauth", label: "Google OAuth (BYOK)", badge: "Recommended" },
          { id: "token", label: "Direct Token" },
        ];
      }
      if (config.platform === "instagram" || config.platform === "facebook") {
        return [
          {
            id: "token",
            label: config.platform === "facebook" ? "Direct Page Token" : "Direct Graph Token",
            badge: "Fastest · $0",
          },
          { id: "oauth", label: "Meta OAuth (BYOK)" },
        ];
      }
      return [];
    },
    [config.platform]
  );

  async function runSave(
    payload: Record<string, unknown>,
    successMessage: string,
    reset: () => void
  ) {
    if (!workspaceId) return;
    setBusy(true);
    setCardError(null);
    setCardOk(null);
    try {
      await onSave({ workspaceId, platform: config.platform, ...payload });
      setCardOk(successMessage);
      reset();
    } catch (err) {
      setCardError(err instanceof Error ? err.message : "Failed to save credentials");
    } finally {
      setBusy(false);
    }
  }

  function handleSaveOAuthKeys(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!clientId.trim() || !clientSecret.trim()) {
      setCardError("Both ID and Secret are required.");
      return;
    }
    const payload =
      config.oauthProvider === "google"
        ? { clientId: clientId.trim(), clientSecret: clientSecret.trim() }
        : { appId: clientId.trim(), appSecret: clientSecret.trim() };
    void runSave(
      payload,
      "Step 1 complete — BYOK OAuth keys encrypted. Now click Authorize below to finish connecting.",
      () => {
        setClientId("");
        setClientSecret("");
      }
    );
  }

  async function handleJsonFilePick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setCardError(null);
    try {
      const text = await file.text();
      JSON.parse(text);
      setServiceAccountJson(text);
      setFileHint(`Loaded ${file.name}`);
    } catch {
      setCardError("Selected file is not valid JSON. Pick the Service Account .json key from Google Cloud.");
    }
  }

  function handleSaveServiceAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!serviceAccountJson.trim()) {
      setCardError("Upload or paste your Google Service Account JSON key.");
      return;
    }
    void runSave(
      {
        authMode: "service_account",
        serviceAccount: serviceAccountJson.trim(),
        ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
      },
      "Google Drive Service Account connected and encrypted.",
      () => {
        setServiceAccountJson("");
        setAccountLabel("");
        setFileHint(null);
      }
    );
  }

  function handleSaveToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (config.platform === "ai_llm") {
      if (!apiKey.trim()) {
        setCardError("Enter your Gemini or OpenAI API key.");
        return;
      }
      void runSave(
        {
          provider: aiProvider,
          apiKey: apiKey.trim(),
          accountLabel: accountLabel.trim() || `${aiProvider.toUpperCase()} API Key`,
        },
        "AI SEO key saved and encrypted.",
        () => {
          setApiKey("");
          setAccountLabel("");
        }
      );
      return;
    }

    if (!accessToken.trim()) {
      setCardError("Access token is required.");
      return;
    }

    const payload: Record<string, unknown> = {
      ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
    };
    if (config.platform === "facebook") {
      payload.pageAccessToken = accessToken.trim();
      if (pageId.trim()) payload.pageId = pageId.trim();
    } else {
      payload.accessToken = accessToken.trim();
      if (refreshToken.trim()) payload.refreshToken = refreshToken.trim();
      if (config.platform === "instagram") {
        if (igUserId.trim()) payload.igUserId = igUserId.trim();
        if (pageId.trim()) payload.pageId = pageId.trim();
      }
    }

    void runSave(payload, "Credentials saved and encrypted.", () => {
      setAccessToken("");
      setRefreshToken("");
      setPageId("");
      setIgUserId("");
      setAccountLabel("");
    });
  }

  async function handleDisconnectClick() {
    if (!connection) return;
    setBusy(true);
    setCardError(null);
    setCardOk(null);
    try {
      await onDisconnect(connection.id);
      setCardOk("Disconnected.");
    } catch (err) {
      setCardError(err instanceof Error ? err.message : "Failed to disconnect");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      ref={sectionRef}
      id={`connection-${config.platform}`}
      className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40"
    >
      <div className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-start">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <PlatformBadge platform={config.platform} />
            <h2 className="text-sm font-semibold text-zinc-100">{config.title}</h2>
            <ConnectionStatusBadge status={status} />
            {connection?.hasByokAppConfig ? (
              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                BYOK OAuth Ready
              </span>
            ) : null}
          </div>
          <p className="text-xs text-zinc-400">{config.description}</p>

          {connection ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[11px] text-zinc-500">
              <span className="text-zinc-300">{connection.accountLabel}</span>
              <span>mode: {connection.authMode}</span>
              {connection.externalAccountId ? <span>id: {connection.externalAccountId}</span> : null}
              {connection.tokenExpiresAt ? (
                <span>expires: {formatSlotDate(connection.tokenExpiresAt, timezone)}</span>
              ) : null}
            </div>
          ) : null}

          {connection?.lastError ? (
            <p className="mt-1 rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 font-mono text-[11px] text-amber-200">
              {connection.lastError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {oauthHref && oauthReady ? (
            <a
              href={oauthHref}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              <span>{config.oauthLabel ?? "Authorize OAuth"}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : config.platform !== "ai_llm" ? (
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{status === "CONNECTED" ? "Manage Setup" : "Set up & Connect"}</span>
              {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          ) : null}

          {oauthHref && oauthReady ? (
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-900"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Setup / Keys</span>
              {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          ) : null}

          {connection && connection.status !== "DISCONNECTED" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnectClick()}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400 transition-colors hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Disconnect</span>
            </button>
          ) : null}
        </div>
      </div>

      {cardError ? (
        <div className="mx-5 mb-4 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {cardError}
        </div>
      ) : null}
      {cardOk ? (
        <div className="mx-5 mb-4 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {cardOk}
        </div>
      ) : null}

      {open ? (
        <div className="space-y-4 border-t border-zinc-800 bg-zinc-950/60 p-5">
          {methodTabs.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 border-b border-zinc-800/80 pb-3" role="tablist">
              {methodTabs.map((tab) => {
                const active = method === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setMethod(tab.id);
                      setCardError(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? "border-zinc-600 bg-zinc-900 text-zinc-100"
                        : "border-zinc-800/80 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.badge ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        {tab.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {config.supportsServiceAccount && method === "service_account" ? (
            <div className="space-y-4">
              <ol className="space-y-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                <li className="flex gap-2">
                  <span className="font-mono text-zinc-500">1.</span>
                  <span>
                    Enable{" "}
                    <a
                      href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                    >
                      Google Drive API
                    </a>{" "}
                    in Google Cloud Console (free, no billing required).
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="font-mono text-zinc-500">2.</span>
                  <span>
                    Open{" "}
                    <a
                      href="https://console.cloud.google.com/iam-admin/serviceaccounts"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                    >
                      Service Accounts
                    </a>
                    , create one, then click <strong>Keys → Add Key → Create new key (JSON)</strong>.
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="font-mono text-zinc-500">3.</span>
                  <span>
                    Upload or paste the downloaded <code>.json</code> key below, then{" "}
                    <strong>share your Google Drive .mp4 folder</strong> with its{" "}
                    <code>client_email</code> as <strong>Viewer</strong>.
                  </span>
                </li>
              </ol>

              {parsedSaEmail ? (
                <CopySnippet
                  label="Share your Google Drive folder (Viewer) with this email"
                  value={parsedSaEmail}
                />
              ) : null}

              <form onSubmit={handleSaveServiceAccount} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800">
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload .json key file</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => void handleJsonFilePick(e)}
                      className="sr-only"
                    />
                  </label>
                  {fileHint ? (
                    <span className="font-mono text-[11px] text-emerald-300">{fileHint}</span>
                  ) : (
                    <span className="text-[11px] text-zinc-500">
                      Or paste the JSON contents directly below
                    </span>
                  )}
                </div>

                <textarea
                  rows={4}
                  value={serviceAccountJson}
                  onChange={(e) => setServiceAccountJson(e.target.value)}
                  placeholder='{"client_email":"...gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                  className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[11px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50"
                  >
                    {busy ? "Encrypting & saving..." : "Save Service Account"}
                  </button>
                </div>
              </form>
            </div>
          ) : null}

          {config.oauthProvider && method === "oauth" ? (
            <div className="space-y-4">
              {redirectUri ? (
                <CopySnippet
                  label={`Authorized Redirect URI (paste in ${config.oauthProvider === "google" ? "Google Cloud" : "Meta App"})`}
                  value={redirectUri}
                />
              ) : null}

              {config.oauthProvider === "google" ? (
                <ol className="space-y-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">1.</span>
                    <span>
                      Enable{" "}
                      <a
                        href={
                          config.platform === "youtube"
                            ? "https://console.cloud.google.com/apis/library/youtube.googleapis.com"
                            : "https://console.cloud.google.com/apis/library/drive.googleapis.com"
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                      >
                        {config.platform === "youtube" ? "YouTube Data API v3" : "Google Drive API"}
                      </a>{" "}
                      in Google Cloud Console.
                    </span>
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">2.</span>
                    <span>
                      In{" "}
                      <a
                        href="https://console.cloud.google.com/apis/credentials"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                      >
                        APIs &amp; Services → Credentials
                      </a>
                      , create an <strong>OAuth 2.0 Client ID (Web application)</strong> and paste
                      the Redirect URI above. Under <strong>OAuth consent screen → Test users</strong>,
                      add your Gmail address (avoids Google&apos;s Error 403 block).
                    </span>
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">3.</span>
                    <span>
                      Save your <strong>Client ID</strong> &amp; <strong>Client Secret</strong> below
                      (100% private quota), then click <strong>Authorize</strong>.
                    </span>
                  </li>
                </ol>
              ) : (
                <ol className="space-y-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">1.</span>
                    <span>
                      Open{" "}
                      <a
                        href="https://developers.facebook.com/apps/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                      >
                        Meta for Developers
                      </a>{" "}
                      and create a <strong>Business</strong> app with{" "}
                      <strong>Facebook Login for Business</strong>.
                    </span>
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">2.</span>
                    <span>
                      Paste the Redirect URI above into <strong>Valid OAuth Redirect URIs</strong>{" "}
                      and add your Facebook account under <strong>App Roles</strong>.
                    </span>
                  </li>
                  <li className="flex gap-2">
                    <span className="font-mono text-zinc-500">3.</span>
                    <span>
                      Save your <strong>App ID</strong> &amp; <strong>App Secret</strong> below,
                      then click <strong>Authorize</strong>.
                    </span>
                  </li>
                </ol>
              )}

              <form onSubmit={handleSaveOAuthKeys} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder={
                      config.oauthProvider === "google" ? "Google Client ID" : "Meta App ID"
                    }
                    className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                  />
                  <input
                    type="password"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    placeholder={
                      config.oauthProvider === "google" ? "Google Client Secret" : "Meta App Secret"
                    }
                    className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-md border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {connection?.hasByokAppConfig
                      ? "Update OAuth Keys"
                      : "Step 1: Save OAuth Keys"}
                  </button>

                  {oauthHref && oauthReady ? (
                    <a
                      href={oauthHref}
                      className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
                    >
                      <span>Step 2: {config.oauthLabel ?? "Authorize now"}</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </form>
            </div>
          ) : null}

          {method === "token" ? (
            <div className="space-y-4">
              {config.platform === "instagram" ? (
                <>
                  <ol className="space-y-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                    <li className="flex gap-2">
                      <span className="font-mono text-zinc-500">1.</span>
                      <span>
                        Switch your Instagram account to <strong>Professional (Creator/Business)</strong>{" "}
                        and link it to a Facebook Page.
                      </span>
                    </li>
                    <li className="flex gap-2">
                      <span className="font-mono text-zinc-500">2.</span>
                      <span>
                        Open{" "}
                        <a
                          href="https://developers.facebook.com/tools/explorer/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                        >
                          Meta Graph API Explorer
                        </a>
                        , select your Business App, grant the permissions below, and generate a
                        long-lived Access Token.
                      </span>
                    </li>
                    <li className="flex gap-2">
                      <span className="font-mono text-zinc-500">3.</span>
                      <span>
                        Query <code>me/accounts?fields=id,name,instagram_business_account</code> to
                        copy your <strong>Instagram User ID</strong>, then save below.
                      </span>
                    </li>
                  </ol>
                  <CopySnippet
                    label="Required Instagram Graph Permissions"
                    value="instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement"
                  />
                </>
              ) : null}

              {config.platform === "facebook" ? (
                <>
                  <ol className="space-y-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                    <li className="flex gap-2">
                      <span className="font-mono text-zinc-500">1.</span>
                      <span>
                        Open{" "}
                        <a
                          href="https://developers.facebook.com/tools/explorer/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                        >
                          Meta Graph API Explorer
                        </a>{" "}
                        and grant <code>pages_show_list</code>, <code>pages_manage_posts</code>, and{" "}
                        <code>pages_read_engagement</code>.
                      </span>
                    </li>
                    <li className="flex gap-2">
                      <span className="font-mono text-zinc-500">2.</span>
                      <span>
                        Switch <strong>User or Page</strong> to your Facebook Page, copy the{" "}
                        <strong>Page Access Token</strong> and <strong>Page ID</strong>, then save
                        below.
                      </span>
                    </li>
                  </ol>
                </>
              ) : null}

              {config.platform === "ai_llm" ? (
                <div className="rounded-md border border-zinc-800/90 bg-zinc-900/40 p-3.5 text-xs text-zinc-300">
                  Optional — deterministic Viral SEO already runs at <strong>$0</strong> with zero
                  API key. To add AI caption/hook enrichment, get a free key from{" "}
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                  >
                    Google AI Studio (Gemini)
                  </a>{" "}
                  or{" "}
                  <a
                    href="https://platform.openai.com/api-keys"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-zinc-100 underline decoration-zinc-600 underline-offset-2 hover:decoration-zinc-300"
                  >
                    OpenAI API Keys
                  </a>
                  .
                </div>
              ) : null}

              <form onSubmit={handleSaveToken} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={accountLabel}
                    onChange={(e) => setAccountLabel(e.target.value)}
                    placeholder="Account label (e.g. @mychannel)"
                    className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                  />

                  {config.platform === "ai_llm" ? (
                    <select
                      value={aiProvider}
                      onChange={(e) => setAiProvider(e.target.value as "gemini" | "openai")}
                      className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-zinc-600"
                    >
                      <option value="gemini">Google Gemini</option>
                      <option value="openai">OpenAI</option>
                    </select>
                  ) : null}

                  {config.platform === "ai_llm" ? (
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="AIza... or sk-..."
                      className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600 sm:col-span-2"
                    />
                  ) : (
                    <>
                      <input
                        type="password"
                        value={accessToken}
                        onChange={(e) => setAccessToken(e.target.value)}
                        placeholder={
                          config.platform === "facebook" ? "Page Access Token" : "Access Token"
                        }
                        className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                      />
                      {config.platform === "youtube" || config.platform === "gdrive" ? (
                        <input
                          type="password"
                          value={refreshToken}
                          onChange={(e) => setRefreshToken(e.target.value)}
                          placeholder="Refresh Token (optional)"
                          className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                        />
                      ) : null}
                      {config.platform === "instagram" ? (
                        <input
                          type="text"
                          value={igUserId}
                          onChange={(e) => setIgUserId(e.target.value)}
                          placeholder="Instagram User ID (e.g. 1784...)"
                          className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                        />
                      ) : null}
                      {config.platform === "instagram" || config.platform === "facebook" ? (
                        <input
                          type="text"
                          value={pageId}
                          onChange={(e) => setPageId(e.target.value)}
                          placeholder={
                            config.platform === "facebook"
                              ? "Facebook Page ID (required)"
                              : "Facebook Page ID (optional)"
                          }
                          className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                        />
                      ) : null}
                    </>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-md bg-zinc-100 px-3.5 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50"
                >
                  {busy
                    ? "Encrypting & saving..."
                    : config.platform === "ai_llm"
                      ? "Save API Key"
                      : "Save & Connect"}
                </button>
              </form>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
