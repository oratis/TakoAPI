"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { free, type Target } from "@/lib/gateway/target";
export function useService(targets: Target[]) {
  const params = useSearchParams(),
    id = params.get("target");
  const selected =
    id !== null
      ? targets.find((t) => t.id === id)
      : (targets.find((t) => t.kind === "model") ?? targets.find((t) => t.runnable && free(t)) ?? targets[0]);
  function choose(target: string) {
    const next = new URLSearchParams(params);
    next.set("target", target);
    history.pushState(null, "", location.pathname + "?" + next.toString() + location.hash);
  }
  return { selected, choose };
}
export function TargetSelect({
  selected,
  choose,
  targets,
  disabled = false,
}: {
  selected: Target;
  choose: (id: string) => void;
  targets: Target[];
  disabled?: boolean;
}) {
  const t = useTranslations("Gateway");
  return (
    <label>
      {t("target")}
      <select value={selected.id} onChange={(e) => choose(e.target.value)} disabled={disabled}>
        {(["model", "agent"] as const).map(
          (kind) =>
            targets.some((t) => t.kind === kind) && (
              <optgroup key={kind} label={t(kind)}>
                {targets
                  .filter((x) => x.kind === kind)
                  .map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name} · {item.provider}
                    </option>
                  ))}
              </optgroup>
            )
        )}
      </select>
    </label>
  );
}
