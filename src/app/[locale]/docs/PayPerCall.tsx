"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

// How to pay per call, shown only where that is possible. This page is prerendered, so it
// knows neither whether x402 is switched on nor which country it is being read in; the
// registry answers both, and until it says yes there is nothing here.

type X402Method = { type: "x402"; network: string; asset: string; minUsd: number; maxUsd: number };

const NETWORK_NAMES: Record<string, string> = { "eip155:8453": "Base", "eip155:84532": "Base Sepolia" };

export default function PayPerCall({ sample }: { sample: ReactNode }) {
  const t = useTranslations("Docs");
  const [method, setMethod] = useState<X402Method | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/registry?format=json&kind=HOSTED&limit=1", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((registry) => {
        const methods: Array<{ type: string }> = registry?.paymentMethods ?? [];
        setMethod((methods.find((m) => m.type === "x402") as X402Method | undefined) ?? null);
      })
      .catch(() => {}); // Without an answer the section stays out, as it does by default.
    return () => controller.abort();
  }, []);

  if (!method) return null;

  const tags = {
    b: (chunks: ReactNode) => <strong className="font-semibold text-gray-900">{chunks}</strong>,
    cmd: (chunks: ReactNode) => (
      <code
        dir="ltr"
        className="rounded border border-gray-200 bg-gray-100 px-1.5 py-0.5 font-mono text-[0.85em] text-gray-800"
      >
        {chunks}
      </code>
    ),
  };
  const usd = (amount: number) => `$${amount.toFixed(2)}`;

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900">{t("payPerCallTitle")}</h3>
      <div className="mt-2 space-y-3 text-sm text-gray-600">
        <p>
          {t.rich("payPerCallIntro", {
            ...tags,
            min: usd(method.minUsd),
            max: usd(method.maxUsd),
            asset: method.asset,
            network: NETWORK_NAMES[method.network] ?? method.network,
          })}
        </p>
        <p>{t.rich("payPerCallHow", tags)}</p>
        {sample}
        <ul className="list-disc space-y-2 ps-5">
          <li>{t.rich("payPerCallCharge", tags)}</li>
          <li>{t.rich("payPerCallOnce", tags)}</li>
          <li>{t.rich("payPerCallWhere", tags)}</li>
          <li>{t.rich("payPerCallMcp", tags)}</li>
          <li>{t.rich("payPerCallUpstream", tags)}</li>
        </ul>
      </div>
    </div>
  );
}
