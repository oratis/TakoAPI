import { LegalPage, legalMetadata } from "@/components/LegalPage";

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  return legalMetadata("terms", (await params).locale);
}

export default async function Page({ params }: Props) {
  return <LegalPage doc="terms" locale={(await params).locale} />;
}
