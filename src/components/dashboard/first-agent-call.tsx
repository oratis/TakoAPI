"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { callOutcome, starterPrompt, type AgentChoice, type CallOutcome } from "@/lib/first-call";
import { trackActivation } from "@/lib/activation-events";
import { Link } from "@/i18n/navigation";
import type { KeyRow } from "@/components/gateway/client";
import type { Target } from "@/lib/gateway/target";

export const outcomeColors: Record<CallOutcome, string> = {
  completed: "text-green-700",
  pending: "text-amber-700",
  failed: "text-red-600",
};

type FirstCallProps = {
  keys?: KeyRow[];
  apiKey?: string;
  hasKey: boolean;
  createKey: () => Promise<string | null>;
  creating: boolean;
  sending: boolean;
  setSending: (sending: boolean) => void;
  agents?: AgentChoice[];
  defaultSlug?: string;
  retry?: () => void;
  onCall: () => void;
};

export function FirstAgentCall({
  apiKey,
  keys,
  hasKey,
  createKey,
  creating,
  sending,
  setSending,
  agents,
  defaultSlug,
  retry,
  onCall,
}: FirstCallProps) {
  const t = useTranslations("Dashboard");
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState("");
  const slug = selected ?? defaultSlug ?? "";
  const message = draft ?? (slug ? starterPrompt(slug) : "");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const keyId = selectedKey ?? keys?.[0]?.id;
  const needsKey = hasKey && !apiKey && !keyId;
  const willCreate = !hasKey && !apiKey;
  const busy = creating || sending;
  const ready =
    !busy && !!message.trim() && agents?.some((agent) => agent.slug === slug) && (!needsKey || !!savedKey.trim());
  const [reply, setReply] = useState<{
    id: string | null;
    status: number;
    outcome: CallOutcome;
    body: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);

  // The single user gesture explicitly names both actions. Never create credentials
  // on mount, on navigation, or on a retry when the first request failed.
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    setReply(null);
    setFailed(false);
    const key = willCreate ? await createKey() : (apiKey ?? savedKey.trim());
    if (!key && !keyId) return;
    setSavedKey("");
    setSending(true);
    trackActivation("gateway_submit");
    try {
      let response: Response;
      if (!key && keyId) {
        const offers = await fetch("/api/catalog?type=agent&price=free&limit=100&q=" + encodeURIComponent(slug), {
          cache: "no-store",
        });
        const target = (await offers.json()).items?.find((item: Target) => item.id === slug && item.runnable);
        if (!target) throw new Error("No longer available");
        response = await fetch("/api/playground/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "error",
          body: JSON.stringify({
            target: slug,
            keyId,
            revision: target.revision,
            cap: "0",
            message: message.trim(),
            request: crypto.randomUUID(),
          }),
        });
      } else
        response = await fetch(`/v1/agents/${encodeURIComponent(slug)}/message`, {
          method: "POST",
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
            "X-Tako-Free-Only": "1",
          },
          body: JSON.stringify({ text: message.trim() }),
        });
      const body = await response.json();
      const state = body?.result?.status?.state;
      const outcome = callOutcome({
        status: response.status,
        errorCode: body?.error || !body?.result ? "UPSTREAM_ERROR" : null,
        taskState: typeof state === "string" ? state : null,
      });
      trackActivation(`gateway_${outcome}`);
      setReply({
        id: response.headers.get("x-request-id"),
        status: response.status,
        outcome,
        body: JSON.stringify(body, null, 2),
      });
    } catch {
      trackActivation("gateway_failed");
      setFailed(true);
    } finally {
      onCall();
      setSending(false);
    }
  }

  return (
    <form onSubmit={send} className="mt-2 grid grid-cols-1 gap-2 sm:mt-4 sm:gap-3">
      <label className="grid min-w-0 gap-1 text-sm font-medium">
        {t("testAgent")}
        <select
          value={slug}
          onChange={(e) => {
            setSelected(e.target.value);
            setReply(null);
          }}
          required
          disabled={busy}
          className="w-full min-w-0 rounded-lg border border-gray-300 bg-white p-2"
        >
          <option value="">—</option>
          {agents?.map((agent) => (
            <option key={agent.slug} value={agent.slug}>
              {agent.name}
            </option>
          ))}
        </select>
      </label>
      {retry ? (
        <button type="button" onClick={retry} className="justify-self-start underline">
          {t("retry")}
        </button>
      ) : (
        agents?.length === 0 && (
          <p role="status" className="text-sm">
            {t("testNoAgent")}
          </p>
        )
      )}
      <label className="grid gap-1 text-sm font-medium">
        {t("testMessage")}
        <textarea
          value={message}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={4000}
          className="rounded-lg border border-gray-300 bg-white p-2"
          rows={2}
          dir="auto"
          disabled={busy}
          required
        />
      </label>
      {keys?.length && !apiKey ? (
        <label className="grid gap-1 text-sm">
          {t("apiKeys")}
          <select value={keyId} onChange={(e) => setSelectedKey(e.target.value)} disabled={busy}>
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name} · {k.prefix}…
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {needsKey && (
        <label className="grid gap-1 text-sm font-medium">
          {t("useSavedKey")}
          <input
            type="password"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            value={savedKey}
            onChange={(e) => setSavedKey(e.target.value)}
            placeholder="tako_live_…"
            className="w-full rounded-lg border border-gray-300 bg-white p-2"
            disabled={busy}
            required
          />
        </label>
      )}
      <button
        type="submit"
        disabled={!ready}
        aria-busy={busy}
        className="justify-self-start rounded-full bg-purple-600 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50 hover:bg-purple-700"
      >
        {creating ? t("creating") : willCreate ? t("createAndSend") : t("testSend")}
      </button>
      {failed && (
        <p role="alert" className="text-sm text-red-700">
          {t("testFailed")}
        </p>
      )}
      {reply && (
        <div role="status" className="min-w-0 text-sm">
          <strong className={outcomeColors[reply.outcome]}>
            HTTP {reply.status} · {reply.outcome}
          </strong>
          {reply.id && (
            <Link className="link ms-3 break-all" href={`/dashboard?tab=logs&request=${reply.id}`}>
              {t("usage")} · {reply.id}
            </Link>
          )}
          <pre
            dir="ltr"
            className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-white p-3 text-xs"
          >
            {reply.body}
          </pre>
        </div>
      )}
    </form>
  );
}
