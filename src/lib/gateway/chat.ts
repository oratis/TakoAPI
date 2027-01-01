import { NO_STORE_HEADERS } from "@/lib/http";
import { beginCall, finishCall, type Counters, type Principal, type Refusal, type Source } from "./settlement";
import { boundProvider, resolveModel } from "./registry";
import { reservation, usdPattern, withinBudget } from "./prices";
import { chatRequest, readAnswer, readEvents } from "./adapter";

function envelope({ status, code, param, message }: Refusal) {
  const type =
    status === 429
      ? "rate_limit_error"
      : status === 402
        ? "payment_error"
        : status === 401
          ? "authentication_error"
          : status >= 500
            ? "server_error"
            : "invalid_request_error";
  return { error: { message, type, code, param: param ?? null } };
}

function refused(id: string | null, reason: Refusal) {
  return Response.json(envelope(reason), {
    status: reason.status,
    headers: { ...NO_STORE_HEADERS, ...(id && { "X-Request-Id": id }) },
  });
}

function invalid(param: string): Refusal {
  return {
    status: 400,
    code: "invalid_parameter",
    param,
    message: `Unsupported or invalid '${param}' for text chat.`,
  };
}

function upstreamFailure(signal: AbortSignal, code?: number): Refusal {
  if (signal.aborted)
    return signal.reason?.name === "TimeoutError"
      ? { status: 504, code: "upstream_timeout", message: "Provider timed out." }
      : { status: 499, code: "cancelled", message: "Request cancelled." };
  if (code === 429) return { status: 429, code: "provider_busy", message: "Provider capacity exceeded." };
  if (code === 400 || code === 413 || code === 422)
    return { status: 400, code: "provider_rejected", message: "Check the input size and token limit." };
  return { status: 502, code: "upstream_error", message: "The provider did not return a complete text response." };
}

const unavailable: Refusal = {
  status: 503,
  code: "settlement_pending",
  message: "Unable to confirm the outcome. Check your request log before retrying.",
};

