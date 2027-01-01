"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Network, Plus, RefreshCw } from "lucide-react";
import { Dialog, Failure, usePrivate } from "@/components/gateway/client";
import { DataTable, Intro } from "@/components/gateway/common";
import type { Management, ManagedModel } from "@/lib/gateway/manage";
import type { readRelayModels } from "@/lib/gateway/openrouter";
import { usdPattern } from "@/lib/gateway/prices";

type Candidate = Awaited<ReturnType<typeof readRelayModels>>[number] & {
  binding?: { region: string; provider: string };
};
type Action = { action: "publish"; model?: ManagedModel } | { action: "pause"; model: ManagedModel };
type Save = (action: Record<string, unknown>) => void;
const endpoint = "/api/admin/gateway/models";

export default function AdminGateway() {
  const t = useTranslations("Gateway"),
    a = useTranslations("Admin");
  const { data, loading, error, reload } = usePrivate<Management>(endpoint);
  const [edit, setEdit] = useState<Action | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string>();
  function open(action: Action | null) {
    if (busy) return;
    setFailure(null);
    setEdit(action);
  }
  async function save(action: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok) {
        setFailure(
          response.status === 409
            ? t("priceConflict")
            : result.field
              ? result.field + " · " + result.error
              : t("error")
        );
        return;
      }
      setSaved(result.id + " · v" + result.version);
      setEdit(null);
      reload();
    } catch {
      setFailure(t("error"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gw gateway-admin">
      <Intro title={t("modelAdmin")} body={t("draftHint")}>
        <div className="actions">
          <button type="button" className="btn" onClick={reload}>
            <RefreshCw size={16} />
            {t("refresh")}
          </button>
          <button type="button" className="btn black" disabled={!data} onClick={() => open({ action: "publish" })}>
            <Plus size={16} />
            {a("create")}
          </button>
        </div>
      </Intro>
      {saved && (
        <p role="status">
          {t("saved")} · {saved}
        </p>
      )}
      {loading && <div className="gateway-skeleton" aria-busy="true" />}
      {!!error && <Failure retry={reload} />}
      {data && (
        <>
          <div className="chips mb-5">
            <code className="tag">TAKO_MODELS={data.audience}</code>
            <code className="tag">TAKO_MODEL_EXECUTION={Number(data.execution)}</code>
            <code className="tag">TAKO_MODEL_PAID={Number(data.paid)}</code>
          </div>
          {!data.models.length ? (
            <div className="blank">
              <Network className="mx-auto text-violet-600" />
              <p>{t("noData")}</p>
            </div>
          ) : (
            <DataTable
              columns={[t("model"), t("routeAlias"), t("million"), a("fieldStatus"), a("colActions")]}
              caption={t("modelAdmin")}
              rows={data.models.map((model) => ({
                id: model.id,
                cells: [
                  <div className="cell" key="model">
                    <strong>{model.name}</strong>
                    <small dir="ltr">
                      {model.id} · v{model.version}
                    </small>
                  </div>,
                  <div className="cell" key="route">
                    <bdi>
                      {model.route?.alias} · {model.route?.region}
                    </bdi>
                    <small>{model.route?.upstreamModel}</small>
                  </div>,
                  <div className="cell" key="price">
                    <bdi>
                      {model.inputUsd} / {model.outputUsd} USD
                    </bdi>
                    <small>
                      {t("expires")} · {model.expiresAt?.slice(0, 16).replace("T", " ")} UTC
                    </small>
                  </div>,
                  <span className={"tag " + (model.listed ? "green" : "orange")} key="state">
                    {t(!model.enabled ? "paused" : model.listed ? "active" : "unlisted")}
                  </span>,
                  <div className="actions" key="actions">
                    <button className="link" onClick={() => open({ action: "publish", model })}>
                      {a("edit")}
                    </button>
                    {model.enabled && (
                      <button className="btn danger" onClick={() => open({ action: "pause", model })}>
                        {a("actionDisable")}
                      </button>
                    )}
                  </div>,
                ],
              }))}
            />
          )}
        </>
      )}
      {edit && (
        <Dialog
          title={edit.action === "publish" ? t("publishModel") : a("actionDisable")}
          close={() => open(null)}
        >
          {edit.action === "pause" ? (
            <>
              <h3>{edit.model.name}</h3>
              <p>
                <bdi>
                  {edit.model.id} · v{edit.model.version}
                </bdi>
              </p>
              <div className="actions">
                <button className="btn" disabled={busy} onClick={() => open(null)}>
                  {a("cancel")}
                </button>
                <button
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    void save({ action: "pause", id: edit.model.id, expectedVersion: edit.model.version })
                  }
                >
                  {a("actionDisable")}
                </button>
              </div>
            </>
          ) : (
            <Editor
              model={edit.model}
              busy={busy}
              save={save}
              routes={data?.routes ?? []}
              canImport={!!data?.canImport}
            />
          )}
          {failure && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}

function Editor({
  model,
  busy,
  save,
  routes,
  canImport,
}: {
  model?: ManagedModel;
  busy: boolean;
  save: Save;
} & Pick<Management, "routes" | "canImport">) {
  const t = useTranslations("Gateway"),
    a = useTranslations("Admin"),
    d = useTranslations("AgentDetail");
  const [load, setLoad] = useState(false);
  const [selection, setSelection] = useState<{ id: string; region: string; candidate?: Candidate }>();
  const dirty = useRef(false);
  const approved = useRef<HTMLInputElement>(null);
  const result = usePrivate<{ candidates: Candidate[] }>("/api/admin/gateway/upstreams", load);
  const direct = routes.filter((r) => !r.provider);
  const candidate = selection?.candidate;
  function selectRoute(value: string) {
    if (dirty.current && !window.confirm(t("replaceDraft"))) return;
    const item = result.data?.candidates.find((c) => c.id === value);
    const route = direct.find((r) => r.id === value);
    dirty.current = false;
    setSelection(item?.binding ? { id: item.id, region: item.binding.region, candidate: item } : route);
  }
  // Internal deployment names can contain sensitive identifiers. Only
  // suggest public names from the authenticated vendor catalog.
  const id = candidate?.id.replace(/:free$/, "-free");
  const slug = id
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+$/, "");
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const field = (k: string) => String(form.get(k) ?? "").trim();
    save({
      action: "publish",
      expectedVersion: model?.version ?? 0,
      id: field("id"),
      name: field("name"),
      provider: field("provider"),
      slug: field("slug"),
      description: field("description"),
      contextTokens: Number(field("contextTokens")),
      maxOutputTokens: Number(field("maxOutputTokens")),
      streaming: form.has("streaming"),
      approved: form.has("approved"),
      inputUsd: field("inputUsd"),
      outputUsd: field("outputUsd"),
      expiresAt: new Date(field("expiresAt") + "Z").toISOString(),
      route: {
        alias: field("alias"),
        region: field("region"),
        upstreamModel: field("upstreamModel"),
        tokenField: field("tokenField"),
        inputCostUsd: field("inputCostUsd"),
        outputCostUsd: field("outputCostUsd"),
      },
    });
  }
  const route = model?.route;
  function rates(cost: boolean) {
    return (
      <fieldset className="model-fields">
        <legend>{t(cost ? "providerCost" : "pricing")} · USD / 1M tokens</legend>
        {(["input", "output"] as const).map((direction) => {
          const name = cost ? direction + "CostUsd" : direction + "Usd";
          const value = cost
            ? (route?.[direction === "input" ? "inputCostUsd" : "outputCostUsd"] ?? candidate?.[direction])
            : model?.[direction === "input" ? "inputUsd" : "outputUsd"];
          return (
            <label key={name}>
              {t(direction)}
              <input
                dir="ltr"
                required
                name={name}
                type="text"
                inputMode="decimal"
                pattern={usdPattern.source}
                defaultValue={value}
              />
            </label>
          );
        })}
      </fieldset>
    );
  }
  return (
    <>
      {!model && (canImport || direct.length > 0) && (
        <div className="mb-3 grid gap-3">
          {canImport &&
            (!load ? (
              <button className="btn" disabled={busy} type="button" onClick={() => setLoad(true)}>
                {t("candidate")}
              </button>
            ) : result.error ? (
              <Failure retry={result.reload} />
            ) : result.loading ? (
              <p role="status">{a("loading")}</p>
            ) : null)}
          {(direct.length > 0 || result.data) && (
            <label>
              {t("upstreamModel")} · Cuddler
              <select
                dir="ltr"
                disabled={busy}
                value={selection?.id ?? ""}
                onChange={(e) => selectRoute(e.target.value)}
              >
                <option value="">—</option>
                {direct.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} · {r.region}
                  </option>
                ))}
                {result.data && (
                  <optgroup label="OpenRouter">
                    {result.data.candidates.map((c) => (
                      <option key={c.id} value={c.id} disabled={!c.binding}>
                        {c.id} · {c.binding ? c.binding.provider + " / " + c.binding.region : t("unlisted")}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          )}
        </div>
      )}
      <form
        key={selection?.id ?? model?.id ?? "create"}
        onSubmit={submit}
        autoComplete="off"
        onChange={(e) => {
          dirty.current = true;
          if (approved.current && e.nativeEvent.target !== approved.current) approved.current.checked = false;
        }}
      >
        <fieldset disabled={busy}>
          <div className="model-fields">
            <label>
              API ID
              <input
                name="id"
                dir="ltr"
                required
                readOnly={!!model}
                defaultValue={model?.id ?? (id ? "model:" + id : "")}
                placeholder="model:vendor/text"
              />
            </label>
            <label>
              Slug
              <input
                name="slug"
                dir="ltr"
                required
                readOnly={!!model}
                maxLength={140}
                defaultValue={model?.slug ?? slug}
                placeholder="vendor-text"
              />
            </label>
            <label>
              {a("fieldName")}
              <input name="name" required maxLength={100} defaultValue={model?.name ?? candidate?.name} />
            </label>
            <label>
              {t("provider")}
              <input
                name="provider"
                required
                readOnly={!!model}
                maxLength={64}
                defaultValue={model?.provider ?? id?.split("/")[0]}
              />
            </label>
            <label className="col-span-full">
              {a("fieldDescription")}
              <textarea name="description" required maxLength={1000} defaultValue={model?.description} />
            </label>
            <label>
              {t("context")}
              <input
                type="number"
                name="contextTokens"
                min={2}
                max={10000000}
                required
                defaultValue={model?.contextTokens ?? candidate?.contextTokens}
              />
            </label>
            <label>
              {t("outputLimit")}
              <input
                type="number"
                name="maxOutputTokens"
                min={1}
                max={1000000}
                required
                defaultValue={model?.maxOutputTokens ?? candidate?.maxOutputTokens ?? undefined}
              />
            </label>
            <label>
              {t("routeAlias")}
              <input
                dir="ltr"
                name="alias"
                required
                readOnly={!!selection}
                maxLength={40}
                defaultValue={route?.alias ?? "CUDDLER"}
              />
            </label>
            <label>
              {t("region")}
              <input
                dir="ltr"
                name="region"
                required
                maxLength={32}
                readOnly={!!selection}
                defaultValue={route?.region ?? selection?.region}
              />
            </label>
            <label>
              {t("upstreamModel")}
              <input
                dir="ltr"
                name="upstreamModel"
                required
                maxLength={150}
                readOnly={!!selection}
                defaultValue={route?.upstreamModel ?? selection?.id}
              />
            </label>
            <label>
              {t("outputLimit")} · API
              <select dir="ltr" name="tokenField" defaultValue={route?.tokenField}>
                <option>max_tokens</option>
                <option>max_completion_tokens</option>
              </select>
            </label>
            <label className="gateway-toggle">
              <input type="checkbox" name="streaming" defaultChecked={model?.streaming} />
              {d("streaming")}
            </label>
          </div>
          {rates(true)}
          {rates(false)}
          <label>
            {t("expires")} · UTC
            <input required type="datetime-local" name="expiresAt" defaultValue={model?.expiresAt?.slice(0, 16)} />
          </label>
          <label className="gateway-toggle">
            <input ref={approved} type="checkbox" name="approved" required />
            {t("publishHint")}
          </label>
          <button className="btn black" type="submit" disabled={busy}>
            {busy ? a("loading") : t("publishModel")}
          </button>
        </fieldset>
      </form>
    </>
  );
}
