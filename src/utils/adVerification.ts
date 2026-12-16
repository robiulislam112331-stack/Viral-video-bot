import {
  DEFAULT_ADSTERRA_SMARTLINK,
  normalizeAdsterraSmartlink,
} from '../data/defaultEarnMoneyState';

export { DEFAULT_ADSTERRA_SMARTLINK, normalizeAdsterraSmartlink };

export const AD_WATCH_SECONDS = 15;
export const NO_AD_AVAILABLE_MESSAGE = 'No ad available';

const COOLDOWN_STORAGE_KEY = 'earnmoney_ad_cooldown_until';

interface AdsterraWindow extends Window {
  Telegram?: {
    WebApp?: {
      openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
    };
  };
}

export function clearAdCooldown(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(COOLDOWN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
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
