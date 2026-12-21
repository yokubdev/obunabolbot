import type { Sql } from "./db.js";
import { AppError } from "./errors.js";
import { encryptCard } from "./cardvault.js";
import { MIN_WITHDRAWAL, normalizeCard, requestWithdrawal } from "./wallet.js";
import type { Owner, Withdrawal } from "./types.js";

/**
 * Automatic payouts: each owner keeps one payout card on file. With auto-payout on, the scheduler moves
 * the withdrawable cashbox balance to that card once a day; every payout (automatic or requested in the
 * panel) is then sent by the payout provider without an operator.
 */

export interface PayoutSettings {
  /** "•••• 1234", or null when no card is saved. */
  card: string | null;
  autoPayout: boolean;
}

export async function getPayoutSettings(sql: Sql, ownerId: number): Promise<PayoutSettings> {
  const [o] = await sql<Pick<Owner, "payout_card_last4" | "auto_payout">[]>`
    SELECT payout_card_last4, auto_payout FROM owners WHERE id = ${ownerId}`;
  return { card: o?.payout_card_last4 ? `•••• ${o.payout_card_last4}` : null, autoPayout: !!o?.auto_payout };
}

/** Saves (or replaces) the owner's payout card, encrypted. */
export async function savePayoutCard(sql: Sql, ownerId: number, card: string, cardKey: Buffer): Promise<PayoutSettings> {
  const digits = normalizeCard(card);
  await sql`UPDATE owners SET payout_card_enc = ${encryptCard(digits, cardKey)}, payout_card_last4 = ${digits.slice(-4)}
            WHERE id = ${ownerId}`;
  return getPayoutSettings(sql, ownerId);
}

export async function setAutoPayout(sql: Sql, ownerId: number, on: boolean): Promise<PayoutSettings> {
  const [o] = await sql<{ id: number }[]>`
    UPDATE owners SET auto_payout = ${on} WHERE id = ${ownerId} AND (${!on} OR payout_card_enc IS NOT NULL) RETURNING id`;
  if (!o) throw new AppError("no_card", "Avval pul tushadigan kartani saqlang");
  return getPayoutSettings(sql, ownerId);
}

/** At most one automatic payout per owner per this many hours, so fees stay low. */
export const AUTO_PAYOUT_EVERY_HOURS = 24;

/**
 * Creates the day's automatic payouts: for each owner with auto-payout on, a saved card, and at least
 * MIN_WITHDRAWAL withdrawable, the whole withdrawable balance becomes one pending payout.
 * Owners whose payouts are frozen (channel in review or blocked) are skipped.
 */
export async function createAutoWithdrawals(sql: Sql, cardKey: Buffer): Promise<{ created: Withdrawal[]; skipped: number }> {
  const due = await sql<{ owner_id: number; available: number }[]>`
    SELECT o.id AS owner_id,
           COALESCE((SELECT SUM(l.amount) FROM ledger_entries l
                     WHERE l.owner_id = o.id AND (l.available_at <= now() OR l.type = 'withdrawal')), 0)::bigint AS available
    FROM owners o
    WHERE o.auto_payout AND o.payout_card_enc IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.owner_id = o.id AND w.is_auto
                        AND w.created_at > now() - make_interval(hours => ${AUTO_PAYOUT_EVERY_HOURS}))`;
  const created: Withdrawal[] = [];
  let skipped = 0;
  for (const r of due) {
    if (r.available < MIN_WITHDRAWAL) continue;
    try {
      created.push(await requestWithdrawal(sql, r.owner_id, r.available, null, cardKey, { auto: true }));
    } catch (e) {
      // Frozen payouts, a race with a manual request, the daily limit: try again on a later pass.
      if (!(e instanceof AppError)) throw e;
      skipped++;
    }
  }
  return { created, skipped };
}

export type PayoutRow = Withdrawal & { owner_tg_id: number };

/**
 * Claims pending payouts for the provider: pending → processing, in one statement with SKIP LOCKED,
 * so two scheduler runs can never send the same payout. The claim is taken before the provider is called;
 * if the process dies in between, the row stays 'processing' and listStuckPayouts asks the provider about it.
 */
export const claimPendingPayouts = (sql: Sql, provider: string, limit = 20) => sql<PayoutRow[]>`
  WITH c AS (
    UPDATE withdrawals SET status = 'processing', provider = ${provider}, attempted_at = now()
    WHERE id IN (SELECT id FROM withdrawals WHERE status = 'pending' AND card_enc IS NOT NULL
                 ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING *
  )
  SELECT c.*, o.tg_id AS owner_tg_id FROM c JOIN owners o ON o.id = c.owner_id ORDER BY c.id`;

/** The provider accepted the payout but has not finished it: remember its reference for status checks. */
export async function setPayoutReference(sql: Sql, id: number, providerTxId: string): Promise<void> {
  await sql`UPDATE withdrawals SET provider_tx_id = ${providerTxId} WHERE id = ${id} AND status = 'processing'`;
}

/** The provider confirmed it never received the payout: it may be sent again on the next pass. */
export async function releasePayout(sql: Sql, id: number): Promise<void> {
  await sql`UPDATE withdrawals SET status = 'pending', attempted_at = NULL WHERE id = ${id} AND status = 'processing'`;
}

/** Payouts in 'processing' for a while: the outcome is asked from the provider, never assumed. */
export const listStuckPayouts = (sql: Sql, provider: string, olderThanMinutes = 10) => sql<PayoutRow[]>`
  SELECT w.*, o.tg_id AS owner_tg_id FROM withdrawals w JOIN owners o ON o.id = w.owner_id
  WHERE w.status = 'processing' AND w.provider = ${provider}
    AND w.attempted_at < now() - make_interval(mins => ${olderThanMinutes})
  ORDER BY w.id LIMIT 50`;
