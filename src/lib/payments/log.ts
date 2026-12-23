// Structured lines for payment events that someone has to act on, or that an alert counts.
// Same shape as src/lib/gatewayLog.ts: one JSON object per line, which Cloud Run parses
// into jsonPayload. Never put a credential, a signature or an email address in `fields`.

export type PaymentEvent =
  | "payment_mismatch" // paid, but not what the intent says: NOT credited, needs a human
  | "payment_not_cleared" // PayPal has yet to receive the money, or did not get it: not credited
  | "payment_unresolved" // still open long after it should have been decided
  | "payment_webhook_rejected" // bad, stale or unverifiable signature
  | "payment_provider_error"
  | "payment_sandbox_in_production" // test money is being accepted for real credit
  | "refund_refused" // the provider said no; the credit was given back
  | "refund_unknown" // no usable answer; the credit stays taken until the provider tells us
  | "refund_unrecorded" // the provider shows a refund this app did not make
  | "payment_reconcile_run";

export function logPayment(
  severity: "INFO" | "WARNING" | "ERROR",
  event: PaymentEvent,
  fields: Record<string, unknown> = {}
): void {
  try {
    const line = JSON.stringify({
      severity,
      message: `${event}${fields.reason ? ` ${fields.reason}` : ""}`,
      event,
      ...fields,
    });
    if (severity === "ERROR") console.error(line);
    else console.log(line);
  } catch {
    // A telemetry line is never worth failing a payment over.
  }
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
