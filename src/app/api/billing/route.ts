import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { paypalConfigured } from "@/lib/paypal";
import { unauthorized } from "@/lib/api";
import { NO_STORE_HEADERS } from "@/lib/http";
import { availableRails } from "@/lib/payments/rails";
import { topUpFeePct } from "@/lib/topup";

// Credits + ledger summary for the current user. Backs the dashboard billing
// panel. Balance and the immutable ledger are written by src/lib/billing.ts
// (DEBIT on each billed call; TOPUP on a paid top-up). Read-only here.
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  const userId = session.user.id;

  const [account, ledger, topUps] = await Promise.all([
    prisma.creditBalance.findUnique({ where: {userId}, select:{balanceUsd:true, heldUsd:true} }),
    prisma.ledgerEntry.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
    // What the dashboard polls while a payment waits for the chain, or for PayPal to clear it.
    prisma.paymentIntent.findMany({
      where: { userId, providerRef: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, rail: true, status: true, amountUsd: true },
    }),
  ]);

  return NextResponse.json(
    {
      balanceUsd:Number(account?.balanceUsd ?? 0),
      heldUsd:Number(account?.heldUsd ?? 0),
      availableUsd:Number(account?.balanceUsd.minus(account.heldUsd) ?? 0),
      // PayPal top-up turns on automatically once PAYPAL_CLIENT_ID/SECRET are set;
      // until then the UI shows credits as read-only.
      topUpEnabled: paypalConfigured(),
      // Decided per request: crypto depends on where the caller is.
      topUpRails: availableRails(req.headers),
      // Taken out of the credit, so the buyer has to see it before paying.
      topUpFeePct: topUpFeePct(),
      topUps: topUps.map((p) => ({ ...p, amountUsd: Number(p.amountUsd) })),
      ledger: ledger.map((e) => ({
        id: e.id,
        invocationId: e.invocationId,
        type: e.type,
        amountUsd: Number(e.amountUsd),
        note: e.note,
        createdAt: e.createdAt,
      })),
    },
    { headers: NO_STORE_HEADERS }
  );
}
