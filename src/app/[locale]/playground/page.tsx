import { setRequestLocale } from "next-intl/server";
import { inventoryForViewer, siteMetadata, type SiteProps } from "@/lib/gateway/site";
import { playgroundEnabled } from "@/lib/gateway/registry";
import { Empty } from "@/components/gateway/common";
import { Playground } from "@/components/gateway/playground";
export const dynamic = "force-dynamic";
export const generateMetadata = siteMetadata("playground");
export default async function PlaygroundPage({ params }: SiteProps) {
  setRequestLocale((await params).locale);
  return (
    <div className="gw">
      <div className="wrap page">
        {playgroundEnabled() ? <Playground {...await inventoryForViewer()} /> : <Empty missing />}
      </div>
    </div>
  );
}
