"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { forTarget, type Target } from "@/lib/gateway/target";
import { SITE_URL } from "@/lib/seo";
import { TargetSelect, useService } from "./select";
import { Examples } from "./examples";
import { CopyButton } from "./copy";
import { Empty, Rate } from "./common";

export function Quickstart({ targets, partial, play }: { targets: Target[]; partial: boolean; play: boolean }) {
  const t = useTranslations("Gateway");
  const { selected, choose } = useService(targets);
  if (!selected)
    return (
      <div className="gw">
        <Empty missing={!!targets.length} partial={partial} />
      </div>
    );
  return (
    <div className="gw">
      <TargetSelect selected={selected} targets={targets} choose={choose} />
      <div className="facts">
        <div className="line copyable">
          <span>API ID</span>
          <code dir="ltr">{selected.id}</code>
          <CopyButton value={selected.id} />
        </div>
        <div className="line">
          <span>{t(selected.kind === "model" ? "million" : "pricing")}</span>
          <b>
            <Rate item={selected} />
          </b>
        </div>
      </div>
      <Examples item={selected} />
      <div className="actions mt-4">
        {play && selected.runnable && (
          <Link className="btn black" href={forTarget("/playground", selected.id)}>
            {t("playground")} ↗
          </Link>
        )}
        <Link className="link" href={forTarget("/pricing", selected.id)}>
          {t("estimate")}
        </Link>
        <Link className="link" href={selected.kind === "model" ? "#models" : "#gateway"}>
          {t(selected.kind)} ↓
        </Link>
      </div>
    </div>
  );
}

export function ModelReference() {
  const t = useTranslations("Gateway");
  const code = `curl ${SITE_URL}/v1/models -H "Authorization: Bearer $TAKO_KEY"`;
  return (
    <section id="models" className="gw panel scroll-mt-24">
      <h3>{t("model")} · OpenAI</h3>
      <p>{t("modelHelp")}</p>
      <div className="codebox" dir="ltr">
        <div className="line">
          <b>GET /v1/models</b>
          <CopyButton value={code} code />
        </div>
        <pre tabIndex={0}>
          <code>{code}</code>
        </pre>
      </div>
      <h3 className="mt-5 break-words">
        <bdi>POST /v1/chat/completions</bdi>
      </h3>
      <div className="facts">
        <div className="line">
          <span>{t("prompt")}</span>
          <code>messages[].content · string</code>
        </div>
        <div className="line">
          <span>role</span>
          <code>user / assistant / system / developer</code>
        </div>
        <div className="line">
          <span>{t("outputLimit")}</span>
          <code>max_tokens / max_completion_tokens</code>
        </div>
        <div className="line">
          <span>{t("revision")}</span>
          <code>X-Tako-Price-Revision</code>
        </div>
        <div className="line">
          <span>{t("hold")}</span>
          <code>X-Tako-Max-USD</code>
        </div>
        <div className="line">
          <span>{t("requests")}</span>
          <code>Idempotency-Key</code>
        </div>
        <div className="line">
          <span>{t("settlement")}</span>
          <code>X-Tako-Settlement</code>
        </div>
        <div className="line">
          <span>{t("requestId")}</span>
          <code>X-Request-Id</code>
        </div>
      </div>
      <p>{t("streamHint")}</p>
      <p>{t("retryHint")}</p>
      <p>{t("holdHint")}</p>
      <div className="facts">
        {[
          ["402", "insufficient"],
          ["409", "expired"],
          ["429", "limited"],
          ["502 / 503 / 504", "error"],
        ].map(([code, key]) => (
          <div key={code} className="line">
            <code>{code}</code>
            <span>{t(key)}</span>
          </div>
        ))}
      </div>
      <Link className="link" href="/dashboard?tab=logs">
        {t("logs")} ↗
      </Link>
    </section>
  );
}
