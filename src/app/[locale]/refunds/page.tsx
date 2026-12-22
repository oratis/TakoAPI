import { LegalPage, legalMetadata } from "@/components/LegalPage";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  return legalMetadata("refunds", (await params).locale);
}

export default async function Page({ params }: Props) {
  return <LegalPage doc="refunds" locale={(await params).locale} />;
}
