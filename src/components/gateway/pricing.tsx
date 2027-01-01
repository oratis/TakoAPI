"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { Link } from "@/i18n/navigation";
import { targetUrl, filterTargets, free, forTarget, type Target } from "@/lib/gateway/target";
import { tokenCharge, recurringCharge, formatUsd } from "@/lib/gateway/prices";
import { Arrow, Empty, Intro, PriceTable, Rate } from "./common";
import { TargetSelect, useService } from "./select";

export function Pricing({ targets, partial, play }: { targets: Target[]; partial: boolean; play: boolean }) {
  const { selected: item, choose } = useService(targets);
  const [input, setInput] = useState("1200"),
    [output, setOutput] = useState("300"),
    [count, setCount] = useState("10000");
  const [search, setSearch] = useState("");
  const t = useTranslations("Gateway"),
    d = useTranslations("Dashboard");
  const prices = filterTargets(targets, new URLSearchParams({ q: search }));
  if (!item)
    return (
      <>
        <Intro title={t("pricing")} />
        <Empty partial={partial} missing={!!targets.length} />
      </>
    );
  const model = item.kind === "model" && !free(item);
  const valid = (text: string, limit: number) =>
    /^[0-9]+$/.test(text) && Number(text) > 0 && Number(text) <= limit;
  const badInput = model && !valid(input, item.contextTokens - Number(output));
  const badOutput = model && !valid(output, item.maxOutputTokens);
  const badCount = !valid(count, 1_000_000_000);
  const single =
    badInput || badOutput || badCount
      ? null
      : free(item)
        ? "0.000000"
        : item.kind === "model"
          ? tokenCharge(item.price, Number(input), Number(output))
          : item.price.amount;
  const invalid = badInput || badOutput || badCount;
  const total = single ? recurringCharge(single, Number(count)) : null;
  return (
    <>
      <Intro title={t("pricing")} body={t("costAnswer")} />
      {partial && <p role="alert">{t("partial")}</p>}
      <div className="calc">
        <div className="inputs">
          <TargetSelect targets={targets} selected={item} choose={choose} />
          <div className="gridinput">
            {model && (
              <>
                <label>
                  {t("input")} tokens
                  <input
                    type="number"
                    value={input}
                    min={1}
                    max={item.contextTokens}
                    aria-invalid={badInput}
                    onChange={(e) => setInput(e.target.value)}
                  />
                </label>
                <label>
                  {t("output")} tokens
                  <input
                    type="number"
                    value={output}
                    min={1}
                    max={item.maxOutputTokens}
                    aria-invalid={badOutput}
                    onChange={(e) => setOutput(e.target.value)}
                  />
                </label>
              </>
            )}
            <label>
              {t("monthly")}
              <input
                type="number"
                value={count}
                min={1}
                max={1_000_000_000}
                aria-invalid={badCount}
                onChange={(e) => setCount(e.target.value)}
              />
            </label>
          </div>
          <p className="mt-4 text-sm">
            <Rate item={item} /> ·{" "}
            {model
              ? `${t("million")} · ${t("context")} ${item.contextTokens.toLocaleString("en")} · ${t("outputLimit")} ${item.maxOutputTokens.toLocaleString("en")}`
              : free(item)
                ? d("trialHint")
                : item.price.unit === "call"
                  ? t("perCallHint")
                  : t("unsupported")}
          </p>
          {invalid && (
            <p role="alert" className="error">
              {t("estimateHint")}
            </p>
          )}
          <div className="actions mt-5">
            <Link className="btn" href={targetUrl(item)}>
              {item.name} <Arrow />
            </Link>
            {play && item.runnable && (
              <Link className="btn black" href={forTarget("/playground", item.id)}>
                {free(item) ? d("tryFree") : t("playground")} <Arrow />
              </Link>
            )}
          </div>
        </div>
        <div className="estimate" role="status">
          <span>{t("month")} · USD</span>
          <strong dir="ltr">{total ? formatUsd(total) : invalid ? "—" : <Rate item={item} />}</strong>
          {single && (
            <span>
              {t("single")}{" "}
              <bdi>
                ${single} × {Number(count).toLocaleString("en")}
              </bdi>
            </span>
          )}
          <span>
            {t("saved")} · {item.updatedAt.slice(0, 10)} UTC
          </span>
          {item.kind === "model" && (
            <span>
              {t("expires")} · {item.expiresAt.slice(0, 16).replace("T", " ")} UTC
            </span>
          )}
        </div>
      </div>
      <div className="sectionhead">
        <h2>{t("compare")}</h2>
        <div className="search">
          <Search size={18} />
          <input
            type="search"
            maxLength={120}
            aria-label={t("search")}
            placeholder={t("search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>
      {prices.length ? (
        <PriceTable items={prices} play={play} />
      ) : (
        <div className="blank">
          {t("empty")}{" "}
          <button className="btn" onClick={() => setSearch("")}>
            {t("reset")}
          </button>
        </div>
      )}
    </>
  );
}
