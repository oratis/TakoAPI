"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Activity, ArrowUpRight, Send, Square } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { free, forTarget, targetUrl, type Target } from "@/lib/gateway/target";
import { reservation, formatUsd } from "@/lib/gateway/prices";
import { starterPrompt } from "@/lib/first-call";
import { trackActivation } from "@/lib/activation-events";
import type { RequestDetail } from "@/lib/gateway/records";
import { Empty, Intro, Mark, Rate } from "./common";
import { Examples } from "./examples";
import { DetailSummary, Failure, usePrivate, type KeyRow } from "./client";
import { TargetSelect, useService } from "./select";

export function Playground({ targets, partial }: { targets: Target[]; partial: boolean }) {
  const { selected, choose } = useService(targets);
  const { data } = useSession();
  const t = useTranslations("Gateway");
  return (
    <>
      <Intro title={t("playground")} body={t("noSecrets")} />
      {partial && <p role="alert">{t("partial")}</p>}
      {selected ? (
        <Runner key={selected.id + ":" + data?.user?.id} item={selected} targets={targets} choose={choose} />
      ) : (
        <Empty missing={!!targets.length} partial={partial} />
      )}
    </>
  );
}

type Result = { id: string | null; status: number; retry?: string | null; elapsed?: number; failed?: boolean };
function Runner({ item, targets, choose }: { item: Target; targets: Target[]; choose: (id: string) => void }) {
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard"),
    a = useTranslations("AgentDetail");
  const { status, data } = useSession();
  const selectedKey = useSearchParams().get("key");
  const keys = usePrivate<{ keys: KeyRow[] }>("/api/keys");
  const [chosen, setChosen] = useState(selectedKey ?? "");
  const key = chosen ? keys.data?.keys.find((x) => x.id === chosen) : keys.data?.keys[0];
  const [message, setMessage] = useState(starterPrompt(item.id));
  const [stream, setStream] = useState(false),
    [follow, setFollow] = useState(true);
  const [limit, setLimit] = useState(String(item.kind === "model" ? Math.min(item.maxOutputTokens, 512) : 0));
  const [busy, setBusy] = useState(false),
    [output, setOutput] = useState(""),
    [result, setResult] = useState<Result | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const maxTokens = item.kind === "model" ? Number(limit) : undefined;
  const valid =
    item.kind !== "model" || (/^\d+$/.test(limit) && Number(limit) > 0 && Number(limit) <= item.maxOutputTokens);
  const cap =
    item.kind === "model"
      ? valid
        ? reservation(item.price, item.contextTokens, Number(limit))
        : null
      : item.price.amount;
  const out = useRef<HTMLPreElement>(null);
  const callback = forTarget("/playground", item.id);
  const keyLink = forTarget("/dashboard?tab=keys", item.id);
  const stale = result?.status === 409;
  // Resolving the session can replace this entire runner with the account's
  // private one. Don't accept edits that would be replaced by the sample.
  const locked = busy || status === "loading";
  const canRun =
    status === "authenticated" && item.runnable && !!key && !!message.trim() && !!cap && !locked && !stale;
  const info = usePrivate<RequestDetail>("/api/invocations/" + (result?.id ?? ""), !!result?.id && !busy);
  // The request log is authoritative. A transient failure to load that log
  // must never turn a completed call into an invitation to resubmit it.
  const tracked = useRef<string | null>(null);
  useEffect(() => {
    const row = info.data;
    if (row && !busy && row.id === result?.id && row.id !== tracked.current) {
      tracked.current = row.id;
      trackActivation(`gateway_${row.outcome}`, "playground");
    }
  }, [info.data, busy, result?.id]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!canRun || !key || ctrl.current) return;
    const active = new AbortController();
    ctrl.current = active;
    const start = performance.now();
    setResult(null);
    setOutput("");
    setBusy(true);
    let response: Result = { id: null, status: 0 };
    trackActivation("gateway_submit", "playground");
    try {
      const res = await fetch("/api/playground/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: active.signal,
        redirect: "error",
        body: JSON.stringify({
          target: item.id,
          keyId: key.id,
          revision: item.revision,
          cap,
          message,
          stream,
          maxTokens,
          request: crypto.randomUUID(),
        }),
      });
      response = {
        id: res.headers.get("x-request-id"),
        status: res.status,
        retry: res.headers.get("retry-after"),
      };
      setResult(response);
      if (stream && res.ok && res.body && res.headers.get("content-type")?.includes("text/event-stream")) {
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "",
          text = "",
          finished = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            const value = line.slice(5).trim();
            if (value === "[DONE]") {
              finished = true;
              continue;
            }
            if (item.kind === "agent") {
              text += value + "\n";
              continue;
            }
            const event = JSON.parse(value);
            if (event.error) throw new Error("Stream interrupted");
            text += event.choices?.[0]?.delta?.content ?? "";
          }
          setOutput(text);
          if (follow)
            requestAnimationFrame(() => {
              if (out.current) out.current.scrollTop = out.current.scrollHeight;
            });
        }
        if (item.kind === "model" && !finished) throw new Error("Incomplete stream");
      } else {
        const json = await res.json();
        setOutput(JSON.stringify(json, null, 2));
      }
    } catch {
      response = { ...response, failed: true };
    } finally {
      if (!response.id && (response.failed || response.status >= 400))
        trackActivation("gateway_failed", "playground");
      setResult({ ...response, elapsed: Math.round(performance.now() - start) });
      setBusy(false);
      ctrl.current = null;
    }
  }
  const code = result?.status;
  const hint =
    code === 401 || code === 403
      ? "authenticated"
      : code === 402
        ? "insufficient"
        : code === 409
          ? "expired"
          : code === 429
            ? "limited"
            : "error";
  return (
    <div className="two lab">
      <section className="panel">
        <div className="flex">
          <Mark item={item} />
          <div>
            <h2>{item.name}</h2>
            <small>
              {item.provider} · {item.kind === "agent" ? "A2A " + item.version : "OpenAI"}
            </small>
          </div>
        </div>
        <form onSubmit={send}>
          <TargetSelect targets={targets} selected={item} choose={choose} disabled={locked} />
          {status === "authenticated" && (
            <label>
              {d("apiKeys")} · {data?.user?.name}
              <select value={key?.id ?? ""} disabled={locked} onChange={(e) => setChosen(e.target.value)}>
                {!key && <option value="">{t("authenticated")}</option>}
                {keys.data?.keys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name} · {k.prefix}…
                  </option>
                ))}
              </select>
            </label>
          )}
          {keys.error ? <Failure retry={keys.reload} /> : null}
          <label>
            {t("prompt")}
            <textarea
              maxLength={4000}
              rows={5}
              dir="auto"
              disabled={locked}
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <div className="line sub">
            <button
              disabled={locked}
              type="button"
              className="link"
              onClick={() => setMessage(starterPrompt(item.id))}
            >
              {t("sample")}
            </button>
            <span>{message.length} / 4000</span>
          </div>
          {item.kind === "model" && (
            <label>
              {t("outputLimit")} · {item.maxOutputTokens.toLocaleString("en")}
              <input
                type="number"
                required
                min={1}
                max={item.maxOutputTokens}
                disabled={locked}
                value={limit}
                aria-invalid={!valid}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
          )}
          {item.streaming && (
            <label className="gateway-toggle">
              <input
                type="checkbox"
                disabled={locked}
                checked={stream}
                onChange={(e) => setStream(e.target.checked)}
              />
              {a("streaming")}
            </label>
          )}
          {!valid && (
            <p role="alert" className="error">
              {t("estimateHint")}
            </p>
          )}
          <div className="facts">
            <div className="line">
              <Link href={forTarget("/pricing", item.id)}>
                {t("pricing")} <ArrowUpRight size={15} className="inline" />
              </Link>
              <b>
                <Rate item={item} />
              </b>
            </div>
            {cap && !free(item) && (
              <div className="line">
                <span>{t("hold")}</span>
                <b>{formatUsd(cap)}</b>
              </div>
            )}
          </div>
          {item.kind === "model" && !free(item) && <small>{t("holdHint")}</small>}
          {!item.runnable ? (
            <p>
              {t("unsupported")}{" "}
              <Link href={targetUrl(item)} className="link">
                {item.name}
              </Link>
            </p>
          ) : status === "unauthenticated" ? (
            <Link
              className="btn black w-full"
              href={{ pathname: "/auth/signin", query: { callbackUrl: callback } }}
            >
              {t("signIn")}
            </Link>
          ) : keys.data && !key ? (
            <div>
              <p>{t("noKey")}</p>
              <Link className="btn black mt-3" href={keyLink}>
                {d("createKey")}
              </Link>
            </div>
          ) : (
            <div className="actions">
              {busy ? (
                <button type="button" className="btn" onClick={() => ctrl.current?.abort()}>
                  <Square size={14} />
                  {t("stop")}
                </button>
              ) : (
                <button type="submit" className="btn black w-full" disabled={!canRun}>
                  <Send size={16} />
                  {free(item)
                    ? d("tryFree")
                    : t("confirm") + " · " + t("paid") + " ≤ " + (cap ? formatUsd(cap) : "—")}
                </button>
              )}
            </div>
          )}
          {busy && <small>{t("stopHint")}</small>}
        </form>
      </section>
      <section className="output">
        <div className="line">
          <h2>{t("response")}</h2>
          {stream && (
            <label className="gateway-toggle">
              <input
                type="checkbox"
                checked={follow}
                disabled={locked}
                onChange={(e) => setFollow(e.target.checked)}
              />
              {t("follow")}
            </label>
          )}
        </div>
        <div aria-live="polite" role="status">
          {busy ? t("pending") : result && `HTTP ${result.status || "—"} · ${result.elapsed} ms`}
        </div>
        {!busy && !result && (
          <div className="blank">
            <Activity size={32} className="mx-auto text-violet-600" />
            <h3>{t("preview")}</h3>
            <p>{t("noSecrets")}</p>
          </div>
        )}
        {result?.id && !info.data && <small className="break-all">ID · {result.id}</small>}
        {output && (
          <pre tabIndex={0} ref={out} className="response-body">
            {output}
          </pre>
        )}
        {result && !busy && (result.status >= 400 || result.failed || info.data?.outcome === "failed") && (
          <div role="alert" className="alert">
            <p>
              {t(hint)} {result.retry && result.retry + " s"}
            </p>
            {stale ? (
              <button type="button" className="btn" onClick={() => location.reload()}>
                {t("refresh")}
              </button>
            ) : (
              <Link
                href={
                  code === 402
                    ? "/dashboard?tab=billing"
                    : code === 401 || code === 403
                      ? keyLink
                      : "/dashboard?tab=logs"
                }
              >
                {code === 402 ? d("billing") : code === 401 || code === 403 ? d("apiKeys") : t("logs")}
              </Link>
            )}
          </div>
        )}
        {!busy && result?.id && info.data && <DetailSummary row={info.data} />}
        {!busy && result?.id && !!info.error && <Failure retry={info.reload} />}
        <details>
          <summary>{t("sample")}</summary>
          <Examples item={item} />
        </details>
      </section>
    </div>
  );
}
