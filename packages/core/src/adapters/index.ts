import type { PublishPlatform } from "../db/schema.js";
import { DryRunAdapter } from "./dry-run.js";
import { FacebookPageAdapter } from "./facebook.js";
import { InstagramAdapter } from "./instagram.js";
import { YouTubeAdapter } from "./youtube.js";
import type { AdapterDeps, PlatformAdapter } from "./types.js";

export * from "./types.js";
export * from "./instagram.js";
export * from "./facebook.js";
export * from "./youtube.js";
export * from "./dry-run.js";

export function createAdapter(
  platform: PublishPlatform,
  dryRun: boolean,
  deps?: AdapterDeps
): PlatformAdapter {
  if (dryRun) {
    return new DryRunAdapter(platform);
  }
  switch (platform) {
    case "instagram":
      return new InstagramAdapter(deps);
    case "facebook":
      return new FacebookPageAdapter(deps);
    case "youtube":
      return new YouTubeAdapter(deps);
    default: {
      const exhaustive: never = platform;
      throw new Error(`Unsupported publish platform: ${String(exhaustive)}`);
    }
  }
}
