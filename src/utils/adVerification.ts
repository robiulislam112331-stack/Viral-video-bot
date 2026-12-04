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
  [key: string]: unknown;
}

export interface AdVerificationDebug {
  zoneId: string;
  sdkFunc: string;
  sdkExists: boolean;
  sdkTypeof: string;
  sdkError: string;
}

export interface AdLoadCallbacks {
  onAdLoaded: (provider: string) => void;
  onAdImpression: (provider: string) => void;
  onAdFailedToLoad: (message: string, debug?: AdVerificationDebug) => void;
  onAdRetry?: (attempt: number, maxRetries: number, message: string) => void;
  onAdCompleted?: (provider: string) => void;
  onAdRejectedAfterImpression?: (message: string, debug?: AdVerificationDebug) => void;
}

function formatAdError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name || 'Error';
  if (typeof err === 'string') return err || 'Empty error';
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string' && rec.message) return rec.message;
    if (typeof rec.error === 'string' && rec.error) return rec.error;
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return err === undefined || err === null ? 'Rejected (no fill / empty reason)' : String(err);
}

function getSdkFunction(win: AdWindow, sdkFunc?: string): (() => Promise<unknown> | unknown) | undefined {
  if (!sdkFunc) return undefined;
  const fn = win[sdkFunc];
  return typeof fn === 'function' ? (fn as () => Promise<unknown> | unknown) : undefined;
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
  debug?: AdVerificationDebug;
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

  // 3. Monetag Rewarded Interstitial SDK mode (reads data-zone and data-sdk dynamically from config.monetagLink)
  const parsed = parseMonetagConfig(monetagLink);
  const scriptLoaded = await loadScriptStrict(parsed);
  if (isCancelled?.()) {
    return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
  }

  const win = window as unknown as AdWindow;
  const sdkFnName = parsed.sdkFunc || (parsed.zoneId ? `show_${parsed.zoneId}` : '');
  const zoneIdLabel = parsed.zoneId || 'none';
  const sdkTypeof = sdkFnName ? typeof win[sdkFnName] : 'undefined';
  const callable = getSdkFunction(win, sdkFnName);
  const sdkExists = typeof callable === 'function';

  if (!scriptLoaded || !sdkFnName || !sdkExists) {
    const reason = !scriptLoaded
      ? 'SDK script failed to load or timed out'
      : `window.${sdkFnName || 'sdk'} is ${sdkTypeof}`;
    console.error(`[Monetag] SDK function ${sdkFnName || '(unknown)'} is not loaded: ${reason}`);
    return {
      loaded: false,
      impression: false,
      provider: 'Monetag',
      error: NO_AD_AVAILABLE_MESSAGE,
      debug: {
        zoneId: zoneIdLabel,
        sdkFunc: sdkFnName || 'none',
        sdkExists: false,
        sdkTypeof,
        sdkError: reason,
      },
    };
  }

  try {
    let sdkSettled = false;
    let sdkResolved = false;
    let sdkRejected = false;
    let sdkRejectionMessage = '';
    let sdkPromise: Promise<unknown>;

    try {
      sdkPromise = Promise.resolve(callable());
    } catch (err) {
      const syncErr = formatAdError(err);
      console.error(`[Monetag] ${sdkFnName}() threw synchronously:`, err);
      return {
        loaded: false,
        impression: false,
        provider: 'Monetag',
        error: NO_AD_AVAILABLE_MESSAGE,
        debug: {
          zoneId: zoneIdLabel,
          sdkFunc: sdkFnName,
          sdkExists: true,
          sdkTypeof,
          sdkError: syncErr,
        },
      };
    }

    sdkPromise
      .then(() => {
        sdkSettled = true;
        sdkResolved = true;
      })
      .catch((err) => {
        sdkRejectionMessage = formatAdError(err);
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
        debug: {
          zoneId: zoneIdLabel,
          sdkFunc: sdkFnName,
          sdkExists: true,
          sdkTypeof,
          sdkError: sdkRejectionMessage || 'Rejected (no fill)',
        },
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
          debug: {
            zoneId: zoneIdLabel,
            sdkFunc: sdkFnName,
            sdkExists: true,
            sdkTypeof,
            sdkError: sdkRejectionMessage || 'Rejected (no fill)',
          },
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
          const postErr = formatAdError(err);
          console.error(`[Monetag] ${sdkFnName}() rejected after impression:`, err);
          if (!isCancelled?.()) {
            callbacks.onAdRejectedAfterImpression?.(NO_AD_AVAILABLE_MESSAGE, {
              zoneId: zoneIdLabel,
              sdkFunc: sdkFnName,
              sdkExists: true,
              sdkTypeof,
              sdkError: postErr,
            });
          }
        });
    }

    return { loaded: true, impression: true, provider: 'Monetag' };
  } catch (err) {
    const unexpectedErr = formatAdError(err);
    console.error('[Monetag] Unexpected error invoking Monetag SDK:', err);
    return {
      loaded: false,
      impression: false,
      provider: 'Monetag',
      error: NO_AD_AVAILABLE_MESSAGE,
      debug: {
        zoneId: zoneIdLabel,
        sdkFunc: sdkFnName,
        sdkExists,
        sdkTypeof,
        sdkError: unexpectedErr,
      },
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
}): Promise<{
  loaded: boolean;
  impression: boolean;
  provider: string;
  error?: string;
  debug?: AdVerificationDebug;
}> {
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
        debug: {
          zoneId: 'unknown',
          sdkFunc: 'unknown',
          sdkExists: false,
          sdkTypeof: 'undefined',
          sdkError: formatAdError(err),
        },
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
  callbacks.onAdFailedToLoad(finalError, lastResult.debug);
  return {
    loaded: lastResult.loaded,
    impression: false,
    provider: lastResult.provider,
    error: finalError,
    debug: lastResult.debug,
  };
}
