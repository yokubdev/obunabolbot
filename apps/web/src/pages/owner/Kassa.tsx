import { useState } from "react";
import { useOutletContext } from "react-router-dom";
import { api } from "../../lib/api";
import { date, som } from "../../lib/format";
import { haptic } from "../../lib/telegram";
import type { WalletFull } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { Badge, Button, Card, ErrorBox, Field, Icon, SectionTitle, Sheet, Spinner, Stat, Toggle } from "../../components/ui";
import type { OwnerCtx } from "./OwnerLayout";

const fmtCard = (v: string) => v.replace(/\D/g, "").slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 ");

const LABEL: Record<string, string> = {
  payment: "To'lov", commission: "Komissiya", withdrawal: "Kartaga yechildi", withdrawal_reversal: "Qaytarildi",
};

export default function Kassa() {
  const { overview, reload: reloadOverview } = useOutletContext<OwnerCtx>();
  const { data, error, loading, reload } = useApi<WalletFull>("/api/owner/wallet");
  const [open, setOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [newCard, setNewCard] = useState("");
  const [amount, setAmount] = useState("");
  const [card, setCard] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <Spinner />;
  if (error || !data) return <ErrorBox error={error ?? new Error("Xatolik")} onRetry={reload} />;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      haptic("success");
      await Promise.all([reload(), reloadOverview()]);
    } catch (e) {
      haptic("error");
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const payout = data.payout;
  // With a saved card the field is optional: leave it empty to pay to the saved one.
  const withdraw = () =>
    run(async () => {
      await api("/api/owner/withdrawals", {
        body: { amount: Math.round(Number(amount.replace(/\s/g, "")) * 100), ...(card ? { cardNumber: card } : {}) },
      });
      setOpen(false);
      setAmount("");
      setCard("");
    });
  const saveCard = () =>
    run(async () => {
      await api("/api/owner/payout-card", { body: { cardNumber: newCard } });
      setCardOpen(false);
      setNewCard("");
    });
  const toggleAuto = (on: boolean) =>
    run(() => api("/api/owner/payout-settings", { method: "PATCH", body: { autoPayout: on } }));
  const eta = payout.instantPayouts ? "Pul bir necha daqiqada kartangizga tushadi." : "Pul 1 ish kuni ichida kartangizga tushadi.";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Mening kassam</h1>
        <p className="text-sm text-muted">Ro'yxatdan o'tganingizda avtomatik ochilgan. Komissiya ({overview.commissionBps / 100}%) har to'lovdan ushlanadi.</p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <Card className="flex flex-col gap-2 bg-accent-soft p-5 md:col-span-1">
          <span className="text-sm text-accent">Yechish mumkin</span>
          <span className="text-3xl font-bold tracking-tight">{som(data.available)}</span>
          <Button className="mt-2" disabled={data.available < 1_000_000} onClick={() => { setAmount(String(Math.floor(data.available / 100))); setOpen(true); }}>
            <Icon name="arrowUp" size={18} />Pulni yechish
          </Button>
        </Card>
        <Stat label="24 soatda ochiladi" value={som(data.pending)} note="Yangi to'lovlar ushlab turiladi" />
        <Stat label="Shu oy komissiya" value={som(data.commissionThisMonth)} />
      </div>

      <section className="flex flex-col gap-3">
        <SectionTitle>Pul tushadigan karta</SectionTitle>
        <Card className="flex flex-col gap-1 p-2">
          <div className="flex items-center gap-3 px-2 py-2">
            <span className="flex size-9 items-center justify-center rounded-full bg-accent-soft text-accent"><Icon name="card" size={16} /></span>
            <div className="flex flex-1 flex-col">
              <span className="text-sm font-medium">{payout.card ?? "Karta saqlanmagan"}</span>
              <span className="text-xs text-muted">Uzcard yoki Humo. Raqam shifrlangan holda saqlanadi.</span>
            </div>
            <Button variant="soft" onClick={() => { setErr(null); setCardOpen(true); }}>{payout.card ? "O'zgartirish" : "Qo'shish"}</Button>
          </div>
          <Toggle on={payout.autoPayout} onChange={(on) => !busy && toggleAuto(on)} label="Avtomatik o'tkazish"
            hint={payout.card ? "Har kuni yechish mumkin bo'lgan pul shu kartaga o'zi o'tadi (kamida 10 000 so'm)" : "Avval kartani qo'shing"} />
        </Card>
        {err && !open && !cardOpen && <p role="alert" className="text-sm text-warn">{err}</p>}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="flex flex-col gap-3">
          <SectionTitle>Kassa tarixi</SectionTitle>
          <Card className="divide-y divide-line">
            {data.ledger.length === 0 && <p className="p-6 text-center text-sm text-muted">Hali to'lovlar yo'q.</p>}
            {data.ledger.map((l) => (
              <div key={l.id} className="flex items-center gap-3 px-4 py-3">
                <span className={`flex size-9 items-center justify-center rounded-full ${l.amount > 0 ? "bg-accent-soft text-accent" : "bg-raised text-muted"}`}>
                  <Icon name={l.amount > 0 ? "arrowDown" : "arrowUp"} size={16} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    {LABEL[l.type]}{l.subscriber_name ? ` · ${l.subscriber_name}` : ""}{l.card_number ? ` · ${l.card_number}` : ""}
                  </span>
                  <span className="text-xs text-muted">{date(l.created_at)}{l.plan_title ? ` · ${l.plan_title}` : ""}</span>
                </div>
                <span className={`whitespace-nowrap text-sm font-semibold ${l.amount > 0 ? "text-accent" : ""}`}>
                  {l.amount > 0 ? "+" : "−"}{som(Math.abs(l.amount))}
                </span>
              </div>
            ))}
          </Card>
        </section>
        <section className="flex flex-col gap-3">
          <SectionTitle>Yechish so'rovlari</SectionTitle>
          <Card className="divide-y divide-line">
            {data.withdrawals.length === 0 && <p className="p-6 text-center text-sm text-muted">Hali so'rov yo'q.</p>}
            {data.withdrawals.map((w) => (
              <div key={w.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                <div className="flex flex-1 flex-col"><span className="font-medium">{som(w.amount)}</span><span className="text-xs text-muted">{date(w.created_at)} · {w.card_number}{w.is_auto ? " · avtomatik" : ""}</span>{w.status === "rejected" && w.note && <span className="text-xs text-warn">{w.note}</span>}</div>
                {w.status === "paid" ? <Badge tone="ok">O'tkazildi</Badge> : w.status === "rejected" ? <Badge>Qaytarildi</Badge> : <Badge tone="warn">Jarayonda</Badge>}
              </div>
            ))}
          </Card>
        </section>
      </div>

      <Sheet open={open} onClose={() => setOpen(false)} title="Pulni yechish">
        <Field label="Summa (so'm)" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} />
        <Field label={payout.card ? `Karta (bo'sh qoldirsangiz: ${payout.card})` : "Karta (Uzcard / Humo)"} inputMode="numeric"
          placeholder="9860 0000 0000 0000" value={card} onChange={(e) => setCard(fmtCard(e.target.value))} />
        <p className="px-1 text-xs text-muted">{eta} Eng kam summa 10 000 so'm.</p>
        {err && <p role="alert" className="text-sm text-warn">{err}</p>}
        <Button size="lg" disabled={busy || !amount || (card ? card.length < 19 : !payout.card)} onClick={withdraw}>{busy ? "Yuborilmoqda…" : "Tasdiqlash"}</Button>
      </Sheet>

      <Sheet open={cardOpen} onClose={() => setCardOpen(false)} title="Pul tushadigan karta">
        <Field label="Karta (Uzcard / Humo)" inputMode="numeric" autoComplete="cc-number" placeholder="9860 0000 0000 0000"
          value={newCard} onChange={(e) => setNewCard(fmtCard(e.target.value))} />
        <p className="px-1 text-xs text-muted">Daromadingiz shu kartaga o'tkaziladi. Karta o'z nomingizga bo'lishi kerak.</p>
        {err && <p role="alert" className="text-sm text-warn">{err}</p>}
        <Button size="lg" disabled={busy || newCard.length < 19} onClick={saveCard}>{busy ? "Saqlanmoqda…" : "Saqlash"}</Button>
      </Sheet>
    </div>
  );
}
