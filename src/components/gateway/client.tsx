"use client";

import { useTranslations } from "next-intl";
import { useAsync, fetchJson } from "@/hooks/useAsync";
import { Link } from "@/i18n/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { RequestDetail } from "@/lib/gateway/records";
import { CopyButton } from "./copy";

export type KeyRow = {
  id: string;
  name: string | null;
  prefix: string;
  lastUsedAt: string | null;
  createdAt: string;
  rateLimit: number;
};
export function usePrivate<T>(url: string, enabled = true) {
  const { data, status } = useSession();
  return useAsync(
    () => fetchJson<T>(url, { cache: "no-store", signal: AbortSignal.timeout(12_000) }),
    [url, data?.user?.id],
    enabled && status === "authenticated"
  );
}

export function Failure({ retry }: { retry: () => void }) {
  const d = useTranslations("Dashboard");
  return (
    <div role="alert" className="onboard">
      <span>{d("loadError")}</span>
      <button type="button" className="btn" onClick={retry}>
        {d("retry")}
      </button>
    </div>
  );
}
export function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: React.ReactNode;
  close: () => void;
}) {
  const d = useTranslations("Dashboard"),
    dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      el.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.currentTarget === e.target) close();
      }}
    >
      <div className="dialog-body">
        <div className="line">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label={d("dismiss")} onClick={close}>
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function ResultBadge({ outcome }: { outcome: "pending" | "failed" | "completed" }) {
  const t = useTranslations("Gateway");
  return (
    <span className={"tag " + (outcome === "completed" ? "green" : outcome === "pending" ? "orange" : "red")}>
      {outcome === "completed" ? "✓" : outcome === "pending" ? "…" : "!"} {t(outcome)}
    </span>
  );
}

export function DetailSummary({ row }: { row: RequestDetail }) {
  const d = useTranslations("Dashboard"),
    t = useTranslations("Gateway");
  const state = row.settlement;
  const billing =
    state === "REVIEW"
      ? "review"
      : state === "RELEASED"
        ? "released"
        : state === "RESERVED"
          ? "pending"
          : state === "DECLINED"
            ? "declined"
            : "settled";
  return (
    <div className="facts">
      <div className="line copyable">
        <span>{t("requestId")}</span>
        <Link className="link" href={`/dashboard?tab=logs&request=${encodeURIComponent(row.id)}`}>
          <bdi>{row.id}</bdi>
        </Link>
        <CopyButton value={row.id} />
      </div>
      <div className="line">
        <span>{d("tableStatus")}</span>
        <b>
          {row.status} · {row.errorCode ?? row.taskState} <ResultBadge outcome={row.outcome} />
        </b>
      </div>
      <div className="line">
        <span>{d("tableLatency")}</span>
        <b>{row.latencyMs == null ? "—" : row.latencyMs + " ms"}</b>
      </div>
      {row.firstByteMs != null && (
        <div className="line">
          <span>{t("firstByte")}</span>
          <b>{row.firstByteMs} ms</b>
        </div>
      )}
      {row.kind === "model" && (
        <div className="line">
          <span>
            {t("input")} / {t("output")}
          </span>
          <b>
            {row.inputTokens ?? "—"} / {row.outputTokens ?? "—"} tokens
          </b>
        </div>
      )}
      <div className="line">
        <span>
          {row.collector === "platform" ? t("spend") : row.collector === "x402" ? "x402" : t("upstream")}
        </span>
        <b>
          {row.collector === "upstream" || (row.collector === "x402" && row.billedUsd == null)
            ? "—"
            : state === "REVIEW" || state === "RESERVED"
              ? t(billing)
              : "$" + (row.billedUsd ?? "0.000000")}
        </b>
      </div>
      {state && (
        <div className="line">
          <span>{t("settlement")}</span>
          <b>{t(billing)}</b>
        </div>
      )}
    </div>
  );
}
