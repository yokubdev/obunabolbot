-- Automatic payouts (Dec 2026): every owner has a payout card on file and can let the platform send
-- the cashbox balance to it through the payout provider, with no operator in the loop.

-- The owner's payout card, encrypted like every other card (key outside the DB); last 4 digits for display.
ALTER TABLE owners ADD COLUMN payout_card_enc TEXT;
ALTER TABLE owners ADD COLUMN payout_card_last4 TEXT;
ALTER TABLE owners ADD COLUMN auto_payout BOOLEAN NOT NULL DEFAULT false;

-- 'processing': claimed by the scheduler and handed to the payout provider. A payout whose outcome is
-- unknown (timeout, crash) stays here until the provider's status says paid or failed: it is never re-sent blindly.
ALTER TABLE withdrawals DROP CONSTRAINT withdrawals_status_check;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_status_check
  CHECK (status IN ('pending', 'processing', 'paid', 'rejected'));
ALTER TABLE withdrawals ADD COLUMN provider TEXT;
ALTER TABLE withdrawals ADD COLUMN provider_tx_id TEXT;
ALTER TABLE withdrawals ADD COLUMN attempted_at TIMESTAMPTZ;
-- Created by the scheduler from the owner's auto-payout setting, not by a request in the panel.
ALTER TABLE withdrawals ADD COLUMN is_auto BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX withdrawals_provider_tx_uq ON withdrawals (provider, provider_tx_id) WHERE provider_tx_id IS NOT NULL;
CREATE INDEX withdrawals_open_idx ON withdrawals (status, attempted_at) WHERE status IN ('pending', 'processing');
