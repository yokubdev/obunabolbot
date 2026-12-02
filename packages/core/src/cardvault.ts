import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Sql } from "./db.js";

/**
 * Payout card numbers are encrypted at rest with AES-256-GCM. The key (32 bytes, base64 in
 * CARD_ENC_KEY) lives in the environment, never in the database, so a DB dump alone leaks no cards.
 * Format: "v1:<iv b64>:<tag b64>:<ciphertext b64>".
 */
export function parseCardKey(b64: string): Buffer {
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("CARD_ENC_KEY must be 32 bytes, base64-encoded");
  return key;
}

export function encryptCard(digits: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(digits, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function decryptCard(blob: string, key: Buffer): string {
  const [v, iv, tag, data] = blob.split(":");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("unknown card blob format");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(data, "base64")), d.final()]).toString("utf8");
}

/** True for a value produced by encryptCard. */
export const isEncrypted = (value: string) => value.startsWith("v1:");

/**
 * Encrypts secrets that older versions stored in the clear: saved card tokens (they charge a card
 * without an SMS code) and the full card numbers of payouts that were pending before 002.
 * Idempotent; run on every boot, after migrations.
 */
export async function encryptLegacySecrets(sql: Sql, key: Buffer): Promise<{ tokens: number; cards: number }> {
  let tokens = 0;
  let cards = 0;
  const subs = await sql<{ id: number; card_token: string }[]>`
    SELECT id, card_token FROM subscriptions WHERE card_token IS NOT NULL AND card_token NOT LIKE 'v1:%'`;
  for (const s of subs) {
    const r = await sql`UPDATE subscriptions SET card_token = ${encryptCard(s.card_token, key)}
                        WHERE id = ${s.id} AND card_token = ${s.card_token}`;
    tokens += r.count;
  }
  const ws = await sql<{ id: number; card_number: string }[]>`
    SELECT id, card_number FROM withdrawals WHERE card_enc IS NULL AND length(card_number) > 4`;
  for (const w of ws) {
    const digits = w.card_number.replace(/\D/g, "");
    const r = await sql`UPDATE withdrawals SET card_enc = ${encryptCard(digits, key)}, card_number = ${digits.slice(-4)}
                        WHERE id = ${w.id} AND card_enc IS NULL`;
    cards += r.count;
  }
  return { tokens, cards };
}