export async function runModel(req: Request, raw: unknown, key: Principal, source: Source = "api") {
  const modelId = (raw as { model: string }).model;
  const target = await resolveModel(modelId, key.userId);
  const provider = target && boundProvider(target.route);
  if (!target || !provider)
    return refused(null, {
      status: 404,
      code: "model_unavailable",
      param: "model",
      message: "Model unavailable. See /v1/models.",
    });
  const { model, route, price, rates } = target;
  const parsed = chatRequest.safeParse(raw);
  const data = parsed.data;
  const stream = data?.stream ?? false;
  const limit = data?.max_tokens ?? data?.max_completion_tokens ?? Math.min(1024, model.maxOutputTokens);
  const maxTokens = Math.min(limit, model.maxOutputTokens);
  const ceiling = reservation(rates, model.contextTokens, maxTokens);
  const revision = req.headers.get("x-tako-price-revision");
  const cap = req.headers.get("x-tako-max-usd");
  const idempotencyKey = req.headers.get("idempotency-key");
  let reject: Refusal | undefined;
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = [...issue.path];
    if (issue.code === "unrecognized_keys") path.push(issue.keys[0]);
    reject = invalid(path.join(".").slice(0, 100) || "body");
  } else if (limit > maxTokens) reject = invalid(data?.max_tokens ? "max_tokens" : "max_completion_tokens");
  else if (stream && !model.streaming) reject = invalid("stream");
  else if (cap !== null && !usdPattern.test(cap)) reject = invalid("X-Tako-Max-USD");
  else if (source === "playground" && (!revision || !cap)) reject = invalid("quote");
  else if (
    (revision !== null && revision !== price.id) ||
    (cap !== null && !withinBudget(ceiling, cap)) ||
    (req.headers.get("x-tako-free-only") === "1" && Number(ceiling) > 0)
  ) {
    reject = {
      status: 409,
      code: "quote_changed",
      message: "Refresh the price and confirm the maximum reservation.",
    };
  } else if (["x-payment", "payment-signature"].some((h) => req.headers.has(h))) {
    reject = { status: 400, code: "unsupported_payment", message: "Models support prepaid credit only." };
  }
  if (idempotencyKey !== null && !/^[\x21-\x7e]{1,128}$/.test(idempotencyKey))
    return refused(null, invalid("Idempotency-Key"));
  const result = await beginCall({
    key,
    source,
    target,
    stream,
    maxTokens,
    idempotencyKey,
    body: [data ?? raw, revision, cap, req.headers.get("x-tako-free-only")],
    reject,
  });
  const { id } = result;
  if ("error" in result) return refused(result.recorded === false ? null : id, result.error);
  if (!data) throw new Error("Invalid admission");
  const { call } = result;
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, req.signal, AbortSignal.timeout(stream ? 120_000 : 30_000)]);
  const headers = { ...NO_STORE_HEADERS, "X-Request-Id": id, "X-Tako-Price-Revision": price.id };
  const base = { id: `chatcmpl-${id}`, model: model.id, created: Math.floor(call.started / 1000) };
  let usage: Counters | undefined;
  let firstByteMs: number | undefined;
  let upstreamRef: string | undefined;
  let transportRef: string | undefined;
  let reportedCostUsd: number | undefined;
  // OpenRouter reports an actual USD charge independently of token rates.
  // Never conflate that cost with the user price or the estimated cost.
  const receipt = provider.policy
    ? (ref?: string, cost?: number) => {
        upstreamRef ??= ref;
        reportedCostUsd ??= cost;
      }
    : undefined;
  const routing = provider.policy
    ? {
        provider: {
          ...provider.policy.provider,
          max_price: {
            prompt: route.inputCostUsd.toNumber(),
            completion: route.outputCostUsd.toNumber(),
            request: 0,
          },
        },
      }
    : {};
  let terminal: Promise<Awaited<ReturnType<typeof finishCall>> | null> | undefined;
  const finish = (error?: Refusal) =>
    (terminal ??= finishCall(call, {
      status: error?.status ?? 200,
      errorCode: error?.code,
      firstByteMs,
      // The generation ID in the body is the receipt lookup key. A proxy
      // can add an unrelated X-Request-Id before the first event arrives.
      upstreamRef: upstreamRef ?? transportRef,
      reportedCostUsd,
      usage,
    }).catch(() => {
      console.error("[model] settlement failed", { id });
      return null;
    }));
  try {
    const response = await fetch(provider.url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal,
      headers: {
        ...provider.headers,
        "Content-Type": "application/json",
        Accept: stream ? "text/event-stream" : "application/json",
      },
      body: JSON.stringify({
        model: provider.model,
        messages: data.messages,
        [route.tokenField]: maxTokens,
        stream,
        ...routing,
        ...(stream && { stream_options: { include_usage: true } }),
      }),
    });
    const ref = response.headers.get("x-request-id");
    if (ref && /^[a-zA-Z0-9._-]{1,128}$/.test(ref)) transportRef = ref;
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel().catch(() => {});
      const failure = upstreamFailure(signal, response.status);
      await finish(failure);
      const denied = refused(id, failure);
      // A numeric delay is useful to SDKs. No other provider headers, error
      // text or automatic replay may cross this boundary.
      const delay = response.headers.get("retry-after");
      if (failure.status === 429 && delay && /^\d{1,5}$/.test(delay) && Number(delay) <= 86400) {
        denied.headers.set("Retry-After", String(Number(delay)));
      }
      return denied;
    }
    const body = response.body;
    if (!stream) {
      firstByteMs = Date.now() - call.started;
      const answer = await readAnswer(body, receipt);
      usage = answer.usage;
      signal.throwIfAborted();
      const state = await finish();
      if (!state || state === "duplicate") return refused(id, unavailable);
      return Response.json(
        { ...base, object: "chat.completion", choices: answer.choices, usage: state === "SETTLED" ? usage : null },
        { headers: { ...headers, "X-Tako-Settlement": state } }
      );
    }
    const encoder = new TextEncoder();
    const chunk = { ...base, object: "chat.completion.chunk" };
    const include = data.stream_options?.include_usage;
    let cancelled = false;
    const events = new ReadableStream<Uint8Array>({
      async start(controller) {
        function write(value: unknown) {
          if (!cancelled)
            controller.enqueue(
              encoder.encode(`data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`)
            );
        }
        try {
          await readEvents(
            body,
            (choices) => {
              firstByteMs ??= Date.now() - call.started;
              write({ ...chunk, choices, ...(include && { usage: null }) });
            },
            (value) => {
              usage = value;
            },
            receipt
          );
          signal.throwIfAborted();
          const state = await finish();
          if (!state || state === "duplicate") {
            write(envelope(unavailable));
          } else {
            if (include && state === "SETTLED" && usage) write({ ...chunk, choices: [], usage });
            write("[DONE]");
          }
        } catch {
          const failure = upstreamFailure(signal);
          await finish(failure);
          write(envelope(failure));
        } finally {
          if (!cancelled) controller.close();
        }
      },
      async cancel() {
        cancelled = true;
        abort.abort();
        await finish(upstreamFailure(signal));
      },
    });
    return new Response(events, {
      headers: { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" },
    });
  } catch {
    const failure = upstreamFailure(signal);
    await finish(failure);
    return refused(id, failure);
  }
}
