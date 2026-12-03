import {
  getMonetagDirectUrl,
  openDirectLinkUrl,
  parseMonetagConfig,
  type ParsedMonetagConfig,
} from './telegram';

export const NO_AD_AVAILABLE_MESSAGE = 'No ad available right now, try again shortly';

interface AdMobBridge {
  loadInterstitial?: (opts?: Record<string, unknown>) => Promise<unknown> | void;
  showInterstitial?: () => Promise<unknown> | void;
  loadRewarded?: (opts?: Record<string, unknown>) => Promise<unknown> | void;
  showRewarded?: () => Promise<unknown> | void;
  onAdLoaded?: (cb: () => void) => void;
  onAdImpression?: (cb: () => void) => void;
  onAdFailedToLoad?: (cb: (err?: unknown) => void) => void;
}

interface AdWindow extends Window {
  AdMob?: AdMobBridge;
  admob?: AdMobBridge;
  show_12394698?: () => Promise<unknown> | unknown;
  [key: string]: unknown;
}

export interface AdLoadCallbacks {
  onAdLoaded: (provider: string) => void;
  onAdImpression: (provider: string) => void;
  onAdFailedToLoad: (message: string) => void;
  onAdRetry?: (attempt: number, maxRetries: number, message: string) => void;
  onAdCompleted?: (provider: string) => void;
  onAdRejectedAfterImpression?: (message: string) => void;
}

function getSdkFunction(win: AdWindow, sdkFunc?: string): (() => unknown) | undefined {
  if (!sdkFunc) return undefined;
  if (sdkFunc === 'show_12394698') {
    return typeof win.show_12394698 === 'function' ? win.show_12394698 : undefined;
  }
  const fn = win[sdkFunc];
  return typeof fn === 'function' ? (fn as () => unknown) : undefined;
}

