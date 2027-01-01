"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { DataTable } from "@/components/gateway/common";
import { DetailSummary, Dialog, Failure, ResultBadge, usePrivate, type KeyRow } from "@/components/gateway/client";
import type { RequestDetail, RequestRow, UsageReport } from "@/lib/gateway/records";
import { forTarget, safeValue } from "@/lib/gateway/target";
import { Stats, stamp } from "./stats";

function filters(params: URLSearchParams) {
  const result = new URLSearchParams();
  for (const k of ["target", "key", "from", "until", "type", "outcome", "id"]) {
    const value = params.get(k);
    if (value && safeValue(value)) result.set(k, value);
  }
  return result;
}

export function RequestTable({ items }: { items: RequestRow[] }) {
  const d = useTranslations("Dashboard"),
    t = useTranslations("Gateway");
  const params = useSearchParams();
  if (!items.length) return <div className="blank">{t("noRecords")}</div>;
  return (
    <DataTable
      caption={t("logs")}
      columns={[t("requestId"), t("target"), d("tableStatus"), d("tableLatency"), d("tableCost")]}
      rows={items.map((row) => {
        const next = new URLSearchParams(params);
        next.set("tab", "logs");
        next.set("request", row.id);
        return {
          id: row.id,
          cells: [
            <div className="cell" key="id">
              <Link href={"/dashboard?" + next.toString()} scroll={false} title={row.id} aria-label={row.id}>
                <bdi>{row.id.slice(0, 12)}…</bdi>
              </Link>
              <small>{stamp(row.createdAt)}</small>
            </div>,
            <div className="cell" key="name">
              <bdi>{row.name}</bdi>
              <small>
                {row.protocol === "OPENAI_COMPAT" ? "OpenAI" : row.protocol}
                {row.streaming ? " · SSE" : ""}
              </small>
            </div>,
            <div className="cell" key="state">
              <ResultBadge outcome={row.outcome} />
              <small>
                {row.status} {row.taskState === "submitted" || row.taskState === "working" ? row.taskState : ""}
              </small>
            </div>,
            row.latencyMs != null ? row.latencyMs + " ms" : "—",
            <div className="cell" key="bill">
              {row.collector === "upstream"
                ? t("upstream")
                : row.collector === "x402"
                  ? "x402"
                  : row.settlement === "REVIEW"
                    ? t("review")
                    : row.settlement === "RESERVED"
                      ? t("held")
                      : "$" + (row.billedUsd ?? "0.000000")}
              {row.inputTokens != null && (
                <small>
                  {row.inputTokens} / {row.outputTokens} tokens
                </small>
              )}
            </div>,
          ],
        };
      })}
    />
  );
}

