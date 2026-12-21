import { api } from "../lib/api";
import { date, som } from "../lib/format";
import { useState } from "react";
import type { ModerationRow, Withdrawal } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Badge, Button, Card, EmptyState, ErrorBox, Icon, Notice, Spinner } from "../components/ui";

const REASON: Record<string, string> = {
  adult: "18+", violence: "Zo'ravonlik/urush", fraud: "Firibgarlik", drugs: "Giyohvand/qimor", copyright: "O'g'irlangan", other: "Boshqa",
};

/** Channels in review, blocked or reported: the operator approves or blocks with a reason. */
function Moderation() {
  const { data, error, loading, reload } = useApi<ModerationRow[]>("/api/platform/moderation");
  const [reason, setReason] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const decide = async (id: number, status: "active" | "blocked") => {
    setBusy(id);
    setErr(null);
    try {
      await api(`/api/platform/channels/${id}/moderation`, { body: status === "blocked" ? { status, reason: reason[id] } : { status } });
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight">
        Moderatsiya{data!.length > 0 && <Badge tone="warn">{data!.length}</Badge>}
      </h2>
      {err && <Notice>{err}</Notice>}
      {data!.length === 0 && <EmptyState icon="shield" title="Hammasi toza" text="Tekshiruvda kanal yoki ochiq shikoyat yo'q." />}
      {data!.map((c) => (
        <Card key={c.id} className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <a href={`/c/${c.slug}`} className="font-semibold underline underline-offset-2">{c.title}</a>
            <Badge tone={c.moderation === "active" ? "neutral" : "warn"}>{c.moderation === "pending" ? "Tekshiruvda" : c.moderation === "blocked" ? "Bloklangan" : "Faol"}</Badge>
            <span className="text-xs text-muted">{c.owner_name} · tg {c.owner_tg_id} · {date(c.created_at)}</span>
          </div>
          {c.moderation_reason && <span className="text-sm text-muted">Sabab: {c.moderation_reason}</span>}
          {c.reports.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm">
              {c.reports.map((r, i) => (
                <li key={i} className="flex items-start gap-2 rounded-lg bg-raised px-3 py-2">
                  <span aria-hidden="true">🚩</span>
                  <span><span className="font-medium">{REASON[r.reason] ?? r.reason}</span>{r.note ? `: ${r.note}` : ""}
                    <span className="ml-1.5 text-xs text-muted">{date(r.created_at)}</span></span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <input placeholder="Bloklash sababi" value={reason[c.id] ?? ""} onChange={(e) => setReason({ ...reason, [c.id]: e.target.value })}
              className="h-11 min-w-48 flex-1 rounded-xl bg-raised px-3 text-sm outline-none placeholder:text-muted focus:ring-2 focus:ring-accent" />
            <div className="flex flex-1 gap-2 sm:flex-none">
              <Button variant="outline" className="flex-1" disabled={busy === c.id || (reason[c.id] ?? "").trim().length < 3} onClick={() => decide(c.id, "blocked")}>Bloklash</Button>
              <Button className="flex-1" disabled={busy === c.id} onClick={() => decide(c.id, "active")}>
                <Icon name="check" size={16} />{c.moderation === "blocked" ? "Blokdan chiqarish" : c.moderation === "active" ? "Shikoyatlarni yopish" : "Tasdiqlash"}
              </Button>
            </div>
          </div>
        </Card>
      ))}
    </section>
  );
}

type Row = Withdrawal & { owner_name: string; card_number: string };

/** Platform operator: manual payouts while PAYOUT_PROVIDER=manual, and payouts stuck at the provider. */
export default function Platform() {
  const { data, error, loading, reload } = useApi<Row[]>("/api/platform/withdrawals");
  if (loading && !data) return <Spinner />;
  if (error) return <div className="p-4"><ErrorBox error={error} onRetry={reload} /></div>;
  const act = async (id: number, kind: "paid" | "reject") => {
    const note = kind === "reject" ? prompt("Sabab") : null;
    if (kind === "reject" && !note) return;
    await api(`/api/platform/withdrawals/${id}/${kind}`, { body: kind === "reject" ? { note } : {} });
    void reload();
  };
  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4 md:p-8">
      <Moderation />
      <h1 className="text-2xl font-bold tracking-tight">Yechish so'rovlari</h1>
      {data!.length === 0 && <Card className="p-8 text-center text-sm text-muted">Kutilayotgan so'rov yo'q.</Card>}
      {data!.map((w) => (
        <Card key={w.id} className="flex flex-wrap items-center gap-3 p-4">
          <div className="flex flex-1 flex-col">
            <span className="font-semibold">{som(w.amount)} · {w.owner_name}</span>
            <span className="font-mono text-sm">{w.card_number.replace(/(\d{4})(?=\d)/g, "$1 ")}</span>
            <span className="text-xs text-muted">{date(w.created_at)}{w.is_auto ? " · avtomatik" : ""}</span>
            {w.status === "processing" && (
              <span className="text-xs text-warn">Provayderga yuborilgan, javob kelmagan. Provayder kabinetida tekshirib, keyin belgilang.</span>
            )}
          </div>
          <Button variant="outline" onClick={() => act(w.id, "reject")}>Rad etish</Button>
          <Button onClick={() => act(w.id, "paid")}>O'tkazildi</Button>
        </Card>
      ))}
    </main>
  );
}
