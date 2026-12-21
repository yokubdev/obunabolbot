import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  claimDueRenewals, claimPaymentForConfirm, claimReminders, confirmPayment, createDb, createPayment, createPlan, decryptCard,
  encryptCard, expireDue, getWallet, hasActiveAccess, markPaymentPendingOtp, markWithdrawalPaid, MAX_OTP_ATTEMPTS, migrate,
  registerChannel, rejectWithdrawal, releasePaymentClaim, requestWithdrawal, upsertOwner, upsertSubscriber, assertCheckoutRate,
  updateChannel, createPlan as addPlan, createPromo, resolvePromo, listPromos, setPromoActive, getPlan, startTrial, acceptRules, screenText, screenChannel, reportChannel, setModeration, listModeration,
  recordCharge, markPaymentFailed, listUnbookedCharges, encryptLegacySecrets, isEncrypted,
  savePayoutCard, setAutoPayout, getPayoutSettings, claimPendingPayouts,
  type Sql,
} from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const cfg = { commissionBps: 1000, holdHours: 0 };
const KEY = Buffer.alloc(32, 7);

describe("card vault", () => {
  it("round-trips, uses a fresh IV, and refuses a wrong key", () => {
    const a = encryptCard("8600123456784417", KEY);
    expect(a).not.toContain("8600");
    expect(encryptCard("8600123456784417", KEY)).not.toBe(a);
    expect(decryptCard(a, KEY)).toBe("8600123456784417");
    expect(() => decryptCard(a, Buffer.alloc(32, 1))).toThrow();
  });
});