function LogDetail({ id, close, play }: { id: string; close: () => void; play: boolean }) {
  const q = usePrivate<RequestDetail>("/api/invocations/" + encodeURIComponent(id));
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  const row = q.data;
  return (
    <Dialog title={t("details")} close={close}>
      {q.loading ? (
        <div className="gateway-skeleton" aria-busy="true" />
      ) : !row ? (
        <Failure retry={q.reload} />
      ) : (
        <>
          <h3>{row.name}</h3>
          <p>
            <bdi>{row.target}</bdi> · {row.protocol} · {row.source} · {row.prefix ? row.prefix + "…" : "—"}
          </p>
          <small>
            {stamp(row.createdAt)} {row.finishedAt && " → " + stamp(row.finishedAt)}{" "}
            {row.region && " · " + row.region}
          </small>
          <DetailSummary row={row} />
          <div className="facts">
            {row.priceRef && (
              <div className="line">
                <span>{t("revision")}</span>
                <code>{row.priceRef}</code>
              </div>
            )}
            {row.quotedUsd && (
              <div className="line">
                <span>{t("hold")}</span>
                <b>${row.quotedUsd}</b>
              </div>
            )}
            {row.inputUsd && (
              <div className="line">
                <span>{t("million")}</span>
                <b>
                  {row.inputUsd} / {row.outputUsd} USD
                </b>
              </div>
            )}
            {row.reason && (
              <div className="line">
                <span>{d("tableStatus")}</span>
                <b>{row.reason}</b>
              </div>
            )}
            {row.ledger.map((e) => (
              <div key={e.id} className="line">
                <span>
                  {t("ledger")} · <bdi>{e.id}</bdi>
                </span>
                <b>{e.amountUsd} USD</b>
              </div>
            ))}
          </div>
          <div className="actions">
            {play && (
              <Link className="btn black" href={forTarget("/playground", row.target)}>
                {t("playground")}
              </Link>
            )}
            <Link className="btn" href="/dashboard?tab=billing">
              {d("billing")}
            </Link>
            <button className="btn" onClick={q.reload}>
              {t("refresh")}
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function History({ tab, play, hasModels }: { tab: "usage" | "logs"; play: boolean; hasModels: boolean }) {
  const params = useSearchParams();
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard"),
    a = useTranslations("Agents");
  const query = filters(params);
  const recent = tab === "logs",
    cursor = params.get("cursor");
  const request = params.get("request");
  const [warning, setWarning] = useState<"safeSearch" | "dateRange" | null>(null);
  const keys = usePrivate<{ keys: KeyRow[] }>("/api/keys");
  const summary = usePrivate<UsageReport>("/api/usage/v2?" + query, !recent);
  const logs = usePrivate<{ items: RequestRow[]; next: string | null }>(
    "/api/invocations?" + query + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    recent
  );
  const active = recent ? logs : summary;
  function navigate(next: URLSearchParams, replace = false) {
    const url = location.pathname + "?" + next;
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }
  function close() {
    const next = new URLSearchParams(params);
    next.delete("request");
    navigate(next, true);
  }
  const [now] = useState(() => Date.now());
  const defaultUntil = new Date(now + 86400000).toISOString().slice(0, 10);
  const defaultFrom = new Date(now - 13 * 86400000).toISOString().slice(0, 10);
  return (
    <>
      {warning && (
        <p role="alert" className="error">
          {t(warning)}
        </p>
      )}
      <form
        key={query.toString()}
        className="history-filters"
        onSubmit={(e) => {
          e.preventDefault();
          const next = new URLSearchParams({ tab });
          const form = new FormData(e.currentTarget);
          for (const [k, v] of form.entries()) {
            const value = String(v).trim();
            if (!safeValue(value)) return setWarning("safeSearch");
            if (value) next.set(k, value);
          }
          const span = Date.parse(next.get("until")!) - Date.parse(next.get("from")!);
          if (!Number.isFinite(span) || span <= 0 || span > 92 * 86400000) return setWarning("dateRange");
          setWarning(null);
          navigate(next);
        }}
      >
        <label>
          {t("from")} · UTC
          <input name="from" type="date" required defaultValue={query.get("from") || defaultFrom} />
        </label>
        <label>
          {t("until")} · UTC
          <input name="until" type="date" required defaultValue={query.get("until") || defaultUntil} />
        </label>
        <label>
          {t("type")}
          <select name="type" defaultValue={query.get("type") || ""}>
            <option value="">{a("all")}</option>
            <option value="agent">{t("agent")}</option>
            {hasModels && <option value="model">{t("model")}</option>}
          </select>
        </label>
        <label>
          {d("apiKeys")}
          <select name="key" defaultValue={query.get("key") || ""} key={keys.data?.keys.length}>
            <option value="">{a("all")}</option>
            {keys.data?.keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name} · {k.prefix}…
              </option>
            ))}
            {query.has("key") && !keys.data?.keys.some((k) => k.id === query.get("key")) && (
              <option value={query.get("key")!}>{d("keyFallbackName")}</option>
            )}
          </select>
        </label>
        <label>
          {t("target")}
          <input name="target" placeholder="API ID" defaultValue={query.get("target") ?? ""} maxLength={160} />
        </label>
        <label>
          {d("tableStatus")}
          <select name="outcome" defaultValue={query.get("outcome") || ""}>
            <option value="">{a("all")}</option>
            {["completed", "pending", "failed"].map((k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ))}
          </select>
        </label>
        {recent && (
          <label>
            {t("requestId")}
            <input defaultValue={query.get("id") ?? ""} name="id" maxLength={128} pattern="[a-zA-Z0-9_\-]+" />
          </label>
        )}
        <div className="actions">
          <button type="submit" className="btn black">
            {t("apply")}
          </button>
          <button
            type="button"
            className="link"
            onClick={(e) => {
              setWarning(null);
              e.currentTarget.form?.reset();
              navigate(new URLSearchParams({ tab }));
            }}
          >
            {t("reset")}
          </button>
        </div>
      </form>
      {active.loading && <div className="gateway-skeleton" aria-busy="true" />}
      {!!active.error && <Failure retry={active.reload} />}
      {!!keys.error && <Failure retry={keys.reload} />}
      {!recent && summary.data && <Report data={summary.data} query={query} />}
      {recent && logs.data && (
        <>
          <RequestTable items={logs.data.items} />
          <div className="actions mt-4">
            {cursor && (
              <button className="btn" onClick={() => history.back()}>
                {a("prev")}
              </button>
            )}
            {logs.data.next && (
              <button
                className="btn"
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set("cursor", logs.data!.next!);
                  navigate(next);
                }}
              >
                {a("next")}
              </button>
            )}
            <button className="btn" onClick={logs.reload}>
              {t("refresh")}
            </button>
          </div>
        </>
      )}
      {recent && request && safeValue(request) && <LogDetail id={request} play={play} close={close} />}
    </>
  );
}

