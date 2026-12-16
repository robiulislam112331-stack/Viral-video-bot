import {
  DEFAULT_ADSTERRA_SMARTLINK,
  normalizeAdsterraSmartlink,
} from '../data/defaultEarnMoneyState';

export { DEFAULT_ADSTERRA_SMARTLINK, normalizeAdsterraSmartlink };

export const MONETAG_ZONE_ID = '12394698';
export const MONETAG_SDK_NAME = 'show_12394698';
export const NO_AD_AVAILABLE_MESSAGE = 'No ad available, try again';

const COOLDOWN_STORAGE_KEY = 'earnmoney_ad_cooldown_until';

type MonetagShowFn = () => Promise<unknown>;

interface MonetagWindow extends Window {
  show_12394698?: MonetagShowFn;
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

function waitForMonetagSdk(timeoutMs = 6000): Promise<MonetagShowFn> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error(NO_AD_AVAILABLE_MESSAGE));
  }

  const win = window as unknown as MonetagWindow;
  if (typeof win.show_12394698 === 'function') {
    return Promise.resolve(win.show_12394698);
  }

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const intervalId = window.setInterval(() => {
      const fn = (window as unknown as MonetagWindow).show_12394698;
      if (typeof fn === 'function') {
        window.clearInterval(intervalId);
        resolve(fn);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        window.clearInterval(intervalId);
        reject(new Error(NO_AD_AVAILABLE_MESSAGE));
      }
    }, 150);
  });
}

/**
 * Calls Monetag SDK show_12394698() once and resolves ONLY when the user finishes/closes the ad.
 * Rejects with NO_AD_AVAILABLE_MESSAGE if Monetag has no ad to show or SDK fails to load.
 */
export async function showMonetagRewardedAd(): Promise<void> {
  const showFn = await waitForMonetagSdk();
  console.log('[Monetag] Calling show_12394698()');

  let adPromise: Promise<unknown>;
  try {
    const result = showFn();
    if (!result || typeof (result as Promise<unknown>).then !== 'function') {
      throw new Error(NO_AD_AVAILABLE_MESSAGE);
    }
    adPromise = result;
  } catch (err) {
    console.warn('[Monetag] show_12394698() threw synchronously:', err);
    throw new Error(NO_AD_AVAILABLE_MESSAGE);
  }

  await adPromise.catch((err) => {
    console.warn('[Monetag] show_12394698() rejected or no ad available:', err);
    throw new Error(NO_AD_AVAILABLE_MESSAGE);
  });
}
