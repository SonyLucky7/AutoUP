import { LandingView } from "@/components/landing-view";
import { getPublicSponsorUrl } from "@/lib/ui-helpers";

export const dynamic = "force-dynamic";

export default function HomePage() {
  return <LandingView sponsorUrl={getPublicSponsorUrl()} />;
}
