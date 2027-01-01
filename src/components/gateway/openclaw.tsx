import { getTranslations } from "next-intl/server";
import { openClawFeed } from "@/lib/openclaw-feed";
import { Link } from "@/i18n/navigation";
import { CopyButton } from "./copy";

export async function OpenClaw({ compact = false }: { compact?: boolean }) {
  const t = await getTranslations("Gateway");
  const body = await openClawFeed(compact ? 12 : 28).catch(() => null);
  if (body === null) return compact ? null : <p role="alert">{t("partial")}</p>;
  const content = (
    <div className="codebox" dir="ltr">
      <div className="line">
        <a href="/api/openclaw-feed" target="_blank" rel="noopener noreferrer" className="link">
          /api/openclaw-feed ↗
        </a>
        <CopyButton value={body} />
      </div>
      <pre tabIndex={0} className="whitespace-pre-wrap break-words">
        <code>{body}</code>
      </pre>
    </div>
  );
  return compact ? (
    <details className="mt-5">
      <summary>{t("openclaw")}</summary>
      <p>{t("openclawHint")}</p>
      {content}
      <Link href="/openclaw" className="link">
        {t("openclaw")} ↗
      </Link>
    </details>
  ) : (
    content
  );
}
