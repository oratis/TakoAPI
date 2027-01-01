import { setRequestLocale } from "next-intl/server";
import { inventoryForViewer, siteMetadata, type SiteProps } from "@/lib/gateway/site";
import { Catalog } from "@/components/gateway/catalog";
export const dynamic = "force-dynamic";
export const generateMetadata = siteMetadata("catalog");
export default async function CatalogPage({ params }: SiteProps) {
  setRequestLocale((await params).locale);
  const inventory = await inventoryForViewer();
  return (
    <div className="gw">
      <div className="wrap page">
        <Catalog {...inventory} />
      </div>
    </div>
  );
}
