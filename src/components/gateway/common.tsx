import { ArrowRight, Bot, Box, Braces, Cpu, Layers, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { free, targetUrl, forTarget, type Target } from "@/lib/gateway/target";
import { formatUsd } from "@/lib/gateway/prices";

export function Arrow() {
  return <ArrowRight aria-hidden size={17} className="ico rtl:rotate-180" />;
}

export function Mark({ item }: { item: Target }) {
  const index = Array.from(item.id).reduce((n, c) => n + c.charCodeAt(0), 0) % 4;
  const [Icon, tone] =
    item.kind === "agent"
      ? ([Bot, index % 2 ? "blue" : "green"] as const)
      : (
          [
            [Sparkles, "violet"],
            [Layers, "blue"],
            [Braces, "orange"],
            [Cpu, "green"],
          ] as const
        )[index];
  return (
    <span aria-hidden className={"mark " + tone}>
      <Icon size={23} strokeWidth={1.7} />
    </span>
  );
}

export function Rate({ item }: { item: Target }) {
  const t = useTranslations("Gateway"),
    a = useTranslations("Agents");
  if (free(item)) return <>{a("pricingFree")}</>;
  if (item.kind === "model")
    return (
      <>
        {formatUsd(item.price.input)} {t("input")} · {formatUsd(item.price.output)} {t("output")}
      </>
    );
  return (
    <>
      {item.price.amount
        ? formatUsd(item.price.amount)
        : t(item.collector === "upstream" ? "upstream" : "unknown")}
    </>
  );
}

export function TargetCard({ item }: { item: Target }) {
  const t = useTranslations("Gateway"),
    a = useTranslations("AgentDetail");
  return (
    <Link className="card" href={targetUrl(item)}>
      <div className="flex">
        <Mark item={item} />
        <div className="min-w-0">
          <h3 dir="auto">{item.name}</h3>
          <small>
            {item.provider} · {t(item.kind)}
          </small>
        </div>
        <Arrow />
      </div>
      <p dir="auto" className="line-clamp-2">
        {item.description}
      </p>
      <div className="chips">
        <span className="tag">
          {item.kind === "model" ? item.contextTokens.toLocaleString("en") + " tokens" : "A2A " + item.version}
        </span>
        {item.streaming && <span className="tag">{a("streaming")}</span>}
      </div>
      <div className="line">
        <strong>
          <Rate item={item} />
        </strong>
        <small>{item.kind === "model" ? t("million") : item.price.amount ? t("perCall") : ""}</small>
      </div>
    </Link>
  );
}

export function SectionTitle({
  title,
  body,
  href,
  label,
}: {
  title: string;
  body?: string;
  href?: string;
  label?: string;
}) {
  return (
    <div className="sectionhead">
      <div>
        <h2>{title}</h2>
        {body && <p>{body}</p>}
      </div>
      {href && (
        <Link className="btn" href={href}>
          {label} <Arrow />
        </Link>
      )}
    </div>
  );
}
export function Intro({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div className="intro">
      <div>
        <h1>{title}</h1>
        {body && <p>{body}</p>}
      </div>
      {children}
    </div>
  );
}
export function Empty({ missing = false, partial = false }: { missing?: boolean; partial?: boolean }) {
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  return (
    <div className="blank" role="status">
      <Box size={25} className="mx-auto" />
      <p>{t(partial ? "partial" : missing ? "unavailable" : "noData")}</p>
      <Link className="btn" href="/catalog">
        {t("browse")} <Arrow />
      </Link>{" "}
      <Link className="btn" href="/community">
        {t("community")}
      </Link>
      {partial && (
        <>
          {" "}
          <a className="btn" href="">
            {d("retry")}
          </a>
        </>
      )}
    </div>
  );
}

export function DataTable({
  columns,
  rows,
  caption,
}: {
  columns: string[];
  rows: { id: string; cells: React.ReactNode[] }[];
  caption: string;
}) {
  return (
    <div className="table">
      <table aria-label={caption}>
        <thead>
          <tr>
            {columns.map((c, i) => (
              <th scope="col" key={i}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {r.cells.map((cell, i) => (
                <td key={i} data-th={columns[i]}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PriceTable({ items, play = true }: { items: Target[]; play?: boolean }) {
  const t = useTranslations("Gateway");
  const d = useTranslations("Dashboard");
  const actions = useTranslations("Admin")("colActions");
  return (
    <div className="price-tables">
      {(["model", "agent"] as const).map((kind) => {
        const group = items.filter((item) => item.kind === kind);
        if (!group.length) return null;
        const columns = [
          t("target"),
          t("provider"),
          ...(kind === "model" ? [t("input") + " / 1M", t("output") + " / 1M"] : [t("perCall")]),
          actions,
        ];
        return (
          <DataTable
            key={kind}
            columns={columns}
            caption={t("pricing") + " · " + t(kind)}
            rows={group.map((item) => ({
              id: item.id,
              cells: [
                <Link className="flex" key="name" href={targetUrl(item)}>
                  <Mark item={item} />
                  <bdi>{item.name}</bdi>
                </Link>,
                item.provider,
                ...(item.kind === "model"
                  ? [formatUsd(item.price.input), formatUsd(item.price.output)]
                  : [<Rate key="rate" item={item} />]),
                play && item.runnable ? (
                  <Link key="play" href={forTarget("/playground", item.id)}>
                    {free(item) ? d("tryFree") : t("playground")}
                  </Link>
                ) : (
                  <Link key="view" href={targetUrl(item)}>
                    {t("details")}
                  </Link>
                ),
              ],
            }))}
          />
        );
      })}
    </div>
  );
}
