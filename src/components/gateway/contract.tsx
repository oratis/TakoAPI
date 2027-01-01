import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { forTarget, free, type Target } from "@/lib/gateway/target";
import { Arrow, Rate } from "./common";
import { CopyButton } from "./copy";
import { Examples } from "./examples";
import { ActivationLink } from "@/components/dashboard/activation-link";

export function TargetActions({ item, play }: { item: Target; play: boolean }) {
  const t = useTranslations("Gateway"),
    h = useTranslations("Header"),
    d = useTranslations("Dashboard");
  return (
    <div className="actions">
      {play && item.runnable ? (
        <Link className="btn black" href={forTarget("/playground", item.id)}>
          {free(item) ? d("tryFree") : t("playground")} <Arrow />
        </Link>
      ) : (
        <ActivationLink
          source={item.kind}
          destination={forTarget("/dashboard?tab=keys", item.id)}
          className="btn black"
        >
          {h("getApiKey")}
        </ActivationLink>
      )}
      <Link className="btn" href={forTarget("/pricing", item.id)}>
        {t("estimate")}
      </Link>
      <Link className="link" href={forTarget("/docs", item.id) + "#quickstart"}>
        {h("docs")} <Arrow />
      </Link>
    </div>
  );
}

export function Contract({ item }: { item: Target }) {
  const t = useTranslations("Gateway"),
    ad = useTranslations("AgentDetail"),
    d = useTranslations("Dashboard");
  return (
    <div className="two">
      <section>
        <h2>{item.name}</h2>
        <p dir="auto">{item.description}</p>
        <div className="facts">
          <div className="line copyable">
            <span>API ID</span>
            <code>{item.id}</code>
            <CopyButton value={item.id} />
          </div>
          <div className="line">
            <span>{ad("protocols")}</span>
            <b>{item.protocols.map((x) => (x === "OPENAI_COMPAT" ? "OpenAI" : x)).join(" · ")}</b>
          </div>
          {item.kind === "model" ? (
            <>
              <div className="line">
                <span>
                  {t("input")} / {t("output")}
                </span>
                <b>{t("text")}</b>
              </div>
              <div className="line">
                <span>{t("context")}</span>
                <b>{item.contextTokens.toLocaleString("en")} tokens</b>
              </div>
              <div className="line">
                <span>{t("outputLimit")}</span>
                <b>{item.maxOutputTokens.toLocaleString("en")} tokens</b>
              </div>
            </>
          ) : (
            <div className="line">
              <span>A2A</span>
              <b>{item.version}</b>
            </div>
          )}
          <div className="line">
            <span>{ad("streaming")}</span>
            <b>{ad(item.streaming ? "yes" : "no")}</b>
          </div>
          <div className="line">
            <span>{t(item.kind === "model" ? "million" : "perCall")}</span>
            <b>
              <Rate item={item} />
            </b>
          </div>
        </div>
      </section>
      <div>
        <h2>{t("sample")}</h2>
        <p>{item.kind === "model" ? t("modelHelp") : d("quickstartHint")}</p>
        <Examples item={item} />
        <small>
          {t("revision")} · {item.revision}
        </small>
      </div>
    </div>
  );
}
