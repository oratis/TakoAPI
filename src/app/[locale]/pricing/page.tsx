import { setRequestLocale } from "next-intl/server";
import { inventoryForViewer, siteMetadata, type SiteProps } from "@/lib/gateway/site";
import { playgroundEnabled } from "@/lib/gateway/registry";
import { Pricing } from "@/components/gateway/pricing";
export const dynamic = "force-dynamic";
export const generateMetadata = siteMetadata("pricing");
export default async function PricingPage({ params }: SiteProps) {
  setRequestLocale((await params).locale);
  return (
    <div className="gw">
      <div className="wrap page">
        <Pricing {...await inventoryForViewer()} play={playgroundEnabled()} />
      </div>
    </div>
  );
}
