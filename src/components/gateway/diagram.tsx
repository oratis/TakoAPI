"use client";
import { Activity, Bot, CodeXml, Terminal } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { targetUrl, forTarget, type Target } from "@/lib/gateway/target";
import { Examples } from "./examples";
import { Tako } from "./logo";
import { Arrow, Mark } from "./common";

export function Diagram({ items, play }: { items: Target[]; play: boolean }) {
  const t = useTranslations("Gateway"),
    h = useTranslations("Header");
  const [code, setCode] = useState(false);
  const selected = items[0];
  const sources = [
    { Icon: Terminal, label: t("apps"), protocol: "OpenAI" },
    { Icon: CodeXml, label: t("assistant"), protocol: "MCP" },
    { Icon: Bot, label: h("agents"), protocol: "A2A" },
  ];
  const slots = items.length === 1 ? [100] : items.length === 2 ? [64, 136] : [26, 100, 174];
  return (
    <section className="gateway">
      <div className="line">
        <strong className="flex">
          <Activity size={18} className="ico" />
          {t("path")}
        </strong>
        <div className="switch">
          <button type="button" aria-pressed={!code} onClick={() => setCode(false)}>
            {t("routing")}
          </button>
          <button type="button" aria-pressed={code} onClick={() => setCode(true)}>
            {t("sample")}
          </button>
        </div>
      </div>
      <div id="visual">
        {code ? (
          <Examples item={selected} />
        ) : (
          <div className="network" dir="ltr">
            <div className="sources">
              {sources.map(({ Icon, label, protocol }) => (
                <div key={protocol}>
                  <Icon className="ico" size={20} />
                  <strong dir="auto">{label}</strong>
                  <small>{protocol}</small>
                </div>
              ))}
            </div>
            <div className="wires" aria-hidden>
              <svg viewBox="0 0 500 200" preserveAspectRatio="none">
                {[26, 100, 174].map((y, i) => {
                  const end = slots[i];
                  const d = `M0 ${y} C160 ${y} 90 100 250 100${end ? ` S340 ${end} 500 ${end}` : ""}`;
                  return (
                    <Fragment key={y}>
                      <path d={d} />
                      <path d={d} className="flow" />
                    </Fragment>
                  );
                })}
              </svg>
              <div className="hub">
                <Tako size={33} />
                <strong>TakoAPI</strong>
              </div>
            </div>
            <div className="sinks">
              {items.map((item) => (
                <Link key={item.id} href={targetUrl(item)} title={item.name}>
                  <Mark item={item} />
                  <strong dir="auto">{item.name}</strong>
                  {(item.kind === "model" || item.health === "ok") && <i />}
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="line sub">
        <span>{t("steps")}</span>
        <Link href={play && selected.runnable ? forTarget("/playground", selected.id) : targetUrl(selected)}>
          {play && selected.runnable ? t("playground") : selected.name} <Arrow />
        </Link>
      </div>
    </section>
  );
}
