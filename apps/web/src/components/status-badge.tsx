import type {
  ConnectionStatus,
  PlatformType,
  PublishJobStatus,
  PublishLogLevel,
} from "@autoup/core/db";
import { getPlatformShortCode } from "@/lib/ui-helpers";

const JOB_STATUS_CLASSES: Record<PublishJobStatus, string> = {
  QUEUED: "border-zinc-700 bg-zinc-900 text-zinc-300",
  RUNNING: "border-zinc-500 bg-zinc-800 text-zinc-100",
  RETRY: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  PUBLISHED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  FAILED: "border-rose-500/40 bg-rose-500/10 text-rose-300",
  NEEDS_ACTION: "border-amber-500/50 bg-amber-500/15 text-amber-200",
};

const CONNECTION_STATUS_CLASSES: Record<ConnectionStatus, string> = {
  CONNECTED: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  NEEDS_ACTION: "border-amber-500/50 bg-amber-500/15 text-amber-200",
  DISCONNECTED: "border-zinc-700 bg-zinc-900 text-zinc-400",
};

const LOG_LEVEL_CLASSES: Record<PublishLogLevel, string> = {
  INFO: "border-zinc-700 bg-zinc-900 text-zinc-300",
  WARN: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  ERROR: "border-rose-500/40 bg-rose-500/10 text-rose-300",
};

const PLATFORM_CLASSES: Record<PlatformType, string> = {
  instagram: "border-zinc-700 bg-zinc-900 text-zinc-200",
  youtube: "border-zinc-700 bg-zinc-900 text-zinc-200",
  facebook: "border-zinc-700 bg-zinc-900 text-zinc-200",
  gdrive: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  ai_llm: "border-zinc-700 bg-zinc-900 text-zinc-300",
};

export function JobStatusBadge({ status }: { status: PublishJobStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-tight ${JOB_STATUS_CLASSES[status]}`}
    >
      {status}
    </span>
  );
}

export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-tight ${CONNECTION_STATUS_CLASSES[status]}`}
    >
      {status}
    </span>
  );
}

export function LogLevelBadge({ level }: { level: PublishLogLevel }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${LOG_LEVEL_CLASSES[level]}`}
    >
      {level}
    </span>
  );
}

export function PlatformBadge({ platform }: { platform: PlatformType }) {
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wide ${PLATFORM_CLASSES[platform]}`}
    >
      {getPlatformShortCode(platform)}
    </span>
  );
}
