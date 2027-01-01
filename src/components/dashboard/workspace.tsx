"use client";

import { useState, useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Activity, ChartNoAxesColumn, CreditCard, KeyRound, LayoutGrid, RefreshCw, Trash2 } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { trackActivation } from "@/lib/activation-events";
import { type AgentChoice, starterAgent } from "@/lib/first-call";
import { fetchJson } from "@/hooks/useAsync";
import type { RequestRow, UsageReport } from "@/lib/gateway/records";
import { forTarget, signInReturn, safeValue } from "@/lib/gateway/target";
import { CopyButton } from "@/components/gateway/copy";
import { DataTable, SectionTitle } from "@/components/gateway/common";
import { Dialog, Failure, usePrivate, type KeyRow } from "@/components/gateway/client";
import { TopUp, type TopUpInfo } from "./top-up";
import { FirstAgentCall } from "./first-agent-call";
import { Stats, stamp } from "./stats";
import { History, RequestTable } from "./history";

export type BillingData = TopUpInfo & {
  balanceUsd: number;
  heldUsd: number;
  availableUsd: number;
  ledger: {
    id: string;
    type: string;
    amountUsd: number;
    invocationId: string | null;
    createdAt: string;
    note: string | null;
  }[];
};
const usd = (n: number) => "$" + n.toFixed(6);
const tabs = ["overview", "keys", "usage", "logs", "billing"] as const;
const icons = [LayoutGrid, KeyRound, ChartNoAxesColumn, Activity, CreditCard];

