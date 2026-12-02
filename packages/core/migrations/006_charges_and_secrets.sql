-- Audit fixes (Dec 2026).

-- A charge the provider confirmed is written down before the ledger is booked. If booking then fails
-- (database hiccup, restart), the payment is not lost: the scheduler finds the row and books it.
ALTER TABLE payments ADD COLUMN charged_tx_id TEXT;
ALTER TABLE payments ADD COLUMN charged_at TIMESTAMPTZ;
CREATE INDEX payments_unbooked_idx ON payments (charged_at) WHERE charged_tx_id IS NOT NULL AND status <> 'paid';

-- 002 shortened only the payouts that were already processed; the ones pending then were processed
-- later with the full number still in card_number. Pending ones are encrypted on boot (needs the key).
UPDATE withdrawals SET card_number = right(card_number, 4) WHERE status <> 'pending' AND length(card_number) > 4;
