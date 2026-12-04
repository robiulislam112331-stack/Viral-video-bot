export const MONETAG_ZONE_ID = '12421207';
export const MONETAG_SDK_FN = 'show_12421207';
export const NO_AD_AVAILABLE_MESSAGE = 'No ad available right now, try again shortly';

interface MonetagWindow extends Window {
  show_12421207?: () => Promise<unknown> | unknown;
}

export interface MonetagAdAttempt {
  nonce: number;
  slotId: number;
  promise: Promise<void>;
}

function getShowSdkFn(): (() => Promise<unknown> | unknown) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as MonetagWindow;
  return typeof win.show_12421207 === 'function' ? win.show_12421207 : null;
}

function waitForMonetagSdk(timeoutMs = 4500): Promise<() => Promise<unknown> | unknown> {
  const existing = getShowSdkFn();
  if (existing) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const intervalId = window.setInterval(() => {
      const fn = getShowSdkFn();
      if (fn) {
        window.clearInterval(intervalId);
        resolve(fn);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        window.clearInterval(intervalId);
        reject(new Error('Monetag SDK (show_12421207) failed to load.'));
      }
    }, 150);
  });
}

/**
 * Calls Monetag Rewarded Interstitial `show_12421207()` immediately when loaded in window,
 * or waits briefly for the <head> script to finish loading, and resolves ONLY in `.then()`
 * after the user watches the full ad.
 */
export function invokeMonetagRewardedAd(): Promise<void> {
  const readyFn = getShowSdkFn();
  if (readyFn) {
    try {
      return Promise.resolve(readyFn()).then(() => undefined);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  return waitForMonetagSdk().then((loadedFn) =>
    Promise.resolve(loadedFn()).then(() => undefined)
  );
}

export function launchMonetagAdAttempt(slotId: number): MonetagAdAttempt {
  return {
    nonce: Date.now() + Math.random(),
    slotId,
    promise: invokeMonetagRewardedAd(),
  };
}
