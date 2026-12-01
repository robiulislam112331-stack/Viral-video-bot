import type { AdCheckReport } from '../types/earnMoney';
import {
  getMonetagDirectUrl,
  openExternalTelegramLink,
  parseMonetagConfig,
  type ParsedMonetagConfig,
} from './telegram';

export const AD_BLOCKED_ERROR_MESSAGE = 'Ad failed to load. Disable AdBlock/DNS to earn';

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

export interface AdLoadCallbacks {
  onAdLoaded: (provider: string) => void;
  onAdImpression: (provider: string) => void;
  onAdFailedToLoad: (message: string) => void;
  onAdRetry?: (attempt: number, maxRetries: number, message: string) => void;
  onAdCompleted?: (provider: string) => void;
  onAdRejectedAfterImpression?: (message: string) => void;
}

/**
 * DOM bait check to detect active AdBlockers hiding ad containers.
 */
async function checkAdBlockBait(): Promise<boolean> {
  if (typeof document === 'undefined' || !document.body) return false;
  const bait = document.createElement('div');
  bait.className = 'adsbox ad-banner pub_300x250 pub_300x250m text-ad ad_unit';
  bait.style.position = 'fixed';
  bait.style.left = '-9999px';
  bait.style.top = '-9999px';
  bait.style.width = '10px';
  bait.style.height = '10px';
  bait.style.pointerEvents = 'none';
  bait.setAttribute('aria-hidden', 'true');
  bait.innerHTML = '&nbsp;';
  document.body.appendChild(bait);

  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.setTimeout(resolve, 40));
  });

  let blocked = false;
  try {
    const computed = window.getComputedStyle(bait);
    const rect = bait.getBoundingClientRect();
    blocked =
      computed.display === 'none' ||
      computed.visibility === 'hidden' ||
      computed.opacity === '0' ||
      rect.height === 0 ||
      rect.width === 0;
  } catch {
    blocked = false;
  } finally {
    if (bait.parentNode) {
      bait.parentNode.removeChild(bait);
    }
  }
  return blocked;
}

/**
 * Network reachability probe for the configured Ad SDK / Direct URL host.
 * Private DNS (e.g. AdGuard DNS / NextDNS) or AdBlock rules cause fetch(no-cors) to reject.
 */
