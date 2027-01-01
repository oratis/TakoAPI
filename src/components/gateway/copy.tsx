"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { trackActivation } from "@/lib/activation-events";

export function CopyButton({ value, code = false }: { value: string; code?: boolean }) {
  const t = useTranslations("Dashboard"),
    g = useTranslations("Gateway");
  const [result, setResult] = useState("");
  async function copy(button: HTMLButtonElement) {
    try {
      await navigator.clipboard.writeText(value);
      if (code) trackActivation("sample_copied");
      setResult(t("copied"));
    } catch {
      const node = button.closest(".codebox,.address,.copyable")?.querySelector("code,pre,bdi");
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      setResult(g("manual"));
    }
    setTimeout(() => setResult(""), 3200);
  }
  return (
    <button
      className="copy"
      type="button"
      aria-label={t("copy")}
      title={t("copy")}
      onClick={(e) => void copy(e.currentTarget)}
    >
      {result === t("copied") ? <Check size={16} /> : <Copy size={16} />}
      <span className="copy-feedback" role="status">
        {result}
      </span>
    </button>
  );
}
