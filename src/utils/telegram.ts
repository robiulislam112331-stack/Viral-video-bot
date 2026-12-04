import { MONETAG_ZONE_ID, normalizeMonetagLink } from '../data/defaultEarnMoneyState';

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
      ready?: () => void;
      expand?: () => void;
      isVersionAtLeast?: (ver: string) => boolean;
      setHeaderColor?: (color: string) => void;
      setBackgroundColor?: (color: string) => void;
      openTelegramLink?: (url: string) => void;
      openLink?: (url: string) => void;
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

export interface ParsedMonetagConfig {
  mode: 'sdk' | 'url';
  srcUrl?: string;
  zoneId?: string;
  sdkFunc?: string;
  directUrl?: string;
}

export function parseMonetagConfig(rawInput?: string): ParsedMonetagConfig {
  const raw = normalizeMonetagLink(rawInput);
  const defaultSdk = `show_${MONETAG_ZONE_ID}`;

  if (/^\d{4,16}$/.test(raw)) {
    return {
      mode: 'sdk',
      srcUrl: 'https://libtl.com/sdk.js',
      zoneId: raw,
      sdkFunc: `show_${raw}`,
    };
  }

  const sdkOnlyMatch = raw.match(/^(show_(\d{4,16}))$/i);
  if (sdkOnlyMatch) {
    return {
      mode: 'sdk',
      srcUrl: 'https://libtl.com/sdk.js',
      zoneId: sdkOnlyMatch[2],
      sdkFunc: sdkOnlyMatch[1],
    };
  }

  if (/^https?:\/\//i.test(raw) && !raw.includes('<')) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return { mode: 'url', directUrl: parsed.toString() };
      }
    } catch {
      // fall through
    }
  }

  const zoneMatch = raw.match(/data-zone\s*=\s*['"]?(\d{4,16})['"]?/i);
  const sdkMatch = raw.match(/data-sdk\s*=\s*['"]?([a-zA-Z0-9_]{3,64})['"]?/i);
  const srcMatch = raw.match(/src\s*=\s*['"]?([^'"\s>]+)['"]?/i);

  if (zoneMatch || sdkMatch || srcMatch) {
    const sdkZoneDigits = sdkMatch?.[1]?.match(/(\d{4,16})/)?.[1];
    const zoneId = zoneMatch?.[1] || sdkZoneDigits || MONETAG_ZONE_ID;
    const sdkFunc = sdkMatch?.[1] || `show_${zoneId}`;
    let srcUrl = srcMatch?.[1] || 'https://libtl.com/sdk.js';
    if (srcUrl.startsWith('//')) {
      srcUrl = `https:${srcUrl}`;
    }
    try {
      const parsedSrc = new URL(srcUrl);
      if (parsedSrc.protocol === 'https:' || parsedSrc.protocol === 'http:') {
        return {
          mode: 'sdk',
          srcUrl: parsedSrc.toString(),
          zoneId,
          sdkFunc,
        };
      }
    } catch {
      // fallback below
    }
  }

  return {
    mode: 'sdk',
    srcUrl: 'https://libtl.com/sdk.js',
    zoneId: MONETAG_ZONE_ID,
    sdkFunc: defaultSdk,
  };
}

export function getMonetagDirectUrl(monetagLink?: string): string | null {
  const parsed = parseMonetagConfig(monetagLink);
  return parsed.mode === 'url' && parsed.directUrl ? parsed.directUrl : null;
}

export interface DirectLinkOpenResult {
  opened: boolean;
  method: 'Telegram.WebApp.openLink' | 'window.open' | 'none';
  reason: string;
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
    console.error('[Monetag] Invalid direct link URL:', err);
    return { opened: false, method: 'none', reason: 'invalid URL format' };
  }

  const win = window as unknown as TelegramWebAppWindow;
  const tg = win.Telegram?.WebApp;
  let tgOpenErr: string | null = null;

  if (tg && typeof tg.openLink === 'function') {
    try {
      tg.openLink(clean);
      return { opened: true, method: 'Telegram.WebApp.openLink', reason: 'ok' };
    } catch (err) {
      console.error('[Monetag] Telegram WebApp openLink failed:', err);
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
    return {
      opened: false,
      method: 'window.open',
      reason: tgOpenErr
        ? `Telegram.WebApp.openLink failed (${tgOpenErr}); window.open blocked (returned null)`
        : 'window.open blocked (returned null)',
    };
  } catch (err) {
    console.error('[Monetag] Failed to open direct link via window.open:', err);
    const winErr = err instanceof Error ? err.message : String(err || 'window.open threw');
    return {
      opened: false,
      method: 'window.open',
      reason: tgOpenErr
        ? `Telegram.WebApp.openLink failed (${tgOpenErr}); window.open error: ${winErr}`
        : `window.open error: ${winErr}`,
    };
  }
}

export function openDirectLinkUrl(url: string): boolean {
  return openDirectLinkUrlDetailed(url).opened;
}

function ensureMonetagSdkLoaded(parsed: ParsedMonetagConfig): Promise<void> {
  if (parsed.mode !== 'sdk' || !parsed.srcUrl || !parsed.sdkFunc || typeof document === 'undefined') {
    return Promise.resolve();
  }
  const win = window as unknown as Record<string, unknown>;
  if (typeof win[parsed.sdkFunc] === 'function') {
    return Promise.resolve();
  }

  const staleScripts = document.querySelectorAll<HTMLScriptElement>('script[data-sdk]');
  staleScripts.forEach((node) => {
    if (node.getAttribute('data-sdk') !== parsed.sdkFunc || node.dataset.loadFailed === '1') {
      node.remove();
    }
  });

  const existing = document.querySelector<HTMLScriptElement>(
    parsed.zoneId
      ? `script[data-zone="${parsed.zoneId}"][data-sdk="${parsed.sdkFunc}"]`
      : `script[data-sdk="${parsed.sdkFunc}"]`
  );
  if (existing) {
    return new Promise((resolve) => {
      window.setTimeout(resolve, 450);
    });
  }

  return new Promise((resolve) => {
    try {
      const script = document.createElement('script');
      script.src = parsed.srcUrl!;
      script.async = true;
      if (parsed.zoneId) script.setAttribute('data-zone', parsed.zoneId);
      if (parsed.sdkFunc) script.setAttribute('data-sdk', parsed.sdkFunc);
      script.onload = () => window.setTimeout(resolve, 150);
      script.onerror = (err) => {
        console.error('[Monetag] SDK script load error:', err);
        script.dataset.loadFailed = '1';
        script.remove();
        resolve();
      };
      document.head.appendChild(script);
      window.setTimeout(resolve, 1200);
    } catch (err) {
      console.error('[Monetag] Failed to append SDK script:', err);
      resolve();
    }
  });
}

export async function preloadMonetagSdk(monetagLink?: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const parsed = parseMonetagConfig(monetagLink);
    if (parsed.mode !== 'sdk' || !parsed.sdkFunc) return false;
    await ensureMonetagSdkLoaded(parsed);
    const win = window as unknown as Record<string, unknown>;
    return typeof win[parsed.sdkFunc] === 'function';
  } catch (err) {
    console.error('[Monetag] preloadMonetagSdk failed:', err);
    return false;
  }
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

export async function triggerMonetagAd(monetagLink?: string): Promise<void> {
  const parsed = parseMonetagConfig(monetagLink);
  if (parsed.mode === 'url' && parsed.directUrl) {
    openDirectLinkUrl(parsed.directUrl);
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    return;
  }

  try {
    await ensureMonetagSdkLoaded(parsed);
    const win = window as unknown as Record<string, unknown>;
    const fn = parsed.sdkFunc ? win[parsed.sdkFunc] : undefined;
    if (typeof fn === 'function') {
      await Promise.resolve((fn as () => Promise<unknown>)());
      return;
    }
  } catch (err) {
    console.error('[Monetag] triggerMonetagAd failed:', err);
  }
  await new Promise((resolve) => window.setTimeout(resolve, 600));
}
