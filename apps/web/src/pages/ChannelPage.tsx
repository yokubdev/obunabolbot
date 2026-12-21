import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, channelPhoto } from "../lib/api";
import { date, durationLabel, num, som } from "../lib/format";
import { canGoBack, closeApp, haptic, tapHaptic, useTelegramBack } from "../lib/telegram";
import type { PublicChannel, PublicPlan } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Avatar, Button, Card, ErrorBox, Field, Icon, Notice, SectionTitle, Sheet, Spinner, Toggle, cx } from "../components/ui";

const REASONS: [string, string][] = [
  ["adult", "18+ yoki fahsh kontent"],
  ["violence", "Zo'ravonlik, urush yoki terrorizm targ'iboti"],
  ["fraud", "Firibgarlik"],
  ["drugs", "Giyohvand moddalar yoki qimor"],
  ["copyright", "O'g'irlangan kontent"],
  ["other", "Boshqa"],
];

/** A subscriber reports the channel to the platform. */
function ReportSheet({ slug, open, onClose }: { slug: string; open: boolean; onClose: () => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    setState("busy");
    setErr(null);
    try {
      await api(`/api/channels/${slug}/report`, { body: { reason, note } });
      setState("sent");
    } catch (e) {
      setErr((e as Error).message);
      setState("idle");
    }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Shikoyat qilish">
      {state === "sent" ? (
        <>
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <span className="anim-pop flex size-14 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="check" size={28} /></span>
            <p className="max-w-xs text-sm leading-relaxed text-muted">Rahmat. Shikoyatingiz platforma moderatoriga yuborildi va ko'rib chiqiladi.</p>
          </div>
          <Button size="lg" onClick={onClose}>Yopish</Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">Bu kanalda nima noto'g'ri? Shikoyat anonim: kanal egasi kim yuborganini ko'rmaydi.</p>
          <div className="flex flex-col gap-2" role="radiogroup" aria-label="Sabab">
            {REASONS.map(([k, label]) => (
              <button key={k} role="radio" aria-checked={reason === k} onClick={() => setReason(k)}
                className={`rounded-xl border-2 bg-surface px-4 py-3 text-left text-sm ${reason === k ? "border-accent" : "border-transparent"}`}>
                {label}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3 text-xs text-muted focus-within:ring-2 focus-within:ring-accent">
            Izoh (ixtiyoriy)
            <textarea maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
              className="min-h-20 bg-transparent text-[15px] text-ink outline-none" placeholder="Nima ko'rdingiz?" />
          </label>
          {err && <Notice>{err}</Notice>}
          <Button size="lg" disabled={!reason || state === "busy"} onClick={send}>{state === "busy" ? "Yuborilmoqda…" : "Yuborish"}</Button>
        </>
      )}
    </Sheet>
  );
}

type PromoQuote = { code: string; planId: number; listPrice: number; discount: number; price: number };

type Step = { kind: "plans" } | { kind: "card" } | { kind: "otp"; paymentId: number; phone: string | null } | { kind: "done"; expiresAt: string; trial?: boolean };

const fmtCard = (v: string) => v.replace(/\D/g, "").slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 ");
/** Uzcard cards start with 8600 or 5614, Humo cards with 9860. */
const cardBrand = (v: string) => {
  const d = v.replace(/\D/g, "");
  return /^(8600|5614)/.test(d) ? "UZCARD" : d.startsWith("9860") ? "HUMO" : null;
};
const fmtExpiry = (v: string) => {
  const d = v.replace(/\D/g, "").slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
};

export default function ChannelPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<{ channel: PublicChannel; plans: PublicPlan[] }>(`/api/channels/${slug}`);
  const [picked, setPicked] = useState<number | null>(null);
  const [step, setStep] = useState<Step>({ kind: "plans" });
  const [card, setCard] = useState("");
  const [expiry, setExpiry] = useState("");
  const [otp, setOtp] = useState("");
  const [autoRenew, setAutoRenew] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [params] = useSearchParams();
  const linkPromo = params.get("promo")?.trim().toUpperCase() || null;
  const [promoText, setPromoText] = useState(linkPromo ?? "");
  const [promoOpen, setPromoOpen] = useState(!!linkPromo);
  const [appliedCode, setAppliedCode] = useState<string | null>(linkPromo);
  const [promo, setPromo] = useState<PromoQuote | null>(null);
  const [promoErr, setPromoErr] = useState<string | null>(null);
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoTry, setPromoTry] = useState(0);
  const [reporting, setReporting] = useState(false);
  const planId = data ? (picked ?? data.plans[1]?.id ?? data.plans[0]?.id ?? null) : null;

  // The discount depends on the plan (a code can be limited to one), so re-check it when the plan changes.
  useEffect(() => {
    if (!appliedCode || !planId) return;
    let stale = false;
    setPromoBusy(true);
    setPromoErr(null);
    api<Omit<PromoQuote, "planId">>("/api/checkout/promo", { body: { planId, code: appliedCode } })
      .then((q) => { if (!stale) setPromo({ ...q, planId }); })
      .catch((e) => { if (!stale) { setPromo(null); setPromoErr((e as Error).message); } })
      .finally(() => { if (!stale) setPromoBusy(false); });
    return () => { stale = true; };
  }, [appliedCode, planId, promoTry]);

  // Telegram's own back button walks the checkout steps backwards, then leaves the page.
  const back =
    step.kind === "card" ? () => { setErr(null); setStep({ kind: "plans" }); }
    : step.kind === "otp" ? () => { setErr(null); setOtp(""); setStep({ kind: "card" }); }
    : step.kind === "plans" && canGoBack() ? () => navigate(-1)
    : null;
  useTelegramBack(back);
  useEffect(() => { window.scrollTo(0, 0); }, [step.kind]);

  if (loading) return <Spinner />;
  if (error || !data)
    return (
      <div className="mx-auto flex max-w-md flex-col gap-3 p-4 pt-10">
        <ErrorBox error={error ?? new Error("Topilmadi")} onRetry={reload} />
        <Link to="/my" className="flex h-11 items-center justify-center rounded-xl bg-raised text-sm font-semibold">Mening obunalarim</Link>
      </div>
    );

  const { channel, plans } = data;
  const plan = plans.find((p) => p.id === (picked ?? plans[1]?.id ?? plans[0]?.id)) ?? null;
  const monthly = (p: PublicPlan) => Math.round((p.price / p.durationDays) * 30);
  const base = plans[0] ? monthly(plans[0]) : 0;
  const quote = promo && plan && promo.planId === plan.id ? promo : null;
  const price = quote ? quote.price : plan?.price ?? 0;
  const applyPromo = () => {
    const code = promoText.trim().toUpperCase();
    if (!code) return;
    setPromo(null);
    setAppliedCode(code);
    setPromoTry((n) => n + 1);
  };
  const clearPromo = () => { setAppliedCode(null); setPromo(null); setPromoErr(null); setPromoText(""); };

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      haptic("error");
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const startPayment = () =>
    run(async () => {
      const r = await api<{ paymentId: number; phoneMask: string | null }>("/api/checkout", {
        body: { planId: plan!.id, autoRenew, cardNumber: card, expiry, promoCode: quote?.code },
      });
      setOtp("");
      setStep({ kind: "otp", paymentId: r.paymentId, phone: r.phoneMask });
    });

  const startTrial = () =>
    run(async () => {
      const r = await api<{ expiresAt: string }>("/api/checkout/trial", { body: { channelId: channel.id } });
      haptic("success");
      setStep({ kind: "done", expiresAt: r.expiresAt, trial: true });
    });

  const confirm = (paymentId: number) =>
    run(async () => {
      const r = await api<{ expiresAt: string }>(`/api/checkout/${paymentId}/confirm`, { body: { otp } });
      haptic("success");
      setStep({ kind: "done", expiresAt: r.expiresAt });
    });

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col">
      <main className="flex flex-1 flex-col gap-5 px-4 pb-44">
        {step.kind === "plans" && (
          <>
            <div aria-hidden="true" className="relative -mx-4 h-28 overflow-hidden bg-gradient-to-br from-accent-soft via-surface to-bg">
              <div className="absolute -right-10 -top-16 size-48 rounded-full bg-accent/15 blur-2xl" />
              <div className="absolute -left-12 top-6 size-32 rounded-full bg-accent/10 blur-2xl" />
            </div>
            <header className="relative -mt-14 flex flex-col items-center gap-2 text-center">
              <div className="rounded-full border-4 border-bg shadow-lg"><Avatar name={channel.title} size={84} seed={channel.id} src={channelPhoto(channel.slug)} /></div>
              <h1 className="text-balance text-2xl font-bold tracking-tight">{channel.title}</h1>
              <p className="flex items-center gap-1.5 text-sm text-muted">
                <Icon name="lock" size={14} />
                {channel.chatType === "supergroup" ? "Yopiq guruh" : "Yopiq kanal"}
                {channel.subscribers > 0 && <> · {num(channel.subscribers)} obunachi</>}
              </p>
              {channel.description && <p className="max-w-xs text-sm leading-relaxed text-ink/85">{channel.description}</p>}
            </header>
            {channel.perks.length > 0 && (
              <>
                <SectionTitle>Obunada nimalar bor</SectionTitle>
                <Card className="flex flex-col gap-2.5 p-4">
                  {channel.perks.map((p) => (
                    <div key={p} className="flex items-start gap-3 text-sm leading-snug">
                      <Icon name="check" className="mt-0.5 shrink-0 text-accent" size={16} />{p}
                    </div>
                  ))}
                </Card>
              </>
            )}
            <SectionTitle>Obuna turlari</SectionTitle>
            <div className="flex flex-col gap-2.5" role="radiogroup" aria-label="Tarif">
              {plans.map((p) => {
                const on = p.id === plan?.id;
                const save = base && p.durationDays > 31 ? Math.round((1 - monthly(p) / base) * 100) : 0;
                return (
                  <button key={p.id} role="radio" aria-checked={on} onClick={() => { if (!on) tapHaptic(); setPicked(p.id); }}
                    className={cx("flex min-h-16 items-center gap-3 rounded-2xl border-2 px-4 py-3 text-left transition",
                      on ? "border-accent bg-accent-soft/40" : "border-transparent bg-surface")}>
                    <span aria-hidden="true" className={cx("flex size-5 shrink-0 items-center justify-center rounded-full border-2 transition", on ? "border-accent" : "border-line")}>
                      {on && <span className="size-2.5 rounded-full bg-accent" />}
                    </span>
                    <span className="flex flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-2 font-semibold">
                        {p.title}
                        {save > 0 && <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-bold text-accent">−{save}%</span>}
                      </span>
                      <span className="text-xs text-muted">
                        {p.durationDays > 31 ? `oyiga ${som(monthly(p))}` : `${durationLabel(p.durationDays)} muddatga`}
                      </span>
                    </span>
                    <span className="tabular font-bold">{som(p.price)}</span>
                  </button>
                );
              })}
            </div>
            {!promoOpen ? (
              <button className="flex items-center gap-2 self-start px-1 py-1 text-sm font-semibold text-accent" onClick={() => setPromoOpen(true)}>
                <Icon name="tag" size={16} />Promo-kodim bor
              </button>
            ) : (
              <div className="flex flex-col gap-1.5">
                <div className="flex gap-2">
                  <input aria-label="Promo-kod" placeholder="PROMO-KOD" maxLength={20} autoCapitalize="characters"
                    value={promoText} onChange={(e) => setPromoText(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
                    onKeyDown={(e) => e.key === "Enter" && applyPromo()}
                    className="h-11 min-w-0 flex-1 rounded-xl bg-surface px-4 font-semibold tracking-wider outline-none focus:ring-2 focus:ring-accent" />
                  {quote ? (
                    <Button variant="soft" onClick={clearPromo}>Olib tashlash</Button>
                  ) : (
                    <Button variant="soft" disabled={promoBusy || promoText.length < 3} onClick={applyPromo}>{promoBusy ? "…" : "Qo'llash"}</Button>
                  )}
                </div>
                {quote && <p role="status" className="px-1 text-xs font-medium text-accent">{quote.code}: −{som(quote.discount)} birinchi to'lovga. Keyingi to'lovlar to'liq narxda.</p>}
                {promoErr && !quote && <p role="alert" className="px-1 text-xs text-warn">{promoErr}</p>}
              </div>
            )}
            <Card className="divide-y divide-line">
              {[["lock", channel.chatType === "supergroup" ? "Yopiq guruhga shaxsiy havola" : "Yopiq kanalga shaxsiy havola"], ["refresh", "Istalgan payt bekor qilish mumkin"], ["shield", "To'lov ATMOS orqali himoyalangan"]].map(([i, t]) => (
                <div key={t} className="flex items-center gap-3 px-4 py-3 text-sm"><Icon name={i!} className="text-accent" size={18} />{t}</div>
              ))}
            </Card>
            {!channel.canSell && <Notice>Bu kanal hozircha obuna qabul qilmayapti. Keyinroq qayta kiring.</Notice>}
            <button className="self-center px-3 py-2 text-xs text-muted underline underline-offset-2" onClick={() => setReporting(true)}>Shikoyat qilish</button>
          </>
        )}

        {step.kind !== "plans" && !(step.kind === "done" && step.trial) && plan && (
          <Card className="mt-4 flex items-center gap-3 p-4">
            <Avatar name={channel.title} seed={channel.id} src={channelPhoto(channel.slug)} />
            <div className="flex min-w-0 flex-1 flex-col"><span className="truncate font-semibold">{channel.title}</span><span className="text-xs text-muted">{plan.title}{quote ? ` · ${quote.code}` : ""}</span></div>
            <span className="flex flex-col items-end">
              {quote && <span className="text-xs text-muted line-through">{som(quote.listPrice)}</span>}
              <span className="tabular text-lg font-bold">{som(price)}</span>
            </span>
          </Card>
        )}

        {step.kind === "card" && (
          <div className="flex flex-col gap-3">
            <SectionTitle>Karta ma'lumotlari</SectionTitle>
            <Field label="Karta raqami" inputMode="numeric" autoComplete="cc-number" placeholder="8600 0000 0000 0000" autoFocus
              value={card} onChange={(e) => setCard(fmtCard(e.target.value))} className="tabular" />
            <Field label="Amal qilish muddati" inputMode="numeric" autoComplete="cc-exp" placeholder="MM/YY"
              value={expiry} onChange={(e) => setExpiry(fmtExpiry(e.target.value))} className="tabular" />
            <div className="flex items-center gap-2 px-1">
              {["UZCARD", "HUMO"].map((b) => (
                <span key={b} className={cx("rounded-md px-2 py-1 text-[11px] font-bold transition",
                  cardBrand(card) === b ? "bg-accent-soft text-accent" : "bg-raised text-muted", cardBrand(card) && cardBrand(card) !== b && "opacity-40")}>{b}</span>
              ))}
              <span className="ml-auto flex items-center gap-1 text-[11px] text-muted"><Icon name="shield" size={13} />ATMOS orqali</span>
            </div>
            <Toggle on={autoRenew} onChange={setAutoRenew} label="Avto-uzaytirish"
              hint={autoRenew ? `Muddat tugaganda shu kartadan ${som(plan?.price ?? 0)} yechiladi. Istalgan payt o'chirasiz.` : "Muddat tugaganda o'zingiz uzaytirasiz"} />
          </div>
        )}

        {step.kind === "otp" && (
          <div className="flex flex-col items-center gap-3 pt-6 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent"><Icon name="send" size={22} /></span>
            <h2 className="text-lg font-semibold">SMS-kodni kiriting</h2>
            <p className="max-w-xs text-sm text-muted">{step.phone ? `${step.phone} raqamiga kod yuborildi` : "Kartaga ulangan telefon raqamiga kod yuborildi"}</p>
            <input aria-label="SMS-kod" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6}
              value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => e.key === "Enter" && otp.length >= 4 && !busy && confirm(step.paymentId)}
              className="tabular mt-2 h-14 w-56 rounded-xl border border-line bg-surface pl-[0.5em] text-center text-2xl font-semibold tracking-[0.5em] outline-none focus:ring-2 focus:ring-accent" />
            <button className="py-2 text-sm font-medium text-accent" onClick={() => { setErr(null); setOtp(""); setStep({ kind: "card" }); }}>
              Kod kelmadimi? Kartani tekshirish
            </button>
          </div>
        )}

        {step.kind === "done" && (
          <div className="flex flex-col items-center gap-3 pt-10 text-center">
            <div className="anim-pop flex size-18 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name={step.trial ? "gift" : "check"} size={36} /></div>
            <h2 className="text-xl font-bold">{step.trial ? "Bepul sinov boshlandi" : "Obuna faollashdi"}</h2>
            <p className="max-w-xs text-sm leading-relaxed text-muted">
              «{channel.title}» {date(step.expiresAt)} gacha ochiq. {channel.chatType === "supergroup" ? "Guruhga" : "Kanalga"} kirish havolasini bot chatiga yubordik:
              uni bosing va qo'shilish so'rovini yuboring.
            </p>
          </div>
        )}

        {err && <Notice>{err}</Notice>}
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/90 px-4 pt-3 backdrop-blur pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-md">
          {step.kind === "plans" && plan && channel.canSell && (
            <div className="flex flex-col gap-2">
              <Button size="lg" className="w-full" onClick={() => { setErr(null); setStep({ kind: "card" }); }}>Obuna bo'lish · {som(price)}</Button>
              {channel.trialDays > 0 && (
                <Button variant="ghost" className="w-full" disabled={busy} onClick={startTrial}>
                  {busy ? "Yuborilmoqda…" : <><Icon name="gift" size={16} />{channel.trialDays} kun bepul sinab ko'rish</>}
                </Button>
              )}
            </div>
          )}
          {step.kind === "card" && (
            <div className="flex gap-2">
              <Button variant="soft" size="lg" aria-label="Orqaga" onClick={() => { setErr(null); setStep({ kind: "plans" }); }}><Icon name="arrowLeft" /></Button>
              <Button size="lg" className="flex-1" disabled={busy || card.length < 19 || expiry.length < 5} onClick={startPayment}>
                {busy ? "Yuborilmoqda…" : <><Icon name="lock" size={18} />{som(price)} to'lash</>}
              </Button>
            </div>
          )}
          {step.kind === "otp" && (
            <Button size="lg" className="w-full" disabled={busy || otp.length < 4} onClick={() => confirm(step.paymentId)}>
              {busy ? "Tekshirilmoqda…" : "Tasdiqlash"}
            </Button>
          )}
          {step.kind === "done" && <Button size="lg" className="w-full" onClick={closeApp}>Botga qaytish</Button>}
        </div>
      </footer>
      <ReportSheet slug={channel.slug} open={reporting} onClose={() => setReporting(false)} />
    </div>
  );
}
