import {
  DEFAULT_ADSTERRA_SMARTLINK,
  normalizeAdsterraSmartlink,
} from '../data/defaultEarnMoneyState';

export { DEFAULT_ADSTERRA_SMARTLINK, normalizeAdsterraSmartlink };

export const AD_WATCH_SECONDS = 15;
export const AD_COOLDOWN_SECONDS = 30;
export const NO_AD_AVAILABLE_MESSAGE = 'No ad, try again in 30 seconds';

const COOLDOWN_STORAGE_KEY = 'earnmoney_ad_cooldown_until';

interface AdsterraWindow extends Window {
  Telegram?: {
    WebApp?: {
      openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
    };
  };
}

let memoryCooldownUntilMs = 0;

function readStoredCooldownUntil(): number {
  if (typeof window === 'undefined') return memoryCooldownUntilMs;
  try {
    const raw = window.sessionStorage.getItem(COOLDOWN_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? Math.max(memoryCooldownUntilMs, parsed) : memoryCooldownUntilMs;
  } catch {
    return memoryCooldownUntilMs;
  }
}

function writeStoredCooldownUntil(untilMs: number): void {
  memoryCooldownUntilMs = untilMs;
  if (typeof window === 'undefined') return;
  try {
    if (untilMs > Date.now()) {
      window.sessionStorage.setItem(COOLDOWN_STORAGE_KEY, String(untilMs));
    } else {
      window.sessionStorage.removeItem(COOLDOWN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getAdCooldownUntilMs(): number {
  const now = Date.now();
  const maxAllowed = now + AD_COOLDOWN_SECONDS * 1000;
  const until = readStoredCooldownUntil();
  if (until <= now) {
    memoryCooldownUntilMs = 0;
    return 0;
  }
  if (until > maxAllowed) {
    writeStoredCooldownUntil(maxAllowed);
    return maxAllowed;
  }
  return until;
}

export function getAdCooldownRemainingSeconds(): number {
  const remainingMs = getAdCooldownUntilMs() - Date.now();
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 1000);
}

export function startAdCooldown(seconds: number = AD_COOLDOWN_SECONDS): number {
  const untilMs = Date.now() + Math.max(1, seconds) * 1000;
  writeStoredCooldownUntil(untilMs);
  return untilMs;
}

export function clearAdCooldown(): void {
  writeStoredCooldownUntil(0);
}

export function formatAdCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatRewardDisplay(amount: number): string {
  const fixed4 = Number(amount || 0).toFixed(4);
  return fixed4.replace(/(\.\d{2})0+$/, '$1').replace(/(\.\d{3})0$/, '$1');
}

/**
 * Opens the Adsterra Smartlink in an external tab using Telegram.WebApp.openLink(),
 * with a clean window.open fallback outside Telegram WebApp.
 */
export function openAdsterraSmartlink(rawUrl?: string): { opened: boolean; url: string } {
  const url = normalizeAdsterraSmartlink(rawUrl);
  if (typeof window === 'undefined') {
    return { opened: false, url };
  }

  const win = window as unknown as AdsterraWindow;
  const webApp = win.Telegram?.WebApp;

  if (webApp && typeof webApp.openLink === 'function') {
    try {
      webApp.openLink(url);
      console.log('[Adsterra] Opened Smartlink via Telegram.WebApp.openLink():', url);
      return { opened: true, url };
    } catch (err) {
      console.warn('[Adsterra] Telegram.WebApp.openLink failed, falling back to window.open:', err);
    }
  }

  try {
    const popup = window.open(url, '_blank', 'noopener,noreferrer');
    console.log('[Adsterra] Opened Smartlink via window.open:', url);
    return { opened: Boolean(popup), url };
  } catch (err) {
    console.warn('[Adsterra] Failed to open Smartlink:', err);
    return { opened: false, url };
  }
}
