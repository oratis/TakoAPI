"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Bot, Box, GitFork, Layers, LayoutGrid, Search, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { filterTargets, validSearch, free, type Target } from "@/lib/gateway/target";
import { Arrow, Empty, Intro, TargetCard } from "./common";

const pageSize = 12;
export function Catalog({ targets, partial }: { targets: Target[]; partial: boolean }) {
  const params = useSearchParams();
  const t = useTranslations("Gateway"),
    a = useTranslations("Agents"),
    sc = useTranslations("Scenarios"),
    footer = useTranslations("Footer"),
    h = useTranslations("Header"),
    ad = useTranslations("AgentDetail");
  const [draft, setDraft] = useState<string | null>(null);
  const query = draft ?? params.get("q") ?? "";
  const visible = filterTargets(targets, new URLSearchParams(params));
  const last = Math.max(1, Math.ceil(visible.length / pageSize));
  const page = Math.max(1, Math.min(last, Math.floor(Number(params.get("page")) || 1)));
  function set(name: string, value: string, push = false) {
    const next = new URLSearchParams(params);
    if (name === "type" && value === "model") next.delete("scenario");
    if (name === "scenario" && value && next.get("type") === "model") next.set("type", "agent");
    if (name !== "page") next.delete("page");
    if (!value) next.delete(name);
    else next.set(name, value);
    const url = location.pathname + (next.size ? "?" + next.toString() : "");
    if (push) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
    if (name === "q") setDraft(null);
  }
  function reset() {
    setDraft(null);
    history.pushState(null, "", location.pathname);
  }
  function facet(key: string, label: string, items: string[][]) {
    if (!items.length) return null;
    return (
      <label>
        {label}
        <select value={params.get(key) ?? ""} onChange={(e) => set(key, e.target.value, true)}>
          <option value="">{a("all")}</option>
          {items.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const providers = [...new Set(targets.map((t) => t.provider))].sort();
  const scenarios = [...new Set(targets.flatMap((t) => (t.kind === "agent" ? t.scenarios : [])))].sort();
  const protocols = [...new Set(targets.flatMap((t) => t.protocols))];
  const buttons = [
    { label: a("all"), Icon: LayoutGrid, value: "", active: true },
    { label: t("model"), Icon: Box, value: "model", active: targets.some((x) => x.kind === "model") },
    { label: t("agent"), Icon: Bot, value: "agent", active: targets.some((x) => x.kind === "agent") },
  ];
  if (!targets.length)
    return (
      <>
        <Intro title={t("catalog")} />
        <Empty partial={partial} />
      </>
    );
  const changeQuery = (text: string) => {
    if (validSearch(text)) set("q", text);
    else setDraft(text);
  };
  return (
    <>
      <Intro title={t("catalog")} body={t("runAnswer")}>
        <div className="search">
          <Search size={19} />
          <input
            type="search"
            maxLength={120}
            aria-label={t("search")}
            placeholder={t("search")}
            value={query}
            onChange={(e) => {
              if ((e.nativeEvent as InputEvent).isComposing) setDraft(e.target.value);
              else changeQuery(e.target.value);
            }}
            onCompositionEnd={(e) => changeQuery(e.currentTarget.value)}
          />
        </div>
      </Intro>
      {!validSearch(query) && <p role="alert">{t("safeSearch")}</p>}
      {partial && <p role="alert">{t("partial")}</p>}
      <div className="split">
        <aside>
          <div className="sidehead">{t("type")}</div>
          <div className="rail">
            {buttons
              .filter((b) => b.active)
              .map(({ label, value, Icon }) => (
                <button
                  key={value}
                  aria-pressed={(params.get("type") ?? "") === value}
                  onClick={() => set("type", value, true)}
                >
                  <Icon size={17} />
                  {label}
                </button>
              ))}
            {targets.some(free) && (
              <button
                aria-pressed={params.get("price") === "free"}
                onClick={() => set("price", params.get("price") === "free" ? "" : "free", true)}
              >
                <Sparkles size={17} />
                {a("pricingFree")}
              </button>
            )}
          </div>
          <div className="gateway-facets">
            {facet(
              "scenario",
              footer("scenarios"),
              scenarios.map((slug) => [slug, sc(slug)])
            )}
            {providers.length > 1 &&
              facet(
                "provider",
                t("provider"),
                providers.map((p) => [p, p])
              )}
            {facet(
              "protocol",
              ad("protocols"),
              protocols.map((p) => [p, p === "OPENAI_COMPAT" ? "OpenAI" : p])
            )}
            {targets.some((x) => !free(x)) &&
              facet("price", t("pricing"), [
                ...(targets.some(free) ? [["free", a("pricingFree")]] : []),
                ...(targets.some((x) => !free(x) && x.collector === "platform") ? [["paid", t("paid")]] : []),
                ...(targets.some((x) => x.collector === "upstream") ? [["upstream", t("upstream")]] : []),
              ])}
            {targets.some((x) => x.streaming) &&
              facet("stream", ad("streaming"), [
                ["1", ad("yes")],
                ["0", ad("no")],
              ])}
            {params.size > 0 && (
              <button className="btn" onClick={reset}>
                {a("clearAll")}
              </button>
            )}
          </div>
          <div className="sidehead muted">{t("local")}</div>
          <nav className="rail">
            <Link href="/agents?kind=PROJECT">
              <GitFork size={17} />
              {h("projects")}
            </Link>
            <Link href="/skills">
              <Layers size={17} />
              {h("skills")}
            </Link>
          </nav>
        </aside>
        <section>
          <div className="line">
            <strong aria-live="polite">{visible.length.toLocaleString()} API</strong>
            <div className="actions">
              <select
                className="gateway-sort"
                aria-label={a("sortLabel")}
                value={params.get("sort") ?? ""}
                onChange={(e) => set("sort", e.target.value, true)}
              >
                <option value="">{t("sortDefault")}</option>
                <option value="name">A–Z</option>
              </select>
              <Link href="/pricing">
                {t("compare")} <Arrow />
              </Link>
            </div>
          </div>
          <div className="cards">
            {visible.slice((page - 1) * pageSize, page * pageSize).map((item) => (
              <TargetCard item={item} key={item.id} />
            ))}
            {!visible.length && (
              <div className="blank">
                <h3>{t("empty")}</h3>
                <button className="btn" onClick={reset}>
                  {a("clearAll")}
                </button>{" "}
                <Link className="btn" href="/community">
                  {t("community")}
                </Link>
              </div>
            )}
          </div>
          {last > 1 && (
            <nav className="actions mt-6" aria-label={a("paginationLabel")}>
              {[page - 1, page + 1].map((n, i) => (
                <button
                  key={i}
                  disabled={n <= 0 || n > last}
                  className="btn"
                  onClick={() => {
                    set("page", String(n), true);
                    window.scrollTo({ top: 0 });
                  }}
                >
                  {a(i ? "next" : "prev")}
                </button>
              ))}
              <span>
                {page} / {last}
              </span>
            </nav>
          )}
        </section>
      </div>
    </>
  );
}
