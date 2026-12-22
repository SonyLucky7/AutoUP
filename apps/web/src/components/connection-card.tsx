"use client";

import { useState, type FormEvent } from "react";
import { ChevronDown, ChevronUp, ExternalLink, KeyRound, Trash2 } from "lucide-react";
import type { PlatformType } from "@autoup/core/db";
import { ConnectionStatusBadge, PlatformBadge } from "@/components/status-badge";
import { formatSlotDate, type ConnectionDto } from "@/lib/ui-helpers";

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
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onDisconnect: (connectionId: string) => Promise<void>;
}

export function ConnectionCard({
  config,
  workspaceId,
  timezone,
  connection,
  onSave,
  onDisconnect,
}: ConnectionCardProps) {
  const [open, setOpen] = useState(config.platform === "ai_llm");
  const [busy, setBusy] = useState(false);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardOk, setCardOk] = useState<string | null>(null);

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

  const status = connection?.status ?? "DISCONNECTED";
  const oauthHref =
    config.oauthProvider && workspaceId
      ? `/api/oauth/${config.oauthProvider}/start?workspaceId=${encodeURIComponent(workspaceId)}&platform=${encodeURIComponent(config.platform)}`
      : null;

  async function runSave(payload: Record<string, unknown>, successMessage: string, reset: () => void) {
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
    void runSave(payload, "BYOK OAuth app keys saved (encrypted).", () => {
      setClientId("");
      setClientSecret("");
    });
  }

  function handleSaveServiceAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!serviceAccountJson.trim()) {
      setCardError("Paste the Google Service Account JSON key.");
      return;
    }
    void runSave(
      {
        authMode: "service_account",
        serviceAccount: serviceAccountJson.trim(),
        ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
      },
      "Service account connected and encrypted.",
      () => {
        setServiceAccountJson("");
        setAccountLabel("");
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

    void runSave(payload, "Token saved and encrypted.", () => {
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
    <section className="overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-start">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <PlatformBadge platform={config.platform} />
            <h2 className="text-sm font-semibold text-zinc-100">{config.title}</h2>
            <ConnectionStatusBadge status={status} />
            {connection?.hasByokAppConfig ? (
              <span className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                Custom OAuth App
              </span>
            ) : null}
          </div>
          <p className="text-xs text-zinc-400">{config.description}</p>

          {connection ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 font-mono text-[11px] text-zinc-500">
              <span className="text-zinc-300">{connection.accountLabel}</span>
              <span>mode: {connection.authMode}</span>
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
          {oauthHref ? (
            <a
              href={oauthHref}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-200"
            >
              <span>{config.oauthLabel ?? "Connect OAuth"}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}

          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-900"
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            <span>BYOK</span>
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>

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
        <div className="space-y-5 border-t border-zinc-800 bg-zinc-950/60 p-5">
          {config.oauthProvider ? (
            <form onSubmit={handleSaveOAuthKeys} className="space-y-3">
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Optional BYOK {config.oauthProvider === "google" ? "Google OAuth" : "Meta App"} Keys
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder={config.oauthProvider === "google" ? "Google Client ID" : "Meta App ID"}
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
              <button
                type="submit"
                disabled={busy}
                className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
              >
                Save OAuth App Keys
              </button>
            </form>
          ) : null}

          {config.supportsServiceAccount ? (
            <form
              onSubmit={handleSaveServiceAccount}
              className="space-y-3 border-t border-zinc-800/80 pt-4"
            >
              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Google Service Account JSON (recommended for headless Drive access)
              </p>
              <textarea
                rows={4}
                value={serviceAccountJson}
                onChange={(e) => setServiceAccountJson(e.target.value)}
                placeholder='{"client_email":"...","private_key":"-----BEGIN PRIVATE KEY-----..."}'
                className="w-full rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[11px] text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
              />
              <button
                type="submit"
                disabled={busy}
                className="rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-200 disabled:opacity-50"
              >
                Save Service Account
              </button>
            </form>
          ) : null}

          <form
            onSubmit={handleSaveToken}
            className={`space-y-3 ${config.oauthProvider ? "border-t border-zinc-800/80 pt-4" : ""}`}
          >
            <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              {config.platform === "ai_llm"
                ? "AI Provider API Key (encrypted at rest)"
                : "Direct Token Credentials"}
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={accountLabel}
                onChange={(e) => setAccountLabel(e.target.value)}
                placeholder="Account label (optional)"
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
                      placeholder="Instagram User ID"
                      className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                    />
                  ) : null}
                  {config.platform === "instagram" || config.platform === "facebook" ? (
                    <input
                      type="text"
                      value={pageId}
                      onChange={(e) => setPageId(e.target.value)}
                      placeholder="Facebook Page ID"
                      className="rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-zinc-600"
                    />
                  ) : null}
                </>
              )}
            </div>

            <button
              type="submit"
              disabled={busy}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-800 disabled:opacity-50"
            >
              {config.platform === "ai_llm" ? "Save API Key" : "Save Direct Token"}
            </button>
          </form>
        </div>
      ) : null}
    </section>
  );
}
