import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import {
  confirmPayment, createDb, createPayment, createPlan, getWallet, migrate, registerChannel, upsertOwner, upsertSubscriber,
  type Sql, acceptRules, encryptCard, recordCharge, savePayoutCard, setAutoPayout, requestWithdrawal } from "@obuna/core";
import { MockPayoutProvider, MockProvider, type PayoutProvider } from "@obuna/atmos";
import { runJobs } from "../src/jobs.js";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const ledger = { commissionBps: 1000, holdHours: 0 };
const cardKey = Buffer.alloc(32, 3);
const tok = () => encryptCard("tok", cardKey);

d("scheduler", () => {
  let sql: Sql;
  const api = {
    sendMessage: vi.fn(async () => ({})),
    banChatMember: vi.fn(async () => true),
    unbanChatMember: vi.fn(async () => true),
    createChatInviteLink: vi.fn(async () => ({ invite_link: "https://t.me/+x" })),
  };
  beforeAll(async () => {
    sql = createDb(url!);
    await sql`DROP SCHEMA public CASCADE`;
    await sql`CREATE SCHEMA public`;
    await migrate(sql);
  });
  afterAll(async () => sql.end());

  it("renews saved cards, reminds, and removes unpaid members", async () => {
    const owner = await upsertOwner(sql, { id: 1, first_name: "Owner" });
    const ch = await registerChannel(sql, owner.id, { id: -100, title: "Kanal" });
    await acceptRules(sql, owner.id, ch.id);
    const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 1_000_000 });
    const renewing = await upsertSubscriber(sql, { id: 10, first_name: "Auto" });
    const lapsing = await upsertSubscriber(sql, { id: 20, first_name: "Manual" });
    for (const [s, auto] of [[renewing, true], [lapsing, false]] as const) {
      const { payment } = await createPayment(sql, { subscriberId: s.id, planId: plan.id, provider: "mock", autoRenew: auto });
      await confirmPayment(sql, payment.id, ledger, { cardToken: auto ? tok() : null });
    }
    // Both end in 12 hours; payments were "made" 2 days ago.
    await sql`UPDATE subscriptions SET expires_at = now() + interval '12 hours'`;
    await sql`UPDATE payments SET created_at = now() - interval '2 days'`;

    const first = await runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), ledger, cardKey, webAppUrl: "https://app" });
    expect(first).toMatchObject({ renewed: 1, renewFailed: 0, reminded: 1, expired: 0 });
    expect((await getWallet(sql, owner.id)).available).toBe(2_700_000); // 3 payments × 9 000 so'm

    await sql`UPDATE subscriptions SET expires_at = now() - interval '1 minute' WHERE subscriber_id = ${lapsing.id}`;
    const second = await runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), ledger, cardKey, webAppUrl: "https://app" });
    expect(second).toMatchObject({ renewed: 0, expired: 1 });
    expect(api.banChatMember).toHaveBeenCalledWith(-100, 20);
    expect(api.banChatMember).not.toHaveBeenCalledWith(-100, 10);
  });

  it("never auto-renews at a changed price", async () => {
    const owner = await upsertOwner(sql, { id: 2, first_name: "Owner2" });
    const ch = await registerChannel(sql, owner.id, { id: -200, title: "Kanal 2" });
    await acceptRules(sql, owner.id, ch.id);
    const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 1_000_000 });
    const s = await upsertSubscriber(sql, { id: 30, first_name: "Auto2" });
    const { payment } = await createPayment(sql, { subscriberId: s.id, planId: plan.id, provider: "mock", autoRenew: true });
    await confirmPayment(sql, payment.id, ledger, { cardToken: tok() });
    await sql`UPDATE subscriptions SET expires_at = now() + interval '12 hours' WHERE subscriber_id = ${s.id}`;
    await sql`UPDATE plans SET price = 2_000_000 WHERE id = ${plan.id}`;
    const before = (await getWallet(sql, owner.id)).available;
    const r = await runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), ledger, cardKey, webAppUrl: "https://app" });
    expect(r.renewed).toBe(0);
    expect((await getWallet(sql, owner.id)).available).toBe(before);
    const [sub] = await sql`SELECT auto_renew FROM subscriptions WHERE subscriber_id = ${s.id}`;
    expect(sub!.auto_renew).toBe(false);
    expect(api.sendMessage).toHaveBeenCalledWith(30, expect.stringContaining("narx"), expect.anything());
  });
  it("charges the decrypted token, and stops auto-renew when the token cannot be read", async () => {
    const owner = await upsertOwner(sql, { id: 3, first_name: "Owner3" });
    const ch = await registerChannel(sql, owner.id, { id: -300, title: "Kanal 3" });
    await acceptRules(sql, owner.id, ch.id);
    const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 1_000_000 });
    const good = await upsertSubscriber(sql, { id: 40, first_name: "Good" });
    const bad = await upsertSubscriber(sql, { id: 41, first_name: "Bad" });
    for (const [s, token] of [[good, tok()], [bad, encryptCard("tok", Buffer.alloc(32, 9))]] as const) {
      const { payment } = await createPayment(sql, { subscriberId: s.id, planId: plan.id, provider: "mock", autoRenew: true });
      await confirmPayment(sql, payment.id, ledger, { cardToken: token });
    }
    await sql`UPDATE subscriptions SET expires_at = now() + interval '12 hours' WHERE channel_id = ${ch.id}`;
    const provider = new MockProvider();
    const charge = vi.spyOn(provider, "chargeToken");
    const r = await runJobs({ sql, api: api as unknown as Api, provider, ledger, cardKey, webAppUrl: "https://app" });
    expect(r).toMatchObject({ renewed: 1, renewFailed: 1 });
    expect(charge).toHaveBeenCalledTimes(1);
    expect(charge.mock.calls[0]![0].cardToken).toBe("tok");
    const [s] = await sql`SELECT auto_renew FROM subscriptions WHERE subscriber_id = ${bad.id}`;
    expect(s!.auto_renew).toBe(false);
  });

  it("books charges whose booking failed and sends the subscriber the link", async () => {
    const owner = await upsertOwner(sql, { id: 4, first_name: "Owner4" });
    const ch = await registerChannel(sql, owner.id, { id: -400, title: "Kanal 4" });
    await acceptRules(sql, owner.id, ch.id);
    const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 1_000_000 });
    const s = await upsertSubscriber(sql, { id: 50, first_name: "Lost" });
    const { payment } = await createPayment(sql, { subscriberId: s.id, planId: plan.id, provider: "mock", autoRenew: false });
    await sql`UPDATE payments SET status = 'confirming' WHERE id = ${payment.id}`; // the request died after charging
    await recordCharge(sql, payment.id, "mock:lost-1");
    await sql`UPDATE payments SET charged_at = now() - interval '10 minutes' WHERE id = ${payment.id}`;
    const before = (await getWallet(sql, owner.id)).available;
    const r = await runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), ledger, cardKey, webAppUrl: "https://app" });
    expect(r.reconciled).toBe(1);
    expect((await getWallet(sql, owner.id)).available).toBe(before + 900_000);
    expect(api.createChatInviteLink).toHaveBeenCalledWith(-400, expect.anything());
    expect(api.sendMessage).toHaveBeenCalledWith(4, expect.stringContaining("Yangi to'lov"));
    const again = await runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), ledger, cardKey, webAppUrl: "https://app" });
    expect(again.reconciled).toBe(0);
  });

  describe("automatic payouts", () => {
    let n = 100;
    async function earner(card: string, auto = true) {
      const id = ++n;
      const owner = await upsertOwner(sql, { id, first_name: `Payee${id}` });
      const ch = await registerChannel(sql, owner.id, { id: -id * 10, title: `Kanal ${id}` });
      await acceptRules(sql, owner.id, ch.id);
      const plan = await createPlan(sql, owner.id, ch.id, { title: "1 oy", duration_days: 30, price: 5_000_000 });
      const s = await upsertSubscriber(sql, { id: id * 10, first_name: "Sub" });
      const { payment } = await createPayment(sql, { subscriberId: s.id, planId: plan.id, provider: "mock", autoRenew: false });
      await confirmPayment(sql, payment.id, ledger);
      await savePayoutCard(sql, owner.id, card, cardKey);
      if (auto) await setAutoPayout(sql, owner.id, true);
      return owner;
    }
    const jobs = (payouts: PayoutProvider | null) =>
      runJobs({ sql, api: api as unknown as Api, provider: new MockProvider(), payouts, ledger, cardKey, webAppUrl: "https://app" });
    const withdrawalsOf = (ownerId: number) =>
      sql<{ id: number; status: string; amount: number; is_auto: boolean; provider_tx_id: string | null }[]>`
        SELECT id, status, amount::int, is_auto, provider_tx_id FROM withdrawals WHERE owner_id = ${ownerId} ORDER BY id`;

    it("sends the whole balance to the saved card once a day and tells the owner", async () => {
      const owner = await earner("9860123456784417");
      const payouts = new MockPayoutProvider();
      const send = vi.spyOn(payouts, "payout");
      const r = await jobs(payouts);
      expect(r).toMatchObject({ payoutsCreated: expect.any(Number), paidOut: expect.any(Number) });
      const [w] = await withdrawalsOf(owner.id);
      expect(w).toMatchObject({ status: "paid", amount: 4_500_000, is_auto: true, provider_tx_id: `mockpay:${w!.id}` });
      expect(send).toHaveBeenCalledWith({ withdrawalId: w!.id, amount: 4_500_000, cardNumber: "9860123456784417" });
      expect((await getWallet(sql, owner.id)).available).toBe(0);
      expect(api.sendMessage).toHaveBeenCalledWith(owner.tg_id, expect.stringContaining("kartangizga o'tkazildi"));
      // New money the same day waits for tomorrow's payout.
      await sql`INSERT INTO ledger_entries (owner_id, amount, type) VALUES (${owner.id}, 2000000, 'withdrawal_reversal')`;
      await jobs(payouts);
      expect(await withdrawalsOf(owner.id)).toHaveLength(1);
    });

    it("returns refused payouts to the cashbox", async () => {
      const owner = await earner("9860123456780000");
      await jobs(new MockPayoutProvider());
      const [w] = await withdrawalsOf(owner.id);
      expect(w!.status).toBe("rejected");
      expect((await getWallet(sql, owner.id)).available).toBe(4_500_000);
      expect(api.sendMessage).toHaveBeenCalledWith(owner.tg_id, expect.stringContaining("kassangizga qaytarildi"));
    });

    it("never re-sends a payout whose outcome is unknown; asks the provider instead", async () => {
      const owner = await earner("9860123456784417");
      const payouts = new MockPayoutProvider();
      const flaky: PayoutProvider = {
        name: "mock",
        payout: vi.fn(async (a) => { await payouts.payout(a); throw new Error("timeout"); }),
        status: vi.fn((a) => payouts.status(a)),
      };
      await jobs(flaky);
      let [w] = await withdrawalsOf(owner.id);
      expect(w!.status).toBe("processing");
      await jobs(flaky); // too early for a status check, and never sent again
      expect(flaky.payout).toHaveBeenCalledTimes(1);
      expect(flaky.status).not.toHaveBeenCalled();
      await sql`UPDATE withdrawals SET attempted_at = now() - interval '11 minutes' WHERE id = ${w!.id}`;
      await jobs(flaky);
      [w] = await withdrawalsOf(owner.id);
      expect(w!.status).toBe("paid");
      expect(flaky.payout).toHaveBeenCalledTimes(1);
    });

    it("sends again only when the provider says it never got the payout", async () => {
      const owner = await earner("9860123456784417");
      const payouts = new MockPayoutProvider();
      const lost: PayoutProvider = {
        name: "mock",
        payout: vi.fn().mockRejectedValueOnce(new Error("connection reset")).mockImplementation((a) => payouts.payout(a)),
        status: (a) => payouts.status(a),
      };
      await jobs(lost);
      const [w] = await withdrawalsOf(owner.id);
      await sql`UPDATE withdrawals SET attempted_at = now() - interval '11 minutes' WHERE id = ${w!.id}`;
      await jobs(lost); // status: not_found → back to pending
      await jobs(lost); // sent for real
      expect(lost.payout).toHaveBeenCalledTimes(2);
      expect((await withdrawalsOf(owner.id))[0]!.status).toBe("paid");
    });

    it("leaves payouts pending for an operator when there is no payout provider", async () => {
      const owner = await earner("9860123456784417");
      const manualOwner = await earner("9860123456784417", false);
      await requestWithdrawal(sql, manualOwner.id, 1_000_000, null, cardKey);
      await jobs(null);
      expect((await withdrawalsOf(owner.id)).map((w) => w.status)).toEqual(["pending"]);
      expect((await withdrawalsOf(manualOwner.id)).map((w) => [w.status, w.is_auto])).toEqual([["pending", false]]);
    });
  });
});
