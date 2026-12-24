"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { fetchJson } from "@/hooks/useAsync";
import { Link } from "@/i18n/navigation";
import { feeOn } from "@/lib/topUpFee";

type Rail = "paypal" | "coinbase_checkout";
export type TopUpInfo = {
  topUpEnabled: boolean;
  /** Payment methods the server offers this visitor. Missing from an older deploy. */
  topUpRails?: Rail[];
  /** Percent of the amount paid that does not become credit. */
  topUpFeePct?: number;
  /** The latest payments, whatever became of them. */
  topUps?: Array<{ id: string; rail: "PAYPAL" | "COINBASE_CHECKOUT"; status: string; amountUsd: number }>;
};
type Notice = "success" | "error" | "cancel" | "pending" | "pendingPaypal" | "limit";

const MIN_AMOUNT = 5;
const MAX_AMOUNT = 500;
const MAX_BALANCE = "$2,000";

/** Where a payment stands, in terms of what to tell the buyer. */
function noticeFor(billing: TopUpInfo | null, id: string | null): Notice | null {
  const payment = billing?.topUps?.find((p) => p.id === id);
  switch (payment?.status) {
    case undefined:
      return null; // not one of this user's payments
    case "SETTLED":
    case "REFUNDED":
      return "success";
    case "FAILED":
    case "EXPIRED":
      return "error";
    default:
      return payment?.rail === "PAYPAL" ? "pendingPaypal" : "pending";
  }
}

