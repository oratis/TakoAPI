import { LegalPage, legalMetadata } from "@/components/LegalPage";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  return legalMetadata("privacy", (await params).locale);
}

export default async function Page({ params }: Props) {
  return <LegalPage doc="privacy" locale={(await params).locale} />;
}
