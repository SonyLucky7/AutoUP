import { Heart } from "lucide-react";
import { getPublicSponsorUrl, getSafeSponsorUrl } from "@/lib/ui-helpers";

export interface SponsorLinkProps {
  sponsorUrl?: string | null;
  className?: string;
  label?: string;
}

export function SponsorLink({
  sponsorUrl,
  className,
  label = "Sponsor autoup.dev",
}: SponsorLinkProps) {
  const safeUrl =
    sponsorUrl === undefined ? getPublicSponsorUrl() : getSafeSponsorUrl(sponsorUrl);

  if (!safeUrl) {
    return null;
  }

  return (
    <a
      href={safeUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={
        className ??
        "inline-flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-100"
      }
    >
      <Heart className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
      <span>{label}</span>
    </a>
  );
}
