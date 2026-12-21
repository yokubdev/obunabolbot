import { InlineKeyboard, type Api } from "grammy";
import { formatSom } from "@obuna/core";

const fmtDate = (d: Date) =>
  `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;

export const webAppButton = (text: string, url: string) => new InlineKeyboard().webApp(text, url);

/**
 * Sends the subscriber a personal invite link that creates a join request (valid 24h).
 * The bot approves the request only for a user with an active subscription, so a forwarded
 * link is useless to anyone else. The user is unbanned first in case an earlier subscription ended with a ban.
 */
export async function grantAccess(
  api: Api,
  a: {
    tgChatId: number; tgUserId: number; channelTitle: string; expiresAt: Date;
    /** null for a free trial. */
    amount: number | null;
    /** The owner's own welcome note, sent as plain text. */
    welcomeText?: string;
  },
): Promise<void> {
  await api.unbanChatMember(a.tgChatId, a.tgUserId, { only_if_banned: true }).catch(() => {});
  const link = await api.createChatInviteLink(a.tgChatId, {
    creates_join_request: true,
    expire_date: Math.floor(Date.now() / 1000) + 24 * 3600,
    name: `obuna-${a.tgUserId}`.slice(0, 32),
  });
  await api.sendMessage(
    a.tgUserId,
    (a.amount === null
      ? `🎁 Bepul sinov boshlandi!\n\n📢 «${a.channelTitle}»\n📅 ${fmtDate(a.expiresAt)} gacha ochiq\n\n`
      : `✅ Obuna faollashdi!\n\n📢 «${a.channelTitle}»\n💳 To'landi: ${formatSom(a.amount)}\n📅 ${fmtDate(a.expiresAt)} gacha faol\n\n`) +
      `👇 Tugmani bosing va «Qo'shilish so'rovi»ni yuboring, bot uni darhol tasdiqlaydi. ` +
      `Havola faqat siz uchun va 24 soat amal qiladi.`,
    { reply_markup: new InlineKeyboard().url("🔓 Kirish", link.invite_link) },
  );
  if (a.welcomeText?.trim()) await api.sendMessage(a.tgUserId, a.welcomeText.trim()).catch(() => {});
}

export async function notifyRenewed(api: Api, a: { tgUserId: number; channelTitle: string; expiresAt: Date; amount: number }) {
  await api.sendMessage(
    a.tgUserId,
    `🔁 Obuna uzaytirildi\n\n📢 «${a.channelTitle}»\n💳 Yechildi: ${formatSom(a.amount)}\n📅 Yangi muddat: ${fmtDate(a.expiresAt)} gacha`,
  );
}

export async function notifyOwnerSale(
  api: Api,
  a: { ownerTgId: number; subscriberName: string; planTitle: string; amount: number; credited: number },
) {
  await api.sendMessage(
    a.ownerTgId,
    `💰 Yangi to'lov: ${formatSom(a.amount)}\n\n` +
      `👤 ${a.subscriberName}\n🏷 Tarif: ${a.planTitle}\n` +
      `💼 Kassangizga: +${formatSom(a.credited)} (komissiya ushlangan)`,
  );
}

export async function sendReminder(
  api: Api,
  a: { tgUserId: number; channelTitle: string; expiresAt: Date; autoRenew: boolean; price: number; renewUrl: string },
) {
  const text = a.autoRenew
    ? `🔔 «${a.channelTitle}» obunasi ${fmtDate(a.expiresAt)} da tugaydi.\n\n` +
      `Shu kuni kartangizdan ${formatSom(a.price)} avtomatik yechiladi, hech narsa qilish shart emas. ` +
      `To'xtatmoqchi bo'lsangiz: /obunam`
    : `🔔 «${a.channelTitle}» obunasi ${fmtDate(a.expiresAt)} da tugaydi.\n\n` +
      `Avto-uzaytirish o'chiq. Kanalda qolish uchun obunani oldindan uzaytiring.`;
  // With auto-renew on there is nothing to do, so no button; /obunam turns it off.
  await api.sendMessage(a.tgUserId, text, a.autoRenew ? {} : { reply_markup: webAppButton("🔁 Uzaytirish", a.renewUrl) });
}

/** Removes the member and immediately unbans, so they can rejoin after paying again. */
export async function revokeAccess(
  api: Api,
  a: { tgChatId: number; tgUserId: number; channelTitle: string; renewUrl: string },
) {
  await api.banChatMember(a.tgChatId, a.tgUserId).catch(() => {});
  await api.unbanChatMember(a.tgChatId, a.tgUserId, { only_if_banned: true }).catch(() => {});
  await api
    .sendMessage(
      a.tgUserId,
      `⌛️ «${a.channelTitle}» obunasi tugadi va kirish yopildi.\n\nQayta obuna bo'lsangiz, darhol yangi havola yuboramiz.`,
      { reply_markup: webAppButton("🔁 Qayta obuna bo'lish", a.renewUrl) },
    )
    .catch(() => {});
}