export function Workspace({ play, hasModels }: { play: boolean; hasModels: boolean }) {
  const { data: session, status } = useSession(),
    params = useSearchParams();
  const d = useTranslations("Dashboard"),
    t = useTranslations("Gateway"),
    h = useTranslations("Header"),
    a = useTranslations("Auth");
  const tab = params.has("topup") ? "billing" : (tabs.find((k) => k === params.get("tab")) ?? "overview");
  const target = params.get("target");
  const titles = [t("overview"), d("apiKeys"), d("usage"), t("logs"), d("billing")];
  const [timeout, setTimeoutState] = useState(false);
  useEffect(() => {
    if (status === "authenticated") trackActivation("dashboard_ready");
    if (status !== "loading") return;
    const timer = setTimeout(() => setTimeoutState(true), 12000);
    return () => clearTimeout(timer);
  }, [status]);
  if (status === "loading")
    return timeout ? (
      <Failure retry={() => location.reload()} />
    ) : (
      <div className="gateway-skeleton" aria-busy="true" />
    );
  if (!session) {
    const callbackUrl = signInReturn("/dashboard", params);
    return (
      <div className="gw">
        <div className="wrap page">
          <div className="blank">
            <KeyRound className="mx-auto text-violet-700" size={32} />
            <h1 className="mt-4">{d("title")}</h1>
            <p>{d("signInPrompt")}</p>
            <div className="actions justify-center">
              <Link href={{ pathname: "/auth/signup", query: { callbackUrl } }} className="btn black">
                {a("createAccount")}
              </Link>
              <Link href={{ pathname: "/auth/signin", query: { callbackUrl } }} className="btn">
                {h("signIn")}
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="gw" key={session.user?.id}>
      <div className="wrap page console">
        <div className="split">
          <aside>
            <div className="sidehead">{t("workspace")}</div>
            <nav className="rail" aria-label={t("console")}>
              {tabs.map((key, i) => {
                const Icon = icons[i];
                return (
                  <Link
                    key={key}
                    href={i ? "/dashboard?tab=" + key : "/dashboard"}
                    aria-current={tab === key ? "page" : undefined}
                  >
                    <Icon size={17} />
                    <span>{titles[i]}</span>
                    <span className="compact">{titles[i]}</span>
                  </Link>
                );
              })}
            </nav>
          </aside>
          <section key={tab}>
            <div className="sectionhead">
              <div>
                <h1>{titles[tabs.indexOf(tab)]}</h1>
                <p>
                  {t("workspace")} · {session.user?.name || h("account")}
                </p>
              </div>
              {play && (
                <Link
                  className="btn black"
                  href={target && safeValue(target) ? forTarget("/playground", target) : "/playground"}
                >
                  {t("playground")} ↗
                </Link>
              )}
            </div>
            {tab === "billing" ? (
              <Billing />
            ) : tab === "logs" || tab === "usage" ? (
              <History tab={tab} play={play} hasModels={hasModels} />
            ) : (
              <Access overview={tab === "overview"} play={play} />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
function Access({ overview, play }: { overview: boolean; play: boolean }) {
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  const target = useSearchParams().get("target");
  const keys = usePrivate<{ keys: KeyRow[] }>("/api/keys");
  const billing = usePrivate<BillingData>("/api/billing", overview);
  const usage = usePrivate<UsageReport>("/api/usage/v2", overview);
  const recent = usePrivate<{ items: RequestRow[] }>("/api/invocations?limit=5", overview);
  const sample = usePrivate<{ agents: AgentChoice[] }>(
    "/api/agents?kind=HOSTED&protocol=A2A&pricing=free&health=ok&limit=100",
    overview
  );
  const [created, setCreated] = useState<{ id: string; key: string } | null>(null);
  const [confirm, setConfirm] = useState<KeyRow | null>(null);
  const [creating, setCreating] = useState(false),
    [sending, setSending] = useState(false);
  const [error, setError] = useState(false),
    [name, setName] = useState("");
  const [trial, setTrial] = useState(false);
  const creatingNow = useRef(false);
  const refresh = () => {
    keys.reload();
    if (overview) {
      billing.reload();
      usage.reload();
      recent.reload();
      sample.reload();
    }
  };
  async function create() {
    if (creatingNow.current || sending || created) return null;
    creatingNow.current = true;
    setCreating(true);
    setError(false);
    try {
      const issued = await fetchJson<{ id: string; key: string }>("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || d("keyNamePlaceholder") }),
        redirect: "error",
      });
      setCreated(issued);
      setName("");
      keys.reload();
      trackActivation("api_key_created");
      return issued.key;
    } catch {
      setError(true);
      trackActivation("api_key_error");
      return null;
    } finally {
      setCreating(false);
      creatingNow.current = false;
    }
  }
  async function revoke(id: string) {
    try {
      await fetchJson("/api/keys/" + encodeURIComponent(id), { method: "DELETE" });
      setConfirm(null);
      keys.reload();
    } catch {
      setError(true);
    }
  }
  const issues = [keys, usage, billing, recent].some((q) => q.error);
  const loading = [keys, usage, billing, recent].some((q) => q.loading);
  const rows = keys.data?.keys ?? [];
  const guide = overview && (trial || !usage.data?.hasCompletedCall);
  useEffect(() => {
    if (!loading && overview && location.hash === "#first-call") {
      const frame = requestAnimationFrame(() => {
        setTrial(true);
        document.getElementById("first-call")?.scrollIntoView();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [loading, overview]);
  return (
    <>
      {issues && <Failure retry={refresh} />}
      {loading && <div aria-busy="true" className="gateway-skeleton" />}
      {error && (
        <p role="alert" className="error">
          {d("loadError")}
        </p>
      )}
      {overview && billing.data && usage.data && (
        <Stats
          values={[
            [t("available"), usd(billing.data.availableUsd), t("held") + " " + usd(billing.data.heldUsd)],
            [t("requests"), String(usage.data.totals.requests), d("chartTitle", { days: 14 })],
            [t("spend"), "$" + usage.data.totals.billedUsd, "14d · UTC"],
          ]}
        />
      )}
      {overview && keys.data && usage.data && (
        <div className="onboard" id="first-call">
          <div className="min-w-0 flex-1">
            <h3>{d("tryFree")}</h3>
            {guide && (
              <>
                <p>{d("trialHint")}</p>
                <FirstAgentCall
                  hasKey={!!created || rows.length > 0}
                  keys={play ? rows : undefined}
                  apiKey={created?.key}
                  createKey={create}
                  creating={creating}
                  sending={sending}
                  setSending={(value) => {
                    setSending(value);
                    if (value) setTrial(true);
                  }}
                  agents={sample.data?.agents}
                  defaultSlug={starterAgent(sample.data?.agents ?? [])?.slug}
                  retry={sample.error ? sample.reload : undefined}
                  onCall={refresh}
                />
                <div className="actions mt-4">
                  <Link href="/dashboard?tab=keys" className="link">
                    {d("apiKeys")}
                  </Link>
                  {!created && !rows.length && (
                    <button className="btn" disabled={sending || creating} onClick={() => void create()}>
                      {d("createKey")}
                    </button>
                  )}
                  <Link className="link" href="/docs#quickstart">
                    {d("quickstart")}
                  </Link>
                  <Link className="link" href="/install">
                    {d("stepInstallLink")}
                  </Link>
                </div>
              </>
            )}
          </div>
          {!guide && (
            <button onClick={() => setTrial(true)} className="btn black">
              {d("testSend")}
            </button>
          )}
        </div>
      )}
      {overview && recent.data && (
        <>
          <SectionTitle title={t("recent")} href="/dashboard?tab=logs" label={t("logs")} />
          <RequestTable items={recent.data.items} />
        </>
      )}
      {!overview && keys.data && (
        <>
          <form
            className="key-create panel"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <label>
              {d("keyNameLabel")}
              <input
                value={name}
                placeholder={d("keyNamePlaceholder")}
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button type="submit" disabled={creating} className="btn black">
              <KeyRound size={16} />
              {d(creating ? "creating" : "createKey")}
            </button>
          </form>
          {!rows.length ? (
            <div className="blank">{d("noKeys")}</div>
          ) : (
            rows.map((row) => (
              <div className="panel key-item" key={row.id}>
                <div className="line">
                  <h3 title={row.name ?? ""} className="line-clamp-2">
                    {row.name || d("keyFallbackName")}
                  </h3>
                  <code>{row.prefix}…</code>
                </div>
                <p>
                  {d("created", { date: stamp(row.createdAt) })} ·{" "}
                  {row.lastUsedAt ? d("lastUsed", { date: stamp(row.lastUsedAt) }) : d("neverUsed")}
                </p>
                <div className="line mt-3 flex-wrap">
                  <small>
                    {t("perMinute")} · {row.rateLimit}
                  </small>
                  <div className="actions">
                    {play && (
                      <Link
                        className="btn"
                        href={
                          (target && safeValue(target) ? forTarget("/playground", target) + "&" : "/playground?") +
                          "key=" +
                          row.id
                        }
                      >
                        {t("playground")}
                      </Link>
                    )}
                    <button
                      className="btn danger"
                      onClick={() => setConfirm(row)}
                      aria-label={d("revokeNamed", { name: row.name || row.prefix })}
                    >
                      <Trash2 size={15} />
                      {d("revoke")}
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </>
      )}
      {created && (
        <Dialog title={d("apiKeys")} close={() => setCreated(null)}>
          <p>{d("copyKeyWarning")}</p>
          <div className="address" dir="ltr">
            <code>{created.key}</code>
            <CopyButton value={created.key} />
          </div>
          <button className="btn black" onClick={() => setCreated(null)}>
            {d("dismiss")}
          </button>
        </Dialog>
      )}
      {confirm && (
        <Dialog title={d("revokeNamed", { name: confirm.name || confirm.prefix })} close={() => setConfirm(null)}>
          <p>{d("revokeConfirm")}</p>
          <div className="actions">
            <button className="btn" onClick={() => setConfirm(null)}>
              {t("cancel")}
            </button>
            <button className="btn danger" onClick={() => void revoke(confirm.id)}>
              {d("revoke")}
            </button>
          </div>
          {error && <p role="alert">{d("loadError")}</p>}
        </Dialog>
      )}
    </>
  );
}

function Billing() {
  const { data, loading, error, reload } = usePrivate<BillingData>("/api/billing");
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  const labels: Record<string, string> = {
    TOPUP: d("ledgerTopUp"),
    TOPUP_FEE: d("ledgerTopUpFee"),
    DEBIT: d("ledgerDebit"),
    PAYOUT: d("ledgerPayout"),
    REFUND: d("ledgerRefund"),
    ADJUST: d("ledgerAdjust"),
  };
  if (loading) return <div className="gateway-skeleton" aria-busy="true" />;
  if (!data || error) return <Failure retry={reload} />;
  return (
    <>
      <Stats
        values={[
          [t("available"), usd(data.availableUsd)],
          [t("held"), usd(data.heldUsd)],
          [d("creditBalance"), usd(data.balanceUsd)],
        ]}
      />
      <div className="topup">
        <TopUp billing={data} onChange={reload} />
      </div>
      <div className="sectionhead">
        <h2>{t("ledger")}</h2>
        <button className="btn" onClick={reload}>
          <RefreshCw size={16} />
          {t("refresh")}
        </button>
      </div>
      {data.ledger.length ? (
        <DataTable
          caption={t("ledger")}
          columns={[d("ledgerType"), d("tableWhen"), d("ledgerAmount"), d("ledgerNote")]}
          rows={data.ledger.map((e) => ({
            id: e.id,
            cells: [
              labels[e.type] || e.type,
              stamp(e.createdAt),
              usd(e.amountUsd),
              e.invocationId ? (
                <Link className="link" key={e.id} href={`/dashboard?tab=logs&request=${e.invocationId}`}>
                  {t("requestId")} · {e.invocationId.slice(0, 8)}↗
                </Link>
              ) : (
                (e.note ?? "—")
              ),
            ],
          }))}
        />
      ) : (
        <div className="blank">{d("noLedger")}</div>
      )}
    </>
  );
}
