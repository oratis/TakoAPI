/**
 * The fee on one top-up, as dollars with two decimals. Used by the server to charge it and
 * by the dashboard to announce it, so the two cannot differ by a cent.
 */
export function feeOn(grossUsd: number, feePct: number): string {
  // Providers take cents, so the fee is on the amount in cents.
  return (Number(grossUsd.toFixed(2)) * (feePct / 100)).toFixed(2);
}
