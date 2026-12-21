import { NavLink, Outlet } from "react-router-dom";
import type { Me, Overview } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { ApiError } from "../../lib/api";
import { closeApp, openLink } from "../../lib/telegram";
import { Avatar, Button, ErrorBox, Icon, Spinner, cx } from "../../components/ui";

const NAV = [
  { to: "/owner", end: true, icon: "home", label: "Panel" },
  { to: "/owner/subscribers", icon: "users", label: "Obunachilar" },
  { to: "/owner/plans", icon: "tag", label: "Tariflar" },
  { to: "/owner/kassa", icon: "wallet", label: "Kassa" },
  // One Telegram account can be both an owner and a subscriber: switch roles without leaving the app.
  { to: "/my", icon: "card", label: "Obunalarim" },
];

/** Shown to someone who has no channel yet: how to connect one, with the bot's own add-to-channel links. */
function ConnectFirst() {
  const { data: me } = useApi<Me>("/api/me");
  const bot = me?.botUsername;
  const steps = [
    "«Kanalni ulash» tugmasini bosing va kanalingizni tanlang.",
    "Botga «Foydalanuvchilarni taklif qilish» huquqini qoldiring va saqlang.",
    "Bot sizga xabar yozadi: kassa ochiladi, tariflar qo'shiladi.",
  ];
  return (
    <main className="mx-auto flex max-w-md flex-col gap-5 p-6 pt-14">
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="flex size-16 items-center justify-center rounded-2xl bg-accent-soft text-accent"><Icon name="plus" size={30} /></div>
        <h1 className="text-xl font-bold">Kanalingizni ulang</h1>
        <p className="text-sm leading-relaxed text-muted">Yopiq kanal yoki guruhingizga pullik obuna soting. Ulash bir daqiqa oladi.</p>
      </div>
      <ol className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
        {steps.map((t, i) => (
          <li key={t} className="flex items-start gap-3 text-sm leading-snug">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent">{i + 1}</span>{t}
          </li>
        ))}
      </ol>
      <p className="px-1 text-xs leading-relaxed text-muted">Bot kanalda allaqachon admin bo'lsa, uni olib tashlab qayta qo'shing. Kanalni faqat uning egasi ulay oladi.</p>
      <div className="flex flex-col gap-2">
        {bot ? (
          <>
            <Button size="lg" onClick={() => openLink(`https://t.me/${bot}?startchannel&admin=invite_users`)}>Kanalni ulash</Button>
            <Button size="lg" variant="soft" onClick={() => openLink(`https://t.me/${bot}?startgroup&admin=invite_users+restrict_members`)}>Guruhni ulash</Button>
          </>
        ) : (
          <Button size="lg" onClick={closeApp}>Botga qaytish</Button>
        )}
        <Button variant="ghost" onClick={() => history.back()}>Orqaga</Button>
      </div>
    </main>
  );
}

export type OwnerCtx = { overview: Overview; reload: () => Promise<void> };

/** Sidebar on desktop, bottom tab bar on phones (inside Telegram). */
export default function OwnerLayout() {
  const { data, error, loading, reload } = useApi<Overview>("/api/owner/overview");

  if (loading && !data) return <Spinner />;
  if (error instanceof ApiError && error.status === 403)
    return <ConnectFirst />;
  if (error || !data) return <div className="mx-auto max-w-md p-4"><ErrorBox error={error ?? new Error("Xatolik")} onRetry={reload} /></div>;

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col gap-1 border-r border-line bg-surface p-4 md:flex">
        <div className="flex items-center gap-2.5 px-2 pb-6 pt-1">
          <div className="flex size-9 items-center justify-center rounded-xl bg-accent font-bold text-accent-ink">Ob</div>
          <span className="text-lg font-bold tracking-tight">Obuna</span>
        </div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end}
            className={({ isActive }) => cx("flex h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium",
              isActive ? "bg-accent-soft text-accent" : "text-muted hover:bg-raised hover:text-ink")}>
            <Icon name={n.icon} />{n.label}
          </NavLink>
        ))}
        <div className="mt-auto flex items-center gap-2.5 rounded-2xl bg-raised p-3">
          <Avatar name={data.owner.name} size={32} />
          <div className="flex min-w-0 flex-col"><span className="truncate text-sm font-medium">{data.owner.name}</span><span className="text-xs text-muted">Kanal egasi</span></div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-32 pt-5 md:px-8 md:pb-10 md:pt-8">
          <Outlet context={{ overview: data, reload } satisfies OwnerCtx} />
        </main>
        <nav aria-label="Bo'limlar" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-line bg-bg/95 px-1 pt-1.5 backdrop-blur pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}
              className={({ isActive }) => cx("flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition", isActive ? "text-accent" : "text-muted")}>
              {({ isActive }) => (
                <>
                  <span className={cx("flex h-7 w-12 items-center justify-center rounded-full transition", isActive && "bg-accent-soft")}><Icon name={n.icon} size={20} /></span>
                  {n.label}
                </>
              )}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
