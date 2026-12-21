/**
 * What the platform needs from a payout provider to send an owner's money to their card.
 * Candidates: ATMOS, Multicard ("Выплаты на карту"), Octobank OCT Payouts. A real client is added behind
 * this interface once a contract and keys exist; until then PAYOUT_PROVIDER=manual keeps payouts in the
 * platform panel and =mock simulates them for development.
 */
export interface PayoutResult {
  /**
   * paid: money reached the card. processing: accepted, final status comes later.
   * failed: refused (bad card, limits); the money returns to the cashbox.
   * not_found (status only): the provider never received this payout, so it is safe to send again.
   */
  status: "paid" | "processing" | "failed" | "not_found";
  providerTxId: string | null;
  error?: string;
}

export interface PayoutProvider {
  readonly name: string;
  /**
   * Sends `amount` (tiyin) to the card. `withdrawalId` is passed as the merchant reference: the provider
   * must refuse a second payout with the same reference, so a retry can never pay twice.
   * Throws when the outcome is unknown (timeout, 5xx); the payout then stays 'processing' and is checked with `status`.
   */
  payout(args: { withdrawalId: number; amount: number; cardNumber: string }): Promise<PayoutResult>;
  /** The provider's view of a payout sent earlier, looked up by our reference (and theirs, if we have it). */
  status(args: { withdrawalId: number; providerTxId: string | null }): Promise<PayoutResult>;
}

/**
 * In-memory payouts for local development and tests. A card ending in 0000 is refused,
 * one ending in 1111 stays 'processing' until asked for its status.
 */
export class MockPayoutProvider implements PayoutProvider {
  readonly name = "mock";
  private readonly sent = new Map<number, PayoutResult>();

  async payout(args: { withdrawalId: number; amount: number; cardNumber: string }): Promise<PayoutResult> {
    const seen = this.sent.get(args.withdrawalId);
    if (seen) return seen;
    const providerTxId = `mockpay:${args.withdrawalId}`;
    const r: PayoutResult = args.cardNumber.endsWith("0000")
      ? { status: "failed", providerTxId, error: "Karta payout qabul qilmaydi" }
      : args.cardNumber.endsWith("1111")
        ? { status: "processing", providerTxId }
        : { status: "paid", providerTxId };
    this.sent.set(args.withdrawalId, r);
    return r;
  }

  async status(args: { withdrawalId: number }): Promise<PayoutResult> {
    const seen = this.sent.get(args.withdrawalId);
    if (!seen) return { status: "not_found", providerTxId: null };
    if (seen.status === "processing") this.sent.set(args.withdrawalId, { ...seen, status: "paid" });
    return seen.status === "processing" ? { ...seen, status: "paid" } : seen;
  }
}

/** PAYOUT_PROVIDER: "manual" (default, no provider: an admin pays from the platform panel) or "mock". */
export function payoutProviderFromEnv(env: NodeJS.ProcessEnv = process.env): PayoutProvider | null {
  const kind = env.PAYOUT_PROVIDER ?? "manual";
  if (kind === "manual") return null;
  if (kind === "mock") {
    if (env.NODE_ENV === "production") throw new Error("PAYOUT_PROVIDER=mock is not allowed in production");
    return new MockPayoutProvider();
  }
  throw new Error(`PAYOUT_PROVIDER=${kind} is not supported yet (manual | mock)`);
}
