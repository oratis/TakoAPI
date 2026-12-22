import type { Metadata } from "next";
import { getFormatter, getTranslations, setRequestLocale } from "next-intl/server";
import { LEGAL_UPDATED, OPERATOR, legalText, type LegalDoc } from "@/lib/legal";
import { localizedAlternates } from "@/lib/seo";

const KEYS = {
  terms: { title: "termsTitle", description: "termsDescription" },
  privacy: { title: "privacyTitle", description: "privacyDescription" },
  refunds: { title: "refundsTitle", description: "refundsDescription" },
} as const;

export async function legalMetadata(doc: LegalDoc, locale: string): Promise<Metadata> {
  const t = await getTranslations({ locale, namespace: "Legal" });
  return {
    title: t(KEYS[doc].title),
    description: t(KEYS[doc].description),
    alternates: localizedAlternates(locale, `/${doc}`),
    ...(OPERATOR ? {} : { robots: { index: false, follow: true } }),
  };
}

export async function LegalPage({ doc, locale }: { doc: LegalDoc; locale: string }) {
  setRequestLocale(locale);
  const t = await getTranslations("Legal");
  const format = await getFormatter();
  const { lang, sections } = legalText(doc, locale);
  const updated = format.dateTime(new Date(`${LEGAL_UPDATED}T00:00:00Z`), {
    dateStyle: "long",
    timeZone: "UTC",
  });

  return (
    <article className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <h1 className="text-3xl font-bold">{t(KEYS[doc].title)}</h1>
      <p className="text-sm text-gray-600 mt-3">{t("lastUpdated", { date: updated })}</p>
      {locale !== "en" && <p className="text-sm text-gray-600 mt-1">{t("languageNotice")}</p>}
      {!OPERATOR && (
        <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {t("operatorPending")}
        </p>
      )}
      {/* The body may be in another language, and direction, than the page around it. */}
      <div lang={lang} dir="ltr">
        {sections.map((section) => (
          <section key={section.heading} className="mt-8">
            <h2 className="text-lg font-semibold text-gray-900">{section.heading}</h2>
            {section.body.map((paragraph) => (
              <p key={paragraph} className="mt-3 text-gray-700 leading-relaxed">
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </div>
    </article>
  );
}
