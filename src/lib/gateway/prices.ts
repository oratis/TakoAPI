// This module also runs in the browser. Keep money in decimal strings on
// either side of the wire. USD per million tokens has six decimal places.
const million = BigInt(1_000_000);
export const usdPattern = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,6})?$/;

function micros(amount: string) {
  if (!usdPattern.test(amount)) throw new RangeError("Invalid USD amount");
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(6, "0"));
}

function count(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Invalid count");
  return BigInt(n);
}

function dollars(value: bigint) {
  return `${value / million}.${(value % million).toString().padStart(6, "0")}`;
}

export type TokenPrices = { input: string; output: string };

export function tokenCharge(rates: TokenPrices, input: number, output: number, roundUp = false) {
  const combined = micros(rates.input) * count(input) + micros(rates.output) * count(output);
  return dollars((combined + BigInt(roundUp ? 999_999 : 500_000)) / million);
}

export function withinBudget(usd: string, cap: string) {
  return usdPattern.test(cap) && micros(usd) <= micros(cap);
}

export function recurringCharge(usd: string, requests: number) {
  return dollars(micros(usd) * count(requests));
}

// The provider enforces both the total context window and the requested
// output cap. The most expensive valid split uses as many tokens as possible
// in the more expensive direction. No guessed tokenizer or bytes/token ratio.
export function reservation(rates: TokenPrices, context: number, maxOutput: number) {
  if (!Number.isSafeInteger(maxOutput) || maxOutput <= 0 || maxOutput > context) {
    throw new RangeError("Invalid completion limit");
  }
  const output = micros(rates.output) > micros(rates.input) ? maxOutput : 0;
  return tokenCharge(rates, context - output, output, true);
}

export function formatUsd(usd: string | number) {
  const [whole, cents = ""] = String(usd).split(".");
  if (whole.includes("e") || cents.includes("e")) return formatUsd(Number(usd).toFixed(6));
  return `$${whole}.${cents.replace(/0+$/, "").padEnd(2, "0")}`;
}
