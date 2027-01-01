"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Bot, Boxes, FileText, GitFork, Layers, LayoutGrid, Search, X } from "lucide-react";
import { useMessages, useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { Rate } from "@/components/gateway/common";
import { free, targetUrl, validSearch, type Target } from "@/lib/gateway/target";

type LinkItem = [string, string, typeof Bot, ReactNode?];
type Result = { slug: string; name: string };
type Hits = { items: Target[]; projects?: Result[]; skills?: Result[]; partial?: boolean };

export function QuickSearch({ items, close }: { items: LinkItem[]; close: () => void }) {
  const t = useTranslations("Gateway"),
    h = useTranslations("Header");
  const f = useTranslations("Footer"),
    c = useTranslations("Components"),
    docs = useTranslations("Docs");
  const scenarios = useMessages().Scenarios as Record<string, string>;
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const [hits, setHits] = useState<Hits>();
  const q = composing ? "" : query.trim();
  const valid = validSearch(q);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!q || !valid) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/catalog?include=community&limit=5&q=${encodeURIComponent(q)}`, {
          cache: "no-store",
          signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(6000)]),
        });
        if (!response.ok) throw new Error();
        const data: Hits = await response.json();
        if (!ctrl.signal.aborted) setHits(data);
      } catch {
        if (!ctrl.signal.aborted) setHits({ items: [], partial: true });
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, valid]);

  const encoded = encodeURIComponent(q);
  const scoped: LinkItem[] = [
    [`/catalog?q=${encoded}`, t("catalog"), Boxes],
    [`/agents?q=${encoded}`, h("agents"), Bot],
    [`/agents?kind=PROJECT&q=${encoded}`, h("projects"), GitFork],
    [`/skills?q=${encoded}`, h("skills"), Layers],
  ];
  const matches = (label: string) => label.toLowerCase().includes(q.toLowerCase());
  const guides = ["quickstart", "authentication", "discovery", "gateway", "mcp", "errors", "limits"];
  const navigation: LinkItem[] = [
    ...guides
      .filter((id) => matches(id) || matches(docs(id + "Title")))
      .map((id): LinkItem => ["/docs#" + id, docs(id + "Title"), FileText, h("docs")]),
    ...Object.entries(scenarios)
      .filter(([slug, name]) => matches(name) || matches(slug))
      .map(([slug, name]): LinkItem => ["/scenarios/" + slug, name, LayoutGrid, f("scenarios")]),
    ...items.filter(([, label]) => matches(label)),
  ];
  const groups: [string, LinkItem[]][] =
    q && valid
      ? [
          [
            t("catalog"),
            (hits?.items ?? []).map(
              (item): LinkItem => [
                targetUrl(item),
                item.name,
                item.kind === "model" ? Boxes : Bot,
                <>
                  {t(item.kind)} · <Rate item={item} />
                  {!free(item) &&
                    (item.kind === "model" ? " · " + t("million") : item.price.amount ? " · " + t("perCall") : "")}
                </>,
              ]
            ),
          ],
          [
            h("projects"),
            (hits?.projects ?? []).map(
              ({ slug, name }): LinkItem => [
                "/agents/" + encodeURIComponent(slug),
                name,
                GitFork,
                c("agentSelfHost"),
              ]
            ),
          ],
          [
            h("skills"),
            (hits?.skills ?? []).map(
              ({ slug, name }): LinkItem => ["/skills/" + encodeURIComponent(slug), name, Layers, t("local")]
            ),
          ],
          [f("resources"), navigation.slice(0, 6)],
          [h("searchScope"), scoped],
        ]
      : [["", items]];
  return (
    <dialog
      ref={ref}
      className="site-dialog"
      aria-label={t("searchAll")}
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || composing) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, .site-results a"));
        const pos = targets.indexOf(event.target as HTMLElement);
        if (pos < 0) return;
        event.preventDefault();
        targets[(pos + (event.key === "ArrowUp" ? -1 : 1) + targets.length) % targets.length]?.focus();
      }}
    >
      <div className="site-search-body">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (composing || !valid || !q) return;
            ref.current?.querySelector("a")?.click();
          }}
        >
          <Search size={19} />
          <input
            autoFocus
            type="search"
            maxLength={120}
            value={query}
            onChange={(e) => {
              if (query.trim() !== e.target.value.trim()) setHits(undefined);
              setQuery(e.target.value);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(e) => {
              setQuery(e.currentTarget.value);
              setComposing(false);
            }}
            aria-label={h("search")}
            placeholder={t("searchAll")}
            autoComplete="off"
          />
          <button type="button" onClick={close} aria-label={h("closeMenu")}>
            <X size={18} />
          </button>
        </form>
        <div className="site-results" aria-busy={!!(q && valid && !hits)}>
          {!valid ? (
            <p role="alert">{t("safeSearch")}</p>
          ) : (
            groups.map(
              ([title, links]) =>
                links.length > 0 && (
                  <section key={title} aria-label={title || t("searchAll")}>
                    {title && <h2>{title}</h2>}
                    {links.map(([href, label, Icon, note]) => (
                      <Link key={href} href={href} prefetch={false} onClick={close}>
                        <Icon size={17} />
                        <span dir="auto">
                          {label}
                          {note && <small dir="auto">{note}</small>}
                        </span>
                        <ArrowUpRight size={16} />
                      </Link>
                    ))}
                  </section>
                )
            )
          )}
          {hits?.partial && <p role="status">{t("partial")}</p>}
        </div>
      </div>
    </dialog>
  );
}