function Report({ data, query }: { data: UsageReport; query: URLSearchParams }) {
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  const { totals, days, targets } = data;
  const highest = Math.max(...days.map((day) => day.requests), 1);
  const title = t("dailyRequests");
  function dayLogs(date: string) {
    const next = new URLSearchParams(query);
    next.set("tab", "logs");
    next.set("from", date);
    next.set("until", new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10));
    return "/dashboard?" + next;
  }
  return (
    <>
      <Stats
        values={[
          [t("requests"), String(totals.requests), t("executed") + " · " + totals.executed],
          [t("spend"), "$" + totals.billedUsd],
          ["Tokens", totals.inputTokens == null ? "—" : String(totals.inputTokens + (totals.outputTokens ?? 0))],
        ]}
      />
      <div className="panel mb-7">
        <div className="line">
          <h3>{title}</h3>
          <div className="chart-legend">
            {(["completed", "pending", "failed"] as const).map((status) => (
              <small key={status} className={status}>
                {t(status)} · {totals[status]}
              </small>
            ))}
          </div>
        </div>
        <div className="chart-bars" aria-label={title} role="group">
          {days.map((day) => {
            const label = d("chartDay", { date: day.date, calls: day.requests, errors: day.failed });
            if (!day.requests) return <div key={day.date} title={label} />;
            return (
              <Link
                key={day.date}
                href={dayLogs(day.date)}
                prefetch={false}
                aria-label={label + " · " + t("logs")}
                title={label}
              >
                <i style={{ height: (day.requests / highest) * 100 + "%" }}>
                  <b style={{ height: (day.failed / day.requests) * 100 + "%" }} />
                  <em style={{ height: (day.pending / day.requests) * 100 + "%" }} />
                </i>
              </Link>
            );
          })}
        </div>
        <div className="line">
          <small>{days[0].date}</small>
          <small>{days[days.length - 1].date}</small>
        </div>
        <details>
          <summary>{title} · UTC</summary>
          <DataTable
            caption={title}
            columns={[d("tableWhen"), t("requests"), t("completed"), t("pending"), t("failed"), t("spend")]}
            rows={days.map((day) => ({
              id: day.date,
              cells: [
                day.requests ? (
                  <Link key="date" href={dayLogs(day.date)} prefetch={false}>
                    {day.date} ↗
                  </Link>
                ) : (
                  day.date
                ),
                day.requests,
                day.completed,
                day.pending,
                day.failed,
                "$" + day.billedUsd,
              ],
            }))}
          />
        </details>
      </div>
      {!targets.length ? (
        <div className="blank">{t("noRecords")}</div>
      ) : (
        <DataTable
          columns={[t("target"), t("requests"), t("completed"), t("input") + " / " + t("output"), t("spend")]}
          caption={d("usage")}
          rows={targets.map((row) => {
            const next = new URLSearchParams(query);
            next.set("tab", "logs");
            next.set("target", row.target);
            next.set("from", data.from.slice(0, 10));
            next.set("until", data.until.slice(0, 10));
            return {
              id: row.target,
              cells: [
                <Link key="name" href={"/dashboard?" + next}>
                  {row.name} ↗
                </Link>,
                row.requests,
                row.completed,
                row.inputTokens == null ? "—" : row.inputTokens + " / " + row.outputTokens,
                "$" + row.billedUsd,
              ],
            };
          })}
        />
      )}
    </>
  );
}