export function TopUp({ billing, onChange }: { billing: TopUpInfo | null; onChange: () => void }) {
  const t = useTranslations("TopUp");
  const td = useTranslations("Dashboard");
  const tLegal = useTranslations("Legal");
  const locale = useLocale();
  const searchParams = useSearchParams();
  const rails = billing?.topUpRails ?? (billing?.topUpEnabled ? ["paypal" as const] : []);

  const [amount, setAmount] = useState("10");
  const [chosen, setChosen] = useState<Rail | null>(null);
  const [busy, setBusy] = useState(false);
  const [localNotice, setLocalNotice] = useState<Notice | null>(null);
  const rail = chosen && rails.includes(chosen) ? chosen : rails[0];

  const gross = Number(amount);
  const payable = gross >= MIN_AMOUNT && gross <= MAX_AMOUNT;
  const fee = payable ? feeOn(gross, billing?.topUpFeePct ?? 0) : "0.00";

  // The provider's return route comes back as ?topup=success|error|cancel|pending. The
  // value is read straight from the URL on every render instead of being copied into state
  // on mount: history.replaceState is wired into the App Router, so the old "read it, then
  // strip it" effect would erase the very message it had just rendered (and setting state
  // in an effect body is a lint error here). Dismissal is explicit.
  //
  // `pending` names the payment it is about, and what is shown is that payment's state on
  // the server. The URL alone never makes a payment look finished.
  const fromUrl = searchParams.get("topup");
  const awaited = fromUrl === "pending" ? searchParams.get("intent") : null;
  const notice: string | null =
    localNotice ?? (fromUrl === "pending" ? noticeFor(billing, awaited) : fromUrl);
  const waiting = awaited !== null && (notice === "pending" || notice === "pendingPaypal");

  // Polls on its own rather than through `onChange`, so that one failed request does not
  // replace the whole panel with an error. Slows down, because a payment that is not
  // confirmed in the first minutes may take up to an hour to be given up on.
  useEffect(() => {
    if (!waiting) return;
    let delay = 4_000;
    let timer = setTimeout(check, delay);
    let stopped = false;
    async function check() {
      if (!document.hidden) {
        const now = await fetchJson<TopUpInfo>("/api/billing").catch(() => null);
        if (stopped) return;
        if (now && noticeFor(now, awaited) !== notice) return onChange();
      }
      delay = Math.min(delay * 1.3, 60_000);
      timer = setTimeout(check, delay);
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, notice, awaited, onChange]);

  const dismiss = () => {
    setLocalNotice(null);
    const sp = new URLSearchParams(window.location.search);
    if (!sp.has("topup")) return;
    sp.delete("topup");
    sp.delete("intent");
    const qs = sp.toString();
    window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
  };

  const submit = async () => {
    if (!payable) {
      setLocalNotice("error");
      return;
    }
    setBusy(true);
    let failure: Notice = "error";
    try {
      const res = await fetch("/api/billing/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountUsd: gross, rail, locale }),
      });
      const data = (await res.json()) as { approveUrl?: string; code?: string };
      if (res.ok && data.approveUrl) {
        window.location.href = data.approveUrl; // off to the provider's payment page
        return;
      }
      if (data.code === "BALANCE_LIMIT") failure = "limit";
    } catch {
      // Same message as a refusal: nothing was paid either way.
    }
    setLocalNotice(failure);
    setBusy(false);
  };

  const messages: Record<Notice, string> = {
    success: td("topUpSuccess"),
    error: td("topUpError"),
    cancel: td("topUpCancel"),
    pending: t("pending"),
    pendingPaypal: t("pendingPaypal"),
    limit: t("limit", { max: MAX_BALANCE }),
  };
  const labels: Record<Rail, string> = { paypal: t("paypal"), coinbase_checkout: t("crypto") };
  const colors: Partial<Record<string, string>> = {
    success: "text-green-700",
    cancel: "text-gray-600",
    pending: "text-amber-800",
    pendingPaypal: "text-amber-800",
  };

  return (
    <>
      {rail ? (
        <div className="mb-3 rounded-xl border border-gray-200 bg-white p-4">
          {rails.length > 1 && (
            <fieldset className="mb-4">
              <legend className="mb-2 text-xs text-gray-500">{t("method")}</legend>
              <div className="flex flex-wrap gap-2">
                {rails.map((name) => (
                  <label
                    key={name}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-sm has-[:checked]:border-purple-600 has-[:checked]:bg-purple-50"
                  >
                    <input
                      type="radio"
                      name="topup-rail"
                      value={name}
                      checked={rail === name}
                      onChange={() => setChosen(name)}
                      className="accent-purple-600"
                    />
                    {labels[name]}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <label htmlFor="topup" className="block text-xs text-gray-500 mb-2">
            {td("topUpLabel")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <span className="absolute start-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
              <input
                id="topup"
                type="number"
                min={MIN_AMOUNT}
                max={MAX_AMOUNT}
                step={1}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-28 ps-6 pe-3 py-2 rounded-lg border border-gray-200 text-sm"
              />
            </div>
            <button
              onClick={submit}
              disabled={busy}
              className={`inline-flex items-center gap-1.5 text-white text-sm px-4 py-2 rounded-full font-medium disabled:opacity-50 ${
                rail === "paypal" ? "bg-[#0070ba] hover:bg-[#005c99]" : "bg-purple-600 hover:bg-purple-700"
              }`}
            >
              {busy ? td("topUpRedirecting") : rail === "paypal" ? td("topUpButton") : t("payCrypto")}
            </button>
          </div>
          {Number(fee) > 0 && (
            <p className="mt-3 text-xs text-gray-600">
              {t("fee", { fee: `$${fee}`, credit: `$${(gross - Number(fee)).toFixed(2)}` })}
            </p>
          )}
          {rail === "coinbase_checkout" && (
            <p className="mt-3 text-xs text-gray-600">
              {t("cryptoHint")} {t("cryptoRefund")}{" "}
              <Link href="/refunds" className="underline hover:text-gray-900">
                {tLegal("refundsTitle")}
              </Link>
            </p>
          )}
        </div>
      ) : (
        <p className="mb-3 rounded-xl border border-dashed border-gray-200 p-4 text-xs text-gray-600">
          {td("topUpUnavailable")}
        </p>
      )}

      {/* Object.hasOwn, not a bare lookup: `?topup=__proto__` resolves through the
          prototype chain to Object.prototype — truthy, and React throws "Objects are
          not valid as a React child" when it is rendered, taking the whole dashboard
          into the error boundary. `constructor` and `toString` hit the same hole. */}
      {notice && Object.hasOwn(messages, notice) && (
        <div className="mb-5 flex items-start gap-2">
          <p role="status" className={`text-xs ${colors[notice] ?? "text-red-600"}`}>
            {messages[notice as Notice]}
          </p>
          <button onClick={dismiss} className="shrink-0 text-xs text-gray-500 hover:text-gray-700 underline">
            {td("dismiss")}
          </button>
        </div>
      )}
    </>
  );
}
