import type { Api } from "grammy";
import {
  claimDueRenewals, claimReminders, commissionFor, confirmPayment, createPayment, decryptCard, expireDue, formatSom, getPlan,
  listUnbookedCharges, markPaymentFailed, recordCharge, stopAutoRenew, type LedgerConfig, type Sql,
} from "@obuna/core";
import type { CardPaymentProvider } from "@obuna/atmos";
import { grantAccess, notifyOwnerSale, notifyRenewed, revokeAccess, sendReminder, webAppButton } from "@obuna/telegram";

export interface JobDeps {
  sql: Sql;
  api: Api;
  provider: CardPaymentProvider;
  ledger: LedgerConfig;
  /** CARD_ENC_KEY: saved card tokens are stored encrypted. */
  cardKey: Buffer;
  webAppUrl: string;
  log?: (msg: string) => void;
}

/** One pass of the scheduler: book stray charges, auto-renew, remind, then expire. Safe to run often and concurrently-safe per row. */
export async function runJobs(d: JobDeps) {
  const log = d.log ?? (() => {});
  const renewUrl = (slug: string) => `${d.webAppUrl}/c/${slug}`;
  const stats = { reconciled: 0, renewed: 0, renewFailed: 0, reminded: 0, expired: 0 };

  // Cards that were charged but whose booking failed (crash, DB error): book them and send what was missed.
  // confirmPayment locks the row and is idempotent, so a request finishing the same payment is harmless.
  for (const u of await listUnbookedCharges(d.sql)) {
    try {
      const r = await confirmPayment(d.sql, u.payment_id, d.ledger);
      if (r.alreadyPaid) continue;
      stats.reconciled++;
      log(`payment ${u.payment_id}: charged earlier, booked now`);
      const plan = await getPlan(d.sql, r.payment.plan_id);
      const [owner] = await d.sql<{ tg_id: number }[]>`SELECT tg_id FROM owners WHERE id = ${r.channel.owner_id}`;
      const tasks = [
        r.wasActive
          ? notifyRenewed(d.api, { tgUserId: u.subscriber_tg_id, channelTitle: r.channel.title, expiresAt: r.subscription.expires_at, amount: r.payment.amount })
          : grantAccess(d.api, {
              tgChatId: r.channel.tg_chat_id, tgUserId: u.subscriber_tg_id, channelTitle: r.channel.title,
              expiresAt: r.subscription.expires_at, amount: r.payment.amount, welcomeText: r.channel.welcome_text,
            }),
        notifyOwnerSale(d.api, {
          ownerTgId: owner!.tg_id, subscriberName: u.subscriber_name, planTitle: plan.title, amount: r.payment.amount,
          credited: r.payment.amount - commissionFor(r.payment.amount, d.ledger.commissionBps),
        }),
      ];
      for (const t of await Promise.allSettled(tasks)) if (t.status === "rejected") log(`notify failed: ${String(t.reason)}`);
    } catch (e) {
      log(`booking charged payment ${u.payment_id} failed: ${(e as Error).message}`);
    }
  }

  for (const r of await claimDueRenewals(d.sql)) {
    // Never charge a card more than the subscriber agreed to, or for a plan that is no longer sold.
    if (!r.plan_active || (r.last_amount !== null && r.plan_price !== r.last_amount)) {
      await stopAutoRenew(d.sql, r.subscription_id);
      stats.renewFailed++;
      const why = r.plan_active ? `narx ${formatSom(r.plan_price)} ga o'zgardi` : "tarif endi sotilmayapti";
      await d.api
        .sendMessage(r.subscriber_tg_id, `«${r.channel_title}» obunasini avtomatik uzaytirmadik: ${why}. Davom ettirish uchun qo'lda uzaytiring.`, {
          reply_markup: webAppButton("Uzaytirish", renewUrl(r.channel_slug)),
        })
        .catch(() => {});
      continue;
    }
    let cardToken: string;
    try {
      cardToken = decryptCard(r.card_token, d.cardKey);
    } catch (e) {
      // Wrong CARD_ENC_KEY or a damaged value: never guess, let the subscriber renew by hand.
      await stopAutoRenew(d.sql, r.subscription_id);
      stats.renewFailed++;
      log(`renewal ${r.subscription_id}: card token unreadable (${(e as Error).message}), auto-renew stopped`);
      continue;
    }
    let paymentId: number | null = null;
    try {
      const { payment, channel } = await createPayment(d.sql, {
        subscriberId: r.subscriber_id, planId: r.plan_id, provider: d.provider.name, autoRenew: true,
      });
      paymentId = payment.id;
      const { providerTxId } = await d.provider.chargeToken({ paymentId: payment.id, amount: payment.amount, cardToken });
      // Written down before booking: if booking fails below, the next pass books it (markPaymentFailed skips charged rows).
      await recordCharge(d.sql, payment.id, providerTxId);
      const res = await confirmPayment(d.sql, payment.id, d.ledger, { providerTxId, cardToken: r.card_token });
      stats.renewed++;
      await notifyRenewed(d.api, {
        tgUserId: r.subscriber_tg_id, channelTitle: channel.title, expiresAt: res.subscription.expires_at, amount: payment.amount,
      }).catch(() => {});
    } catch (e) {
      // One bad row must not stop the others; the claim keeps it from being retried for 20 hours.
      stats.renewFailed++;
      if (paymentId !== null) await markPaymentFailed(d.sql, paymentId, (e as Error).message).catch(() => {});
      log(`renewal ${r.subscription_id} failed: ${(e as Error).message}`);
    }
  }

  for (const days of [3, 1] as const) {
    for (const r of await claimReminders(d.sql, days)) {
      stats.reminded++;
      await sendReminder(d.api, {
        tgUserId: r.subscriber_tg_id, channelTitle: r.channel_title, expiresAt: r.expires_at,
        autoRenew: r.auto_renew, price: r.plan_price, renewUrl: renewUrl(r.channel_slug),
      }).catch((e) => log(`reminder failed: ${e}`));
    }
  }

  for (const r of await expireDue(d.sql)) {
    stats.expired++;
    await revokeAccess(d.api, {
      tgChatId: r.tg_chat_id, tgUserId: r.subscriber_tg_id, channelTitle: r.channel_title, renewUrl: renewUrl(r.channel_slug),
    }).catch((e) => log(`revoke failed: ${e}`));
  }
  return stats;
}
