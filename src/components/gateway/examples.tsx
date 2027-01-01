"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { type Target } from "@/lib/gateway/target";
import { targetExamples } from "@/lib/gateway/samples";
import { CopyButton } from "./copy";

export function Examples({ item }: { item: Target }) {
  const [language, setLanguage] = useState("cURL");
  const t = useTranslations("Gateway");
  const samples = targetExamples(item);
  const current = samples.find((x) => x.label === language) ?? samples[0];
  return (
    <div className="codebox" dir="ltr">
      <div className="line">
        <div role="group" aria-label={t("sample")}>
          {samples.map((s) => (
            <button
              key={s.label}
              type="button"
              aria-pressed={current.label === s.label}
              onClick={() => setLanguage(s.label)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <CopyButton value={current.code} code />
      </div>
      <pre tabIndex={0}>
        <code>{current.code}</code>
      </pre>
    </div>
  );
}
