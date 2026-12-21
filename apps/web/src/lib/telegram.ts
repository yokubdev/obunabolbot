import { useEffect, useRef } from "react";

interface TgBackButton {
  show(): void;
  hide(): void;
  onClick(cb: () => void): void;
  offClick(cb: () => void): void;
}

interface TgWebApp {
  initData: string;
  colorScheme: "light" | "dark";
  ready(): void;
  expand(): void;
  close?(): void;
  HapticFeedback?: { notificationOccurred(t: "success" | "error"): void; selectionChanged?(): void };
  BackButton?: TgBackButton;
  openTelegramLink?(url: string): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  onEvent?(event: "themeChanged", cb: () => void): void;
}

export const tg: TgWebApp | undefined = (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp;
export const insideTelegram = !!tg?.initData;

/** Follows Telegram's light/dark mode and paints Telegram's own header and background in the app's colours. */
function applyTheme() {
  const root = document.documentElement;
  if (tg?.colorScheme === "light") root.dataset.theme = "light";
  else delete root.dataset.theme;
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  if (!bg) return;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
  // Older Telegram clients throw on colours they do not support; the app still works without it.
  for (const set of [tg?.setHeaderColor, tg?.setBackgroundColor, tg?.setBottomBarColor]) {
    try { set?.call(tg, bg); } catch { /* unsupported */ }
  }
}

export function bootTelegram() {
  tg?.ready();
  tg?.expand();
  // Without this, scrolling up inside a long form drags the whole Mini App down to close it.
  tg?.disableVerticalSwipes?.();
  applyTheme();
  tg?.onEvent?.("themeChanged", applyTheme);
}

export const haptic = (t: "success" | "error") => tg?.HapticFeedback?.notificationOccurred(t);
export const tapHaptic = () => tg?.HapticFeedback?.selectionChanged?.();

export function openLink(url: string) {
  if (tg?.openTelegramLink && url.startsWith("https://t.me/")) tg.openTelegramLink(url);
  else window.open(url, "_blank");
}

/** Closes the Mini App inside Telegram; in a browser it goes to the subscriber's home screen instead. */
export function closeApp() {
  if (tg?.close && insideTelegram) tg.close();
  else location.assign("/my");
}

/**
 * Shows Telegram's native back button (top-left) while `onBack` is set, and runs it on tap.
 * Pass null to hide it. The latest handler is always used, so an inline arrow is fine.
 */
export function useTelegramBack(onBack: (() => void) | null) {
  const ref = useRef(onBack);
  ref.current = onBack;
  const visible = !!onBack;
  useEffect(() => {
    const btn = tg?.BackButton;
    if (!btn || !visible) return;
    const cb = () => ref.current?.();
    btn.onClick(cb);
    btn.show();
    return () => { btn.offClick(cb); btn.hide(); };
  }, [visible]);
}

/** True when the app has its own history to go back to (react-router keeps the index in history.state). */
export const canGoBack = () => ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