function loadScriptStrict(parsed: ParsedMonetagConfig): Promise<boolean> {
  if (parsed.mode !== 'sdk' || !parsed.srcUrl || !parsed.sdkFunc || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  const win = window as unknown as AdWindow;
  if (typeof getSdkFunction(win, parsed.sdkFunc) === 'function') {
    return Promise.resolve(true);
  }

  try {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-zone="${parsed.zoneId}"][data-sdk="${parsed.sdkFunc}"]`
    );
    if (existing) {
      if (existing.dataset.loadFailed === '1') {
        existing.remove();
      } else if (typeof getSdkFunction(win, parsed.sdkFunc) === 'function') {
        return Promise.resolve(true);
      } else {
        return new Promise<boolean>((resolve) => {
          const done = window.setTimeout(() => {
            resolve(typeof getSdkFunction(win, parsed.sdkFunc) === 'function');
          }, 2500);
          existing.addEventListener(
            'load',
            () => {
              window.clearTimeout(done);
              window.setTimeout(
                () => resolve(typeof getSdkFunction(win, parsed.sdkFunc) === 'function'),
                120
              );
            },
            { once: true }
          );
          existing.addEventListener(
            'error',
            (err) => {
              console.error('[Monetag] Existing SDK script failed to load:', err);
              window.clearTimeout(done);
              resolve(false);
            },
            { once: true }
          );
        });
      }
    }

    return new Promise<boolean>((resolve) => {
      const script = document.createElement('script');
      script.src = parsed.srcUrl!;
      script.async = true;
      if (parsed.zoneId) script.setAttribute('data-zone', parsed.zoneId);
      if (parsed.sdkFunc) script.setAttribute('data-sdk', parsed.sdkFunc);

      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        if (!ok) {
          script.dataset.loadFailed = '1';
          script.remove();
        }
        resolve(ok);
      };

      const timeoutId = window.setTimeout(() => {
        const ready = typeof getSdkFunction(win, parsed.sdkFunc) === 'function';
        if (!ready) {
          console.error('[Monetag] SDK script timed out without exposing function:', parsed.sdkFunc);
        }
        finish(ready);
      }, 5000);

      script.onload = () => {
        window.setTimeout(() => {
          const ready = typeof getSdkFunction(win, parsed.sdkFunc) === 'function';
          if (!ready) {
            console.error('[Monetag] SDK script loaded but function missing:', parsed.sdkFunc);
          }
          finish(ready);
        }, 150);
      };
      script.onerror = (err) => {
        console.error('[Monetag] SDK script network/load error:', err);
        finish(false);
      };
      document.head.appendChild(script);
    });
  } catch (err) {
    console.error('[Monetag] Unexpected error in loadScriptStrict:', err);
    return Promise.resolve(false);
  }
}

async function tryNativeAdMobBridge(
  callbacks: AdLoadCallbacks
): Promise<'loaded_and_shown' | 'failed' | 'unavailable'> {
  const win = window as unknown as AdWindow;
  const bridge = win.AdMob || win.admob;
  if (
    !bridge ||
    (typeof bridge.loadRewarded !== 'function' && typeof bridge.loadInterstitial !== 'function')
  ) {
    return 'unavailable';
  }

  return new Promise<'loaded_and_shown' | 'failed'>((resolve) => {
    let loaded = false;
    let impression = false;
    let settled = false;

    const finish = (status: 'loaded_and_shown' | 'failed') => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(status);
    };

    const timeoutId = window.setTimeout(() => {
      if (!loaded || !impression) {
        console.error('[AdMob] Native bridge timed out before impression.');
        callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
        finish('failed');
      }
    }, 6500);

    bridge.onAdLoaded?.(() => {
      loaded = true;
      callbacks.onAdLoaded('AdMob');
      const showFn = bridge.showRewarded || bridge.showInterstitial;
      if (typeof showFn === 'function') {
        try {
          void Promise.resolve(showFn()).catch((err) => {
            console.error('[AdMob] showFn rejected:', err);
            callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
            finish('failed');
          });
        } catch (err) {
          console.error('[AdMob] showFn threw synchronously:', err);
          callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
          finish('failed');
        }
      }
    });

    bridge.onAdImpression?.(() => {
      if (!loaded) {
        loaded = true;
        callbacks.onAdLoaded('AdMob');
      }
      if (document.visibilityState !== 'visible') {
        callbacks.onAdFailedToLoad('Ad not visible. Keep app open to earn.');
        finish('failed');
        return;
      }
      impression = true;
      callbacks.onAdImpression('AdMob');
      finish('loaded_and_shown');
    });

    bridge.onAdFailedToLoad?.((err) => {
      console.error('[AdMob] onAdFailedToLoad:', err);
      callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
      finish('failed');
    });

    const loadFn = bridge.loadRewarded || bridge.loadInterstitial;
    try {
      void Promise.resolve(loadFn?.()).catch((err) => {
        console.error('[AdMob] loadFn rejected:', err);
        callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
        finish('failed');
      });
    } catch (err) {
      console.error('[AdMob] loadFn threw synchronously:', err);
      callbacks.onAdFailedToLoad(NO_AD_AVAILABLE_MESSAGE);
      finish('failed');
    }
  });
}

interface SingleAttemptResult {
  loaded: boolean;
  impression: boolean;
  provider: string;
  error?: string;
}

async function runSingleVerifiedAdAttempt(options: {
  monetagLink?: string;
  openDirectPopup: boolean;
  callbacks: AdLoadCallbacks;
  isCancelled?: () => boolean;
}): Promise<SingleAttemptResult> {
  const { monetagLink, openDirectPopup, callbacks, isCancelled } = options;

  // 1. If hybrid AdMob bridge exists, use native onAdLoaded / onAdImpression callbacks
  const bridgeCallbacks: AdLoadCallbacks = {
    onAdLoaded: callbacks.onAdLoaded,
    onAdImpression: (provider) => {
      callbacks.onAdImpression(provider);
      callbacks.onAdCompleted?.(provider);
    },
    onAdFailedToLoad: () => {
      // Handled by retry orchestrator
    },
  };
  const admobResult = await tryNativeAdMobBridge(bridgeCallbacks);
  if (admobResult === 'loaded_and_shown') {
    return { loaded: true, impression: true, provider: 'AdMob' };
  }
  if (admobResult === 'failed') {
    return {
      loaded: false,
      impression: false,
      provider: 'AdMob',
      error: NO_AD_AVAILABLE_MESSAGE,
    };
  }

  // 2. Direct URL mode inside monetagLink (if admin configured monetagLink directly as a URL)
  const directUrl = getMonetagDirectUrl(monetagLink);
  if (directUrl) {
    callbacks.onAdLoaded('DirectAd');
    if (openDirectPopup) {
      const opened = openDirectLinkUrl(directUrl);
      if (!opened) {
        return {
          loaded: false,
          impression: false,
          provider: 'DirectAd',
          error: NO_AD_AVAILABLE_MESSAGE,
        };
      }
    }
    callbacks.onAdImpression('DirectAd');
    callbacks.onAdCompleted?.('DirectAd');
    return { loaded: true, impression: true, provider: 'DirectAd' };
  }

  // 3. Monetag Rewarded Interstitial SDK mode (e.g. show_12394698)
  const parsed = parseMonetagConfig(monetagLink);
  const scriptLoaded = await loadScriptStrict(parsed);
  if (isCancelled?.()) {
    return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
  }

  const win = window as unknown as AdWindow;
  const sdkFnName = parsed.sdkFunc || 'show_12394698';
  const isSdkReady =
    sdkFnName === 'show_12394698'
      ? typeof win.show_12394698 === 'function'
      : typeof win[sdkFnName] === 'function';

  if (!scriptLoaded || !isSdkReady) {
    console.error(`[Monetag] SDK function ${sdkFnName} is not loaded.`);
    return {
      loaded: false,
      impression: false,
      provider: 'Monetag',
      error: NO_AD_AVAILABLE_MESSAGE,
    };
  }

  try {
    let sdkSettled = false;
    let sdkResolved = false;
    let sdkRejected = false;
    let sdkPromise: Promise<unknown>;

    try {
      const callable =
        sdkFnName === 'show_12394698'
          ? win.show_12394698!
          : (win[sdkFnName] as () => Promise<unknown> | unknown);
      if (typeof callable !== 'function') {
        console.error(`[Monetag] ${sdkFnName} is not a function.`);
        return {
          loaded: false,
          impression: false,
          provider: 'Monetag',
          error: NO_AD_AVAILABLE_MESSAGE,
        };
      }
      sdkPromise = Promise.resolve(callable());
    } catch (err) {
      console.error(`[Monetag] ${sdkFnName}() threw synchronously:`, err);
      return {
        loaded: false,
        impression: false,
        provider: 'Monetag',
        error: NO_AD_AVAILABLE_MESSAGE,
      };
    }

    sdkPromise
      .then(() => {
        sdkSettled = true;
        sdkResolved = true;
      })
      .catch((err) => {
        console.error(`[Monetag] ${sdkFnName}() rejected (no fill or error):`, err);
        sdkSettled = true;
        sdkRejected = true;
      });

    // Brief wait to catch immediate no-fill rejection before starting timer
    await new Promise<void>((resolve) => window.setTimeout(resolve, 450));
    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    if (sdkRejected) {
      return {
        loaded: false,
        impression: false,
        provider: 'Monetag',
        error: NO_AD_AVAILABLE_MESSAGE,
      };
    }

    if (document.visibilityState !== 'visible' && !sdkSettled) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
      if (isCancelled?.()) {
        return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
      }
      if (sdkRejected) {
        return {
          loaded: false,
          impression: false,
          provider: 'Monetag',
          error: NO_AD_AVAILABLE_MESSAGE,
        };
      }
    }

    callbacks.onAdLoaded('Monetag');
    callbacks.onAdImpression('Monetag');

    if (sdkResolved) {
      callbacks.onAdCompleted?.('Monetag');
    } else {
      sdkPromise
        .then(() => {
          if (!isCancelled?.()) {
            callbacks.onAdCompleted?.('Monetag');
          }
        })
        .catch((err) => {
          console.error(`[Monetag] ${sdkFnName}() rejected after impression:`, err);
          if (!isCancelled?.()) {
            callbacks.onAdRejectedAfterImpression?.(NO_AD_AVAILABLE_MESSAGE);
          }
        });
    }

    return { loaded: true, impression: true, provider: 'Monetag' };
  } catch (err) {
    console.error('[Monetag] Unexpected error invoking Monetag SDK:', err);
    return {
      loaded: false,
      impression: false,
      provider: 'Monetag',
      error: NO_AD_AVAILABLE_MESSAGE,
    };
  }
}

/**
 * Loads and shows a Monetag Rewarded Interstitial ad.
 * Retries once (maxRetries = 1) on SDK load failure / no-fill rejection.
 */
export async function loadAndShowVerifiedAd(options: {
  monetagLink?: string;
  openDirectPopup?: boolean;
  maxRetries?: number;
  isCancelled?: () => boolean;
  callbacks: AdLoadCallbacks;
}): Promise<{ loaded: boolean; impression: boolean; provider: string; error?: string }> {
  const {
    monetagLink,
    openDirectPopup = true,
    maxRetries = 1,
    isCancelled,
    callbacks,
  } = options;

  let lastResult: SingleAttemptResult = {
    loaded: false,
    impression: false,
    provider: 'Monetag',
    error: NO_AD_AVAILABLE_MESSAGE,
  };

  const totalAttempts = Math.max(1, 1 + Math.max(0, maxRetries));

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    try {
      lastResult = await runSingleVerifiedAdAttempt({
        monetagLink,
        openDirectPopup,
        callbacks,
        isCancelled,
      });
    } catch (err) {
      console.error('[Monetag] Ad attempt failed unexpectedly:', err);
      lastResult = {
        loaded: false,
        impression: false,
        provider: 'Monetag',
        error: NO_AD_AVAILABLE_MESSAGE,
      };
    }

    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    if (lastResult.loaded && lastResult.impression) {
      return lastResult;
    }

    if (attempt < totalAttempts) {
      const retryNum = attempt;
      const errMsg = lastResult.error || NO_AD_AVAILABLE_MESSAGE;
      callbacks.onAdRetry?.(retryNum, maxRetries, errMsg);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
    }
  }

  const finalError = lastResult.error || NO_AD_AVAILABLE_MESSAGE;
  callbacks.onAdFailedToLoad(finalError);
  return {
    loaded: lastResult.loaded,
    impression: false,
    provider: lastResult.provider,
    error: finalError,
  };
}
