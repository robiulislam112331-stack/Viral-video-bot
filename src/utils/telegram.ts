import { normalizeMonetagLink } from '../data/defaultEarnMoneyState';

export interface TelegramUserInfo {
  id: string;
  name: string;
  firstName?: string;
  lastName?: string;
  username?: string;
  avatarUrl: string;
  isTelegramUser: boolean;
  referrerId?: string;
}

interface TelegramWebAppWindow extends Window {
  Telegram?: {
    WebApp?: {
      initData?: string;
      platform?: string;
      ready?: () => void;
      expand?: () => void;
      isVersionAtLeast?: (ver: string) => boolean;
      setHeaderColor?: (color: string) => void;
      setBackgroundColor?: (color: string) => void;
      openTelegramLink?: (url: string) => void;
      openLink?: (
        url: string,
        options?: { try_instant_view?: boolean; try_browser?: string }
      ) => void;
      initDataUnsafe?: {
        start_param?: string;
        user?: {
          id?: number | string;
          first_name?: string;
          last_name?: string;
          username?: string;
          photo_url?: string;
        };
      };
    };
  };
  [key: string]: unknown;
}

export function getMonetagDirectUrl(monetagLink?: string): string | null {
  const clean = normalizeMonetagLink(monetagLink);
  return clean || null;
}

export interface DirectLinkOpenResult {
  opened: boolean;
  method: 'Telegram.WebApp.openLink' | 'window.open' | 'none';
  reason: string;
}

export interface AdLaunchAttempt {
  nonce: number;
  slotId: number;
  openedAt: number;
  directLink: string;
  openResult: DirectLinkOpenResult;
}

export function openDirectLinkUrlDetailed(url: string): DirectLinkOpenResult {
  const clean = (url || '').trim();
  if (!clean) {
    return { opened: false, method: 'none', reason: 'no direct link URL configured' };
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        opened: false,
        method: 'none',
        reason: `invalid URL protocol (${parsed.protocol})`,
      };
    }
  } catch (err) {
    console.warn('[Monetag] Invalid direct link URL:', err);
    return { opened: false, method: 'none', reason: 'invalid URL format' };
  }

  const win = window as unknown as TelegramWebAppWindow;
  const tg = win.Telegram?.WebApp;
  const inTelegram = Boolean(
    tg &&
      typeof tg.openLink === 'function' &&
      (Boolean(tg.initData) ||
        Boolean(tg.initDataUnsafe?.user?.id) ||
        Boolean(tg.platform && tg.platform !== 'unknown'))
  );
  let tgOpenErr: string | null = null;

  if (inTelegram && tg && typeof tg.openLink === 'function') {
    try {
      tg.openLink(clean, { try_instant_view: false });
      return { opened: true, method: 'Telegram.WebApp.openLink', reason: 'ok' };
    } catch (err) {
      console.warn('[Monetag] Telegram WebApp openLink failed:', err);
      tgOpenErr = err instanceof Error ? err.message : String(err || 'openLink threw');
    }
  }

  try {
    const popup = window.open(clean, '_blank');
    if (popup) {
      try {
        popup.opener = null;
      } catch {
        // ignore cross-origin opener restriction
      }
      return { opened: true, method: 'window.open', reason: 'ok' };
    }
  } catch (err) {
    console.warn('[Monetag] Failed to open direct link via window.open:', err);
    const winErr = err instanceof Error ? err.message : String(err || 'window.open threw');
    if (tg && typeof tg.openLink === 'function' && !inTelegram) {
      try {
        tg.openLink(clean, { try_instant_view: false });
        return { opened: true, method: 'Telegram.WebApp.openLink', reason: 'ok' };
      } catch (tgFallbackErr) {
        console.warn('[Monetag] Telegram fallback openLink threw:', tgFallbackErr);
      }
    }
    return {
      opened: false,
      method: 'window.open',
      reason: tgOpenErr
        ? `Telegram.WebApp.openLink failed (${tgOpenErr}); window.open error: ${winErr}`
        : `window.open error: ${winErr}`,
    };
  }

  if (tg && typeof tg.openLink === 'function' && !inTelegram) {
    try {
      tg.openLink(clean, { try_instant_view: false });
      return { opened: true, method: 'Telegram.WebApp.openLink', reason: 'ok' };
    } catch (err) {
      tgOpenErr = err instanceof Error ? err.message : String(err || 'openLink threw');
    }
  }

  return {
    opened: false,
    method: 'window.open',
    reason: tgOpenErr
      ? `Telegram.WebApp.openLink failed (${tgOpenErr}); window.open blocked (returned null)`
      : 'window.open blocked (returned null)',
  };
}