async function probeAdNetworkReachable(targetUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  } catch {
    return false;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5000);
  try {
    await fetch(targetUrl, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Checks for AdBlock extensions, Private DNS ad filtering, and obvious VPN/tunnel flags.
 */
export async function detectAdBlockerAndNetwork(monetagLink?: string): Promise<AdCheckReport> {
  const parsed = parseMonetagConfig(monetagLink);
  const probeUrl =
    parsed.mode === 'url'
      ? parsed.directUrl || 'https://libtl.com/sdk.js'
      : parsed.srcUrl || 'https://libtl.com/sdk.js';

  const [adBlockDetected, networkReachable] = await Promise.all([
    checkAdBlockBait(),
    probeAdNetworkReachable(probeUrl),
  ]);

  const dnsBlocked = !networkReachable;

  // Lightweight client VPN/tunnel heuristic without false-blocking normal mobile/Wi-Fi users
  let vpnDetected = false;
  try {
    const nav = navigator as Navigator & {
      connection?: { type?: string };
    };
    if (nav.connection?.type === 'vpn') {
      vpnDetected = true;
    }
  } catch {
    vpnDetected = false;
  }

  const blocked = adBlockDetected || dnsBlocked || vpnDetected;
  return {
    blocked,
    adBlockDetected,
    dnsBlocked,
    vpnDetected,
    reason: blocked ? AD_BLOCKED_ERROR_MESSAGE : undefined,
  };
}

function loadScriptStrict(parsed: ParsedMonetagConfig): Promise<boolean> {
  if (parsed.mode !== 'sdk' || !parsed.srcUrl || !parsed.sdkFunc) {
    return Promise.resolve(false);
  }
  const win = window as unknown as AdWindow;
  if (typeof win[parsed.sdkFunc] === 'function') {
    return Promise.resolve(true);
  }

  const existing = document.querySelector<HTMLScriptElement>(
    `script[data-zone="${parsed.zoneId}"][data-sdk="${parsed.sdkFunc}"]`
  );
  if (existing) {
    if (existing.dataset.loadFailed === '1') {
      existing.remove();
    } else if (typeof win[parsed.sdkFunc] === 'function') {
      return Promise.resolve(true);
    } else {
      return new Promise<boolean>((resolve) => {
        const done = window.setTimeout(() => {
          resolve(typeof win[parsed.sdkFunc!] === 'function');
        }, 2500);
        existing.addEventListener(
          'load',
          () => {
            window.clearTimeout(done);
            window.setTimeout(() => resolve(typeof win[parsed.sdkFunc!] === 'function'), 120);
          },
          { once: true }
        );
        existing.addEventListener(
          'error',
          () => {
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
      finish(typeof win[parsed.sdkFunc!] === 'function');
    }, 5500);

    script.onload = () => {
      window.setTimeout(() => {
        finish(typeof win[parsed.sdkFunc!] === 'function');
      }, 150);
    };
    script.onerror = () => {
      finish(false);
    };
    document.head.appendChild(script);
  });
}

async function tryNativeAdMobBridge(callbacks: AdLoadCallbacks): Promise<'loaded_and_shown' | 'failed' | 'unavailable'> {
  const win = window as unknown as AdWindow;
  const bridge = win.AdMob || win.admob;
  if (!bridge || (typeof bridge.loadRewarded !== 'function' && typeof bridge.loadInterstitial !== 'function')) {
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
        callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
        finish('failed');
      }
    }, 6500);

    bridge.onAdLoaded?.(() => {
      loaded = true;
      callbacks.onAdLoaded('AdMob');
      const showFn = bridge.showRewarded || bridge.showInterstitial;
      if (typeof showFn === 'function') {
        try {
          void Promise.resolve(showFn()).catch(() => {
            callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
            finish('failed');
          });
        } catch {
          callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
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

    bridge.onAdFailedToLoad?.(() => {
      callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
      finish('failed');
    });

    const loadFn = bridge.loadRewarded || bridge.loadInterstitial;
    try {
      void Promise.resolve(loadFn?.()).catch(() => {
        callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
        finish('failed');
      });
    } catch {
      callbacks.onAdFailedToLoad(AD_BLOCKED_ERROR_MESSAGE);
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

  // 1. Check AdBlock / Private DNS / VPN first
  const envCheck = await detectAdBlockerAndNetwork(monetagLink);
  if (isCancelled?.()) {
    return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
  }
  if (envCheck.blocked) {
    return {
      loaded: false,
      impression: false,
      provider: 'blocked',
      error: envCheck.reason || AD_BLOCKED_ERROR_MESSAGE,
    };
  }

  // 2. If hybrid AdMob bridge exists, use native onAdLoaded / onAdImpression callbacks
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
      error: AD_BLOCKED_ERROR_MESSAGE,
    };
  }

  // 3. Direct URL mode (verify reachable, fire onAdLoaded, present & fire onAdImpression)
  const directUrl = getMonetagDirectUrl(monetagLink);
  if (directUrl) {
    const reachable = await probeAdNetworkReachable(directUrl);
    if (!reachable) {
      return {
        loaded: false,
        impression: false,
        provider: 'DirectAd',
        error: AD_BLOCKED_ERROR_MESSAGE,
      };
    }

    callbacks.onAdLoaded('DirectAd');

    if (openDirectPopup) {
      try {
        if (!openExternalTelegramLink(directUrl)) {
          const anchor = document.createElement('a');
          anchor.href = directUrl;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          anchor.style.display = 'none';
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
        }
      } catch {
        return {
          loaded: false,
          impression: false,
          provider: 'DirectAd',
          error: AD_BLOCKED_ERROR_MESSAGE,
        };
      }
    }

    if (document.visibilityState !== 'visible') {
      return {
        loaded: true,
        impression: false,
        provider: 'DirectAd',
        error: 'Ad not visible. Keep the window open to earn.',
      };
    }

    callbacks.onAdImpression('DirectAd');
    callbacks.onAdCompleted?.('DirectAd');
    return { loaded: true, impression: true, provider: 'DirectAd' };
  }

  // 4. Monetag Rewarded Interstitial SDK mode: strict script load + window[sdkFunc] verification
  const parsed = parseMonetagConfig(monetagLink);
  const scriptLoaded = await loadScriptStrict(parsed);
  if (isCancelled?.()) {
    return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
  }
  const win = window as unknown as AdWindow;
  const sdkFn = parsed.sdkFunc ? win[parsed.sdkFunc] : undefined;

  if (!scriptLoaded || typeof sdkFn !== 'function') {
    return {
      loaded: false,
      impression: false,
      provider: 'Monetag',
      error: AD_BLOCKED_ERROR_MESSAGE,
    };
  }

  try {
    let sdkSettled = false;
    let sdkResolved = false;
    let sdkRejected = false;
    let sdkPromise: Promise<unknown>;

    try {
      sdkPromise = Promise.resolve((sdkFn as () => unknown)());
    } catch {
      return {
        loaded: true,
        impression: false,
        provider: 'Monetag',
        error: AD_BLOCKED_ERROR_MESSAGE,
      };
    }

    sdkPromise
      .then(() => {
        sdkSettled = true;
        sdkResolved = true;
      })
      .catch(() => {
        sdkSettled = true;
        sdkRejected = true;
      });

    // Give Monetag SDK brief window to reject immediately if popup/ad request fails or is blocked
    await new Promise<void>((resolve) => window.setTimeout(resolve, 450));
    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    if (sdkRejected) {
      return {
        loaded: true,
        impression: false,
        provider: 'Monetag',
        error: AD_BLOCKED_ERROR_MESSAGE,
      };
    }

    if (document.visibilityState !== 'visible' && !sdkSettled) {
      // Wait briefly in case popup opened in Telegram/browser
      await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
      if (isCancelled?.()) {
        return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
      }
      if (sdkRejected) {
        return {
          loaded: true,
          impression: false,
          provider: 'Monetag',
          error: AD_BLOCKED_ERROR_MESSAGE,
        };
      }
    }

    // onAdLoaded + onAdImpression confirmed after SDK started presenting cleanly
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
        .catch(() => {
          if (!isCancelled?.()) {
            callbacks.onAdRejectedAfterImpression?.(AD_BLOCKED_ERROR_MESSAGE);
          }
        });
    }

    return { loaded: true, impression: true, provider: 'Monetag' };
  } catch {
    return {
      loaded: true,
      impression: false,
      provider: 'Monetag',
      error: AD_BLOCKED_ERROR_MESSAGE,
    };
  }
}

/**
 * Loads and presents a real Rewarded Interstitial / verified ad with up to 3 retries on failure.
 * Never resolves as successful if AdBlock, Private DNS, or script load failure occurs.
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
    maxRetries = 3,
    isCancelled,
    callbacks,
  } = options;

  let lastResult: SingleAttemptResult = {
    loaded: false,
    impression: false,
    provider: 'Monetag',
    error: AD_BLOCKED_ERROR_MESSAGE,
  };

  const totalAttempts = Math.max(1, 1 + Math.max(0, maxRetries));

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    lastResult = await runSingleVerifiedAdAttempt({
      monetagLink,
      openDirectPopup,
      callbacks,
      isCancelled,
    });

    if (isCancelled?.()) {
      return { loaded: false, impression: false, provider: 'cancelled', error: 'Cancelled' };
    }

    if (lastResult.loaded && lastResult.impression) {
      return lastResult;
    }

    if (attempt < totalAttempts) {
      const retryNum = attempt;
      const errMsg = lastResult.error || AD_BLOCKED_ERROR_MESSAGE;
      callbacks.onAdRetry?.(retryNum, maxRetries, errMsg);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 650));
    }
  }

  const finalError = lastResult.error || AD_BLOCKED_ERROR_MESSAGE;
  callbacks.onAdFailedToLoad(finalError);
  return {
    loaded: lastResult.loaded,
    impression: false,
    provider: lastResult.provider,
    error: finalError,
  };
}