d("virtual cashbox", () => {
  let sql: Sql;
  beforeAll(async () => {
    sql = createDb(url!);
    await sql`DROP SCHEMA public CASCADE`;
    await sql`CREATE SCHEMA public`;
    await migrate(sql);
  });
  afterAll(async () => sql.end());
  beforeEach(async () => {
    await sql`TRUNCATE ledger_entries, withdrawals, payments, subscriptions, plans, channels, subscribers, owners RESTART IDENTITY CASCADE`;
  });

  async function setup() {
    const owner = await upsertOwner(sql, { id: 111, first_name: "Jasur" });
    const channel = await acceptRules(sql, owner.id, (await registerChannel(sql, owner.id, { id: -1001, title: "Fitness Akademiya" })).id);
    const plan = await createPlan(sql, owner.id, channel.id, { title: "1 oy", duration_days: 30, price: 4_900_000 });
    const sub = await upsertSubscriber(sql, { id: 222, first_name: "Aziz" });
    return { owner, channel, plan, sub };
  }

  async function pay(subscriberId: number, planId: number, c = cfg) {
    const { payment } = await createPayment(sql, { subscriberId, planId, provider: "mock", autoRenew: false });
    return confirmPayment(sql, payment.id, c);
  }

  it("credits payment minus commission and grants access", async () => {
    const { owner, channel, plan, sub } = await setup();
    expect(channel.slug).toBe("fitness-akademiya");
    const r = await pay(sub.id, plan.id);
    expect(r.alreadyPaid).toBe(false);
    expect(r.wasActive).toBe(false);
    const w = await getWallet(sql, owner.id);
    expect(w.available).toBe(4_410_000); // 49 000 - 10%
    expect(w.commissionThisMonth).toBe(490_000);
    expect(await hasActiveAccess(sql, 222, -1001)).toBe(true);
  });

  it("is idempotent when the same payment is confirmed twice", async () => {
    const { owner, plan, sub } = await setup();
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
    const [a, b] = await Promise.all([confirmPayment(sql, payment.id, cfg), confirmPayment(sql, payment.id, cfg)]);
    expect([a.alreadyPaid, b.alreadyPaid].sort()).toEqual([false, true]);
    expect((await getWallet(sql, owner.id)).available).toBe(4_410_000);
  });

  it("keeps new money on hold until the hold window passes", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id, { commissionBps: 1000, holdHours: 24 });
    const w = await getWallet(sql, owner.id);
    expect(w.available).toBe(0);
    expect(w.pending).toBe(4_410_000);
  });

  it("extends an active subscription from its current end date", async () => {
    const { plan, sub } = await setup();
    const first = await pay(sub.id, plan.id);
    const second = await pay(sub.id, plan.id);
    expect(second.wasActive).toBe(true);
    const diffDays = (second.subscription.expires_at.getTime() - first.subscription.expires_at.getTime()) / 86400_000;
    expect(Math.round(diffDays)).toBe(30);
  });

  it("never lets parallel withdrawals overdraw the cashbox", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    const results = await Promise.allSettled([
      requestWithdrawal(sql, owner.id, 3_000_000, "9860 1234 5678 4417", KEY),
      requestWithdrawal(sql, owner.id, 3_000_000, "9860 1234 5678 4417", KEY),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await getWallet(sql, owner.id)).available).toBe(1_410_000);
  });

  it("keeps one encrypted payout card per owner and pays to it by default", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    await expect(setAutoPayout(sql, owner.id, true)).rejects.toThrow(/kartani saqlang/);
    await expect(requestWithdrawal(sql, owner.id, 1_000_000, null, KEY)).rejects.toThrow(/kartani saqlang/);
    expect(await savePayoutCard(sql, owner.id, "9860 1234 5678 4417", KEY)).toEqual({ card: "•••• 4417", autoPayout: false });
    const [o] = await sql<{ payout_card_enc: string }[]>`SELECT payout_card_enc FROM owners WHERE id = ${owner.id}`;
    expect(o!.payout_card_enc).not.toContain("9860");
    expect(decryptCard(o!.payout_card_enc, KEY)).toBe("9860123456784417");
    expect((await setAutoPayout(sql, owner.id, true)).autoPayout).toBe(true);
    const w = await requestWithdrawal(sql, owner.id, 1_000_000, null, KEY);
    expect(w.card_number).toBe("4417");
    expect(decryptCard(w.card_enc!, KEY)).toBe("9860123456784417");
    // Two schedulers claiming at once: each payout goes to exactly one of them.
    const [a, b] = await Promise.all([claimPendingPayouts(sql, "mock"), claimPendingPayouts(sql, "mock")]);
    expect(a.length + b.length).toBe(1);
    expect((await getPayoutSettings(sql, owner.id)).card).toBe("•••• 4417");
  });

  it("returns money to the cashbox when a withdrawal is rejected", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    const w1 = await requestWithdrawal(sql, owner.id, 2_000_000, "8600123456784417", KEY);
    const w2 = await requestWithdrawal(sql, owner.id, 1_000_000, "8600123456784417", KEY);
    await markWithdrawalPaid(sql, w1.id);
    await rejectWithdrawal(sql, w2.id, "karta bloklangan");
    expect((await getWallet(sql, owner.id)).available).toBe(2_410_000);
    await expect(markWithdrawalPaid(sql, w2.id)).rejects.toThrow();
  });

  it("rejects bad cards and tiny amounts", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    await expect(requestWithdrawal(sql, owner.id, 2_000_000, "1234", KEY)).rejects.toThrow(/Karta/);
    await expect(requestWithdrawal(sql, owner.id, 500, "9860123456784417", KEY)).rejects.toThrow(/10 000/);
  });

  it("reminds once and expires overdue subscriptions", async () => {
    const { plan, sub } = await setup();
    const r = await pay(sub.id, plan.id);
    await sql`UPDATE subscriptions SET expires_at = now() + interval '2 days' WHERE id = ${r.subscription.id}`;
    expect(await claimReminders(sql, 3)).toHaveLength(1);
    expect(await claimReminders(sql, 3)).toHaveLength(0);
    await sql`UPDATE subscriptions SET expires_at = now() + interval '5 hours' WHERE id = ${r.subscription.id}`;
    expect(await claimReminders(sql, 3)).toHaveLength(0);
    expect(await claimReminders(sql, 1)).toHaveLength(1);
    expect(await claimReminders(sql, 1)).toHaveLength(0);
    await sql`UPDATE subscriptions SET expires_at = now() - interval '1 minute' WHERE id = ${r.subscription.id}`;
    const expired = await expireDue(sql);
    expect(expired.map((e) => e.subscriber_tg_id)).toEqual([222]);
    expect(await hasActiveAccess(sql, 222, -1001)).toBe(false);
  });

  it("stores only the last 4 digits in clear and the full card encrypted", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    const w = await requestWithdrawal(sql, owner.id, 2_000_000, "8600 1234 5678 4417", KEY);
    expect(w.card_number).toBe("4417");
    expect(decryptCard(w.card_enc!, KEY)).toBe("8600123456784417");
  });

  it("lets only one request confirm a payment and limits SMS code attempts", async () => {
    const { plan, sub } = await setup();
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
    // Booking money before the provider charged is refused.
    await markPaymentPendingOtp(sql, payment.id, "s1");
    await expect(confirmPayment(sql, payment.id, cfg)).rejects.toThrow(/tasdiqlanmagan/);
    const claims = await Promise.all([1, 2, 3].map(() => claimPaymentForConfirm(sql, payment.id, sub.id)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    // Someone else's subscriber id can never claim it.
    await releasePaymentClaim(sql, payment.id);
    expect(await claimPaymentForConfirm(sql, payment.id, sub.id + 999)).toBeNull();
    for (let i = 1; i < MAX_OTP_ATTEMPTS; i++) {
      expect(await claimPaymentForConfirm(sql, payment.id, sub.id)).not.toBeNull();
      await releasePaymentClaim(sql, payment.id);
    }
    expect(await claimPaymentForConfirm(sql, payment.id, sub.id)).toBeNull();
    const [p] = await sql`SELECT status FROM payments WHERE id = ${payment.id}`;
    expect(p!.status).toBe("failed");
  });

  it("limits how many card payments a subscriber can start", async () => {
    const { plan, sub } = await setup();
    for (let i = 0; i < 5; i++) await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
    await expect(assertCheckoutRate(sql, sub.id)).rejects.toThrow(/urinish/);
  });

  it("claims a due renewal only once", async () => {
    const { plan, sub } = await setup();
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: true });
    await confirmPayment(sql, payment.id, cfg, { cardToken: "tok" });
    await sql`UPDATE subscriptions SET expires_at = now() + interval '5 hours'`;
    const [a, b] = await Promise.all([claimDueRenewals(sql), claimDueRenewals(sql)]);
    expect(a.length + b.length).toBe(1);
    expect((a[0] ?? b[0])!.last_amount).toBe(4_900_000);
  });

  it("refuses reserved or taken channel links and absurd prices", async () => {
    const { owner, channel } = await setup();
    await expect(updateChannel(sql, owner.id, channel.id, { slug: "api" })).rejects.toThrow(/band/);
    const other = await registerChannel(sql, owner.id, { id: -1002, title: "Boshqa" });
    await expect(updateChannel(sql, owner.id, other.id, { slug: "fitness-akademiya" })).rejects.toThrow(/band/);
    await expect(addPlan(sql, owner.id, channel.id, { title: "x", duration_days: 30, price: 10_000_000_001 })).rejects.toThrow(/ko'pi/);
  });

  it("applies a promo code to the first payment only, once per subscriber", async () => {
    const { owner, channel, plan, sub } = await setup();
    await createPromo(sql, owner.id, channel.id, { code: "bahor20", kind: "percent", value: 20, maxUses: 2 });
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: true, promoCode: "Bahor20" });
    expect(payment.amount).toBe(3_920_000);
    expect(payment.list_price).toBe(4_900_000);
    await confirmPayment(sql, payment.id, cfg, { cardToken: "tok" });
    const [promo] = await listPromos(sql, owner.id, channel.id);
    expect(promo!.used_count).toBe(1);
    await expect(resolvePromo(sql, plan, "BAHOR20", sub.id)).rejects.toThrow(/allaqachon/);
    // The renewal is at full price and is not mistaken for a price change.
    await sql`UPDATE subscriptions SET expires_at = now() + interval '5 hours'`;
    const [due] = await claimDueRenewals(sql);
    expect(due!.last_amount).toBe(4_900_000);
    expect(due!.plan_price).toBe(4_900_000);
  });

  it("rejects expired, used-up, disabled, foreign and other-plan codes with one message", async () => {
    const { owner, channel, plan, sub } = await setup();
    const other = await addPlan(sql, owner.id, channel.id, { title: "1 yil", duration_days: 365, price: 40_000_000 });
    const p1 = await createPromo(sql, owner.id, channel.id, { code: "ONE", kind: "amount", value: 1_000_000, maxUses: 1 });
    await sql`UPDATE promo_codes SET used_count = 1 WHERE id = ${p1.id}`;
    const p2 = await createPromo(sql, owner.id, channel.id, { code: "OFF", kind: "percent", value: 10 });
    await setPromoActive(sql, owner.id, p2.id, false);
    const p3 = await createPromo(sql, owner.id, channel.id, { code: "OLD", kind: "percent", value: 10 });
    await sql`UPDATE promo_codes SET expires_at = now() - interval '1 minute' WHERE id = ${p3.id}`;
    await createPromo(sql, owner.id, channel.id, { code: "YEAR", kind: "percent", value: 10, planId: other.id });
    const ch2 = await registerChannel(sql, owner.id, { id: -1003, title: "Ikkinchi" });
    await createPromo(sql, owner.id, ch2.id, { code: "ELSE", kind: "percent", value: 10 });
    for (const c of ["ONE", "OFF", "OLD", "YEAR", "ELSE", "NOPE", "x'; --"])
      await expect(resolvePromo(sql, plan, c, sub.id)).rejects.toThrow(/yaroqsiz/);
    expect((await resolvePromo(sql, await getPlan(sql, other.id), "YEAR", sub.id)).price).toBe(36_000_000);
  });

  it("validates promo codes and never discounts below 1 000 so'm", async () => {
    const { owner, channel, plan, sub } = await setup();
    const stranger = await upsertOwner(sql, { id: 999, first_name: "X" });
    await expect(createPromo(sql, stranger.id, channel.id, { code: "HACK", kind: "percent", value: 50 })).rejects.toThrow();
    await expect(createPromo(sql, owner.id, channel.id, { code: "BIG", kind: "percent", value: 95 })).rejects.toThrow(/90/);
    await expect(createPromo(sql, owner.id, channel.id, { code: "a b", kind: "percent", value: 5 })).rejects.toThrow(/Kod/);
    await createPromo(sql, owner.id, channel.id, { code: "HUGE", kind: "amount", value: 999_999_999 });
    await expect(createPromo(sql, owner.id, channel.id, { code: "huge", kind: "percent", value: 5 })).rejects.toThrow(/bor/);
    expect((await resolvePromo(sql, plan, "HUGE", sub.id)).price).toBe(100_000);
  });

  it("gives a free trial once, then a payment extends it", async () => {
    const { owner, channel, plan, sub } = await setup();
    await expect(startTrial(sql, sub.id, channel.id)).rejects.toThrow(/sinov yo'q/);
    await updateChannel(sql, owner.id, channel.id, { trialDays: 3, perks: [" Video ", "", "Chat"], welcomeText: "Salom!" });
    const t = await startTrial(sql, sub.id, channel.id);
    expect(t.is_trial).toBe(true);
    expect(await hasActiveAccess(sql, 222, -1001)).toBe(true);
    await expect(startTrial(sql, sub.id, channel.id)).rejects.toThrow(/yangi obunachilar/);
    const r = await pay(sub.id, plan.id);
    expect(r.wasActive).toBe(true);
    expect(r.subscription.is_trial).toBe(false);
    expect(r.subscription.expires_at.getTime() - t.expires_at.getTime()).toBe(30 * 86400_000);
    const [ch] = await sql`SELECT perks, welcome_text FROM channels WHERE id = ${channel.id}`;
    expect(ch!.perks).toEqual(["Video", "Chat"]);
    await expect(updateChannel(sql, owner.id, channel.id, { trialDays: 31 })).rejects.toThrow(/0–30/);
    await expect(updateChannel(sql, owner.id, channel.id, { perks: Array(7).fill("x") })).rejects.toThrow(/6 ta/);
  });

  it("registers a supergroup as a group", async () => {
    const { owner } = await setup();
    const g = await registerChannel(sql, owner.id, { id: -1009, title: "Yopiq guruh", type: "supergroup" });
    expect(g.chat_type).toBe("supergroup");
  });

  it("does not sell before the owner accepts the rules", async () => {
    const owner = await upsertOwner(sql, { id: 111, first_name: "Jasur" });
    const ch = await registerChannel(sql, owner.id, { id: -1005, title: "Yangi" });
    const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 4_900_000 });
    const sub = await upsertSubscriber(sql, { id: 222, first_name: "Aziz" });
    await expect(createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false })).rejects.toThrow(/rozilik/);
    const stranger = await upsertOwner(sql, { id: 999, first_name: "X" });
    await expect(acceptRules(sql, stranger.id, ch.id)).rejects.toThrow();
    await acceptRules(sql, owner.id, ch.id);
    await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
  });

  it("screens texts by word start in Latin, Cyrillic and Russian", () => {
    expect(screenText("Fitness va sog'lom ovqat").words).toEqual([]);
    expect(screenText("Essex football club").words).toEqual([]);
    expect(screenText("Eksklyuziv 18+ video").reasons).toEqual(["adult"]);
    expect(screenText("Порно каналы").reasons).toEqual(["adult"]);
    expect(screenText("Kafolatli daromad har kuni").reasons).toEqual(["fraud"]);
    expect(screenText("Лучшие ставки на спорт").reasons).toEqual(["drugs"]);
  });

  it("sends flagged or reported channels to review, freezes payouts and blocks sales when blocked", async () => {
    const { owner, channel, plan, sub } = await setup();
    await pay(sub.id, plan.id);
    await updateChannel(sql, owner.id, channel.id, { description: "Eng zo'r 18+ kontent" });
    expect(await screenChannel(sql, channel.id)).toEqual(["18+"]);
    await expect(requestWithdrawal(sql, owner.id, 1_000_000, "8600123456784417", KEY)).rejects.toThrow(/tekshiruvda/);
    // Still sells while in review.
    await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
    await setModeration(sql, channel.id, "active", null);
    expect(await screenChannel(sql, channel.id)).toBeNull(); // approved words do not flag again
    await updateChannel(sql, owner.id, channel.id, { description: "Eng zo'r 18+ kontent, kazino" });
    expect(await screenChannel(sql, channel.id)).toEqual(["kazino"]);
    await setModeration(sql, channel.id, "active", null);
    await requestWithdrawal(sql, owner.id, 1_000_000, "8600123456784417", KEY);

    const subs = await Promise.all([301, 302, 303].map((id) => upsertSubscriber(sql, { id, first_name: "S" })));
    expect((await reportChannel(sql, channel.id, subs[0]!.id, "fraud", "")).sentToReview).toBe(false);
    await reportChannel(sql, channel.id, subs[0]!.id, "fraud", "yana"); // a repeat does not count twice
    await reportChannel(sql, channel.id, subs[1]!.id, "adult", "");
    expect((await reportChannel(sql, channel.id, subs[2]!.id, "other", "")).sentToReview).toBe(true);
    const [row] = await listModeration(sql);
    expect(row!.open_reports).toBe(3);

    await setModeration(sql, channel.id, "blocked", "Firibgarlik");
    await expect(createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false })).rejects.toThrow(/qabul qilmayapti/);
    const [s] = await sql`SELECT auto_renew FROM subscriptions WHERE channel_id = ${channel.id}`;
    expect(s!.auto_renew).toBe(false);
    await expect(requestWithdrawal(sql, owner.id, 1_000_000, "8600123456784417", KEY)).rejects.toThrow(/bloklangan/);
  });

  it("holds money longer for new channels", async () => {
    const { owner, plan, sub } = await setup();
    await pay(sub.id, plan.id, { commissionBps: 1000, holdHours: 0, newChannelHoldHours: 168 });
    const w = await getWallet(sql, owner.id);
    expect(w.available).toBe(0);
    expect(w.pending).toBe(4_410_000);
  });
  it("takes no new subscribers while a channel is in review, but lets paying ones renew", async () => {
    const { channel, plan, sub } = await setup();
    await pay(sub.id, plan.id); // Aziz paid before the review
    const newcomer = await upsertSubscriber(sql, { id: 333, first_name: "Yangi" });
    await updateChannel(sql, channel.owner_id, channel.id, { trialDays: 3 });
    await sql`UPDATE channels SET moderation = 'pending' WHERE id = ${channel.id}`;
    await expect(createPayment(sql, { subscriberId: newcomer.id, planId: plan.id, provider: "mock", autoRenew: false }))
      .rejects.toThrow(/tekshiruvda/);
    await expect(startTrial(sql, newcomer.id, channel.id)).rejects.toThrow(/tekshiruvda/);
    const r = await pay(sub.id, plan.id);
    expect(r.wasActive).toBe(true);
  });

  it("books a recorded charge even after a failed booking, and never marks it failed", async () => {
    const { owner, plan, sub } = await setup();
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: false });
    await recordCharge(sql, payment.id, "mock:tx-1");
    await markPaymentFailed(sql, payment.id, "db went away"); // what the old renewal path did
    expect((await sql`SELECT status FROM payments WHERE id = ${payment.id}`)[0]!.status).toBe("created");
    expect(await listUnbookedCharges(sql)).toHaveLength(0); // too fresh: the charging request may still finish
    await sql`UPDATE payments SET charged_at = now() - interval '10 minutes' WHERE id = ${payment.id}`;
    const [u] = await listUnbookedCharges(sql);
    expect(u).toMatchObject({ payment_id: payment.id, subscriber_tg_id: 222 });
    const r = await confirmPayment(sql, payment.id, cfg);
    expect(r.payment.provider_tx_id).toBe("mock:tx-1");
    expect((await getWallet(sql, owner.id)).available).toBe(4_410_000);
    expect(await listUnbookedCharges(sql)).toHaveLength(0);
  });

  it("encrypts card tokens and payout cards left in the clear by older versions", async () => {
    const { owner, plan, sub } = await setup();
    const { payment } = await createPayment(sql, { subscriberId: sub.id, planId: plan.id, provider: "mock", autoRenew: true });
    await confirmPayment(sql, payment.id, cfg, { cardToken: "plain-token" });
    await sql`INSERT INTO withdrawals (owner_id, amount, card_number, status) VALUES (${owner.id}, 1000000, '8600123456784417', 'pending')`;
    expect(await encryptLegacySecrets(sql, KEY)).toEqual({ tokens: 1, cards: 1 });
    const [s] = await sql<{ card_token: string }[]>`SELECT card_token FROM subscriptions`;
    expect(isEncrypted(s!.card_token)).toBe(true);
    expect(decryptCard(s!.card_token, KEY)).toBe("plain-token");
    const [w] = await sql<{ card_number: string; card_enc: string }[]>`SELECT card_number, card_enc FROM withdrawals`;
    expect(w!.card_number).toBe("4417");
    expect(decryptCard(w!.card_enc, KEY)).toBe("8600123456784417");
    expect(await encryptLegacySecrets(sql, KEY)).toEqual({ tokens: 0, cards: 0 }); // idempotent
  });
});