export function openDirectLinkUrl(url: string): boolean {
  return openDirectLinkUrlDetailed(url).opened;
}

export const DEFAULT_AVATAR = '/src/assets/images/earnmoney_avatar_1795708537961.jpg';
const GUEST_UID_STORAGE_KEY = 'earnmoney_guest_uid';
let inMemoryGuestUid: string | null = null;

function getOrCreateGuestUid(): string {
  if (typeof window !== 'undefined') {
    const queryUid =
      new URLSearchParams(window.location.search).get('uid') ||
      new URLSearchParams(window.location.search).get('tgid');
    if (queryUid && /^[a-zA-Z0-9_-]{4,64}$/.test(queryUid.trim())) {
      return queryUid.trim();
    }
    try {
      const saved = window.localStorage.getItem(GUEST_UID_STORAGE_KEY);
      if (saved && /^[a-zA-Z0-9_-]{4,64}$/.test(saved.trim())) {
        return saved.trim();
      }
    } catch {
      // ignore storage restrictions
    }
  }
  if (!inMemoryGuestUid) {
    inMemoryGuestUid = String(Math.floor(10000000 + Math.random() * 89999999));
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(GUEST_UID_STORAGE_KEY, inMemoryGuestUid);
      } catch {
        // ignore storage restrictions
      }
    }
  }
  return inMemoryGuestUid;
}

function extractReferrerId(startParam?: string): string | undefined {
  const queryRef =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('ref') ||
        new URLSearchParams(window.location.search).get('startapp')
      : null;
  const raw = startParam || queryRef || '';
  const match = raw.match(/^ref_([a-zA-Z0-9_-]{4,64})$/);
  return match ? match[1] : undefined;
}

export function initTelegramWebApp(): TelegramUserInfo {
  const win = window as unknown as TelegramWebAppWindow;
  const tg = win.Telegram?.WebApp;

  if (tg) {
    try {
      tg.ready?.();
      tg.expand?.();
      if (typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast('6.1')) {
        tg.setHeaderColor?.('#FFFFFF');
        tg.setBackgroundColor?.('#F2F4F7');
      }
    } catch {
      // ignore outside Telegram client
    }
  }

  const user = tg?.initDataUnsafe?.user;
  const firstName = user?.first_name?.trim() || undefined;
  const lastName = user?.last_name?.trim() || undefined;
  const username = user?.username?.trim().replace(/^@+/, '') || undefined;
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const hasTelegramId = Boolean(user?.id);
  const resolvedId = hasTelegramId ? String(user!.id) : getOrCreateGuestUid();

  return {
    id: resolvedId,
    name:
      fullName ||
      (username ? `@${username}` : '') ||
      (hasTelegramId ? `User ${resolvedId}` : 'Preview Guest'),
    firstName,
    lastName,
    username,
    avatarUrl:
      user?.photo_url ||
      (hasTelegramId ? `/api/telegram/avatar/${resolvedId}` : DEFAULT_AVATAR),
    isTelegramUser: hasTelegramId,
    referrerId: extractReferrerId(tg?.initDataUnsafe?.start_param),
  };
}

export function openExternalTelegramLink(url: string): boolean {
  const win = window as unknown as TelegramWebAppWindow;
  const tg = win.Telegram?.WebApp;

  if (tg && typeof tg.openTelegramLink === 'function' && url.startsWith('https://t.me/')) {
    try {
      tg.openTelegramLink(url);
      return true;
    } catch {
      // fall through to anchor navigation
    }
  }

  if (tg && typeof tg.openLink === 'function') {
    try {
      tg.openLink(url);
      return true;
    } catch {
      // fall through
    }
  }

  return false;
}
