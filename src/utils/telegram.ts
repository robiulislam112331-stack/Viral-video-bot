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
      openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
      openTelegramLink?: (url: string) => void;
      showAlert?: (message: string) => void;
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

  return false;
}

export function showTelegramAlert(message: string): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as TelegramWebAppWindow;
  const tg = win.Telegram?.WebApp;

  if (
    tg &&
    typeof tg.showAlert === 'function' &&
    typeof tg.isVersionAtLeast === 'function' &&
    tg.isVersionAtLeast('6.2')
  ) {
    try {
      tg.showAlert(message);
      return true;
    } catch {
      // fall back to inline UI alert
    }
  }

  return false;
}
