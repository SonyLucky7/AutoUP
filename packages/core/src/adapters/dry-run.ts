import { validateHashtags } from "../seo/generator.js";
import { emitPublishLog } from "./types.js";
import type {
  PlatformAdapter,
  PublishContext,
  PublishOutcome,
  TargetPlatform,
} from "./types.js";

export class DryRunAdapter implements PlatformAdapter {
  readonly platform: TargetPlatform;

  constructor(platform: TargetPlatform) {
    this.platform = platform;
  }

  async publish(ctx: PublishContext): Promise<PublishOutcome> {
    if (ctx.hashtagRule) {
      validateHashtags(ctx.caption, ctx.hashtagRule);
    }

    const suffix = ctx.jobId?.trim() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const externalId = `dryrun_${this.platform}_${suffix}`;
    const permalink = `https://autoup.dev/dry-run/${this.platform}/${externalId}`;

    await emitPublishLog(
      ctx,
      "publish",
      "INFO",
      `Simulated publish to ${this.platform} (${externalId})`,
      [],
      {
        filename: ctx.media.filename,
        bytesSize: ctx.media.bytesSize,
        simulated: true,
      }
    );

    return {
      externalId,
      permalink,
      simulated: true,
    };
  }
}
