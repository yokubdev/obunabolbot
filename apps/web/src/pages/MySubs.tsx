import { useState } from "react";
import { Link } from "react-router-dom";
import { api, channelPhoto } from "../lib/api";
import { date, daysLeft, som } from "../lib/format";
import { haptic } from "../lib/telegram";
import type { MySub } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Avatar, Badge, Card, EmptyState, ErrorBox, Icon, Notice, Segmented, Spinner, Toggle } from "../components/ui";

export default function MySubs() {
  const { data, error, loading, reload } = useApi<MySub[]>("/api/me/subscriptions");
  const [tab, setTab] = useState<"active" | "expired">("active");
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (loading && !data) return <Spinner />;
  if (error && !data) return <div className="mx-auto max-w-md p-4"><ErrorBox error={error} onRetry={reload} /></div>;
  const list = (data ?? []).filter((s) => s.status === tab);
  const count = (s: MySub["status"]) => (data ?? []).filter((x) => x.status === s).length;

  const setAutoRenew = async (s: MySub, on: boolean) => {
    setBusy(s.id);
    setErr(null);
    try {
      await api(`/api/me/subscriptions/${s.id}/auto-renew`, { body: { on } });
      haptic("success");
      await reload();
    } catch (e) {
      haptic("error");
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4 pb-10">
      <div className="flex items-center justify-between gap-3 pt-2">
        <h1 className="text-2xl font-bold tracking-tight">Mening obunalarim</h1>
        <Link to="/owner" className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-raised px-3 text-sm font-medium text-accent">
          <Icon name="home" size={16} />Kanal egasi
        </Link>
      </div>
      <Segmented value={tab} onChange={setTab} options={[{ value: "active", label: `Faol · ${count("active")}` }, { value: "expired", label: `Tugagan · ${count("expired")}` }]} />
      {err && <Notice>{err}</Notice>}
      {list.length === 0 && (tab === "active" ? (
        <EmptyState icon="card" title="Faol obunangiz yo'q"
          text="Kanal egasi bergan havolani bosing, tarifni tanlang va to'lang. Obuna shu yerda paydo bo'ladi." />
      ) : (
        <EmptyState icon="inbox" title="Tugagan obuna yo'q" text="Muddati tugagan obunalar shu yerda turadi, qayta obuna bo'lish bir bosishda." />
      ))}
      {list.map((s) => {
        const left = daysLeft(s.expires_at);
        return (
          <Card key={s.id} className="flex flex-col gap-1 p-2">
            <div className="flex items-center gap-3 p-2">
              <Avatar name={s.channel_title} seed={s.channel_id} src={channelPhoto(s.channel_slug)} />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{s.channel_title}</span>
                <span className="text-xs text-muted">
                  {s.status === "active" ? `${s.plan_title} · ${date(s.expires_at)} gacha` : `Tugagan: ${date(s.expires_at)}`}
                </span>
              </div>
              {s.status === "expired" ? <Badge>Tugagan</Badge> : left <= 3 ? <Badge tone="warn">{left <= 0 ? "Bugun tugaydi" : `${left} kun qoldi`}</Badge> : <Badge tone="ok">Faol</Badge>}
            </div>
            {s.status === "active" ? (
              <>
                <Toggle on={s.auto_renew} label="Avto-uzaytirish"
                  hint={s.auto_renew ? `${date(s.expires_at)} da ${som(s.plan_price)} yechiladi` : "O'chiq: muddat tugaganda kanaldan chiqasiz"}
                  onChange={(on) => busy === null && void setAutoRenew(s, on)} />
                {!s.auto_renew && left <= 7 && (
                  <Link to={`/c/${s.channel_slug}`} className="mx-2 mb-2 flex h-11 items-center justify-center rounded-xl bg-accent text-sm font-semibold text-accent-ink">
                    Hozir uzaytirish
                  </Link>
                )}
              </>
            ) : (
              <Link to={`/c/${s.channel_slug}`} className="m-2 mt-1 flex h-11 items-center justify-center rounded-xl bg-raised text-sm font-semibold">
                Qayta obuna bo'lish
              </Link>
            )}
          </Card>
        );
      })}
    </main>
  );
}
