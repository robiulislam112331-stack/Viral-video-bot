import {
  DEFAULT_ADSGRAM_BLOCK_ID,
  normalizeAdsgramBlockId,
} from '../data/defaultEarnMoneyState';

export { DEFAULT_ADSGRAM_BLOCK_ID };

export const NO_AD_AVAILABLE_MESSAGE = 'No ad, try again in 30 seconds';
export const AD_COOLDOWN_SECONDS = 30;

const COOLDOWN_STORAGE_KEY = 'earnmoney_ad_cooldown_until';

export interface AdsgramShowResult {
  done: boolean;
  description?: string;
  state?: 'load' | 'render' | 'playing' | 'destroy';
  error?: boolean;
}

export type AdsgramEventName =
  | 'onReward'
  | 'onStart'
  | 'onSkip'
  | 'onBannerNotFound'
  | 'onError'
  | 'onComplete'
  | 'onNonStopShow'
  | 'onTooLongSession';

export interface AdsgramAdController {
  show: () => Promise<AdsgramShowResult>;
  addEventListener?: (event: AdsgramEventName, handler: () => void) => void;
  removeEventListener?: (event: AdsgramEventName, handler: () => void) => void;
  destroy?: () => void;
}

export interface AdsgramSdk {
  init: (params: { blockId: string; debug?: boolean }) => AdsgramAdController;
}

interface AdsgramWindow extends Window {
  Adsgram?: AdsgramSdk;
  Telegram?: {
    WebApp?: {
      initData?: string;
      platform?: string;
      initDataUnsafe?: {
        user?: {
          id?: number | string;
        };
      };
    };
  };
}

let activeAdPromise: Promise<void> | null = null;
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

export function isAdsgramAdInFlight(): boolean {
  return activeAdPromise !== null;
}

export function formatAdCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function stringHasLaunchParams(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  return (
    raw.includes('tgWebAppData=') &&
    raw.includes('tgWebAppPlatform=') &&
    (raw.includes('user=') || raw.includes('user%3D'))
  );
}

/**
 * Checks whether Telegram Mini App launch parameters required by Adsgram's sad.min.js
 * are present before calling AdController.show(), preventing Adsgram's internal
 * AdsgramError ("Unable to retrieve launch parameters...") console.error / showAlert outside Telegram.
 */
function hasAdsgramTelegramLaunchParams(): boolean {
  if (typeof window === 'undefined') return false;

  if (stringHasLaunchParams(window.location.href)) {
    return true;
  }

  try {
    const navEntries = window.performance?.getEntriesByType?.('navigation');
    const firstNav = navEntries && navEntries[0] ? (navEntries[0] as { name?: string }).name : '';
    if (stringHasLaunchParams(firstNav)) {
      return true;
    }
  } catch {
    // ignore performance API errors
  }

  try {
    const tgInitRaw = window.sessionStorage.getItem('__telegram__initParams');
    if (tgInitRaw) {
      const parsed = JSON.parse(tgInitRaw) as Record<string, unknown>;
      if (
        parsed &&
        typeof parsed.tgWebAppData === 'string' &&
        (parsed.tgWebAppData.includes('user=') || parsed.tgWebAppData.includes('user%3D')) &&
        typeof parsed.tgWebAppPlatform === 'string' &&
        parsed.tgWebAppPlatform
      ) {
        return true;
      }
    }

    const launchKeys = [
      'tma.js/launch-params',
      'tapps/launchParams',
      'telegram-apps/launch-params',
      'adsgram/launch-params',
    ];
    for (const key of launchKeys) {
      const raw = window.sessionStorage.getItem(key);
      if (raw && stringHasLaunchParams(raw)) {
        return true;
      }
    }
  } catch {
    // ignore storage errors
  }

  return false;
}

function getAdsgramSdk(): AdsgramSdk | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as AdsgramWindow;
  return win.Adsgram && typeof win.Adsgram.init === 'function' ? win.Adsgram : null;
}

function waitForAdsgramSdk(timeoutMs = 4000): Promise<AdsgramSdk> {
  const existing = getAdsgramSdk();
  if (existing) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const scriptEl =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLScriptElement>("script[src*='sad.adsgram.ai/js/sad.min.js']")
        : null;

    let settled = false;
    let intervalId = 0;

    const cleanup = () => {
      if (intervalId) {
        window.clearInterval(intervalId);
      }
      if (scriptEl) {
        scriptEl.removeEventListener('error', onScriptError);
        scriptEl.removeEventListener('load', onScriptLoad);
      }
    };

    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(reason));
    };

    const checkAndResolve = () => {
      const sdk = getAdsgramSdk();
      if (sdk && !settled) {
        settled = true;
        cleanup();
        resolve(sdk);
        return true;
      }
      return false;
    };

    const onScriptError = () => {
      fail(NO_AD_AVAILABLE_MESSAGE);
    };

    const onScriptLoad = () => {
      window.setTimeout(() => {
        if (!checkAndResolve()) {
          fail(NO_AD_AVAILABLE_MESSAGE);
        }
      }, 250);
    };

    if (scriptEl) {
      scriptEl.addEventListener('error', onScriptError, { once: true });
      scriptEl.addEventListener('load', onScriptLoad, { once: true });
    }

    intervalId = window.setInterval(() => {
      if (checkAndResolve()) return;
      if (Date.now() - startedAt >= timeoutMs) {
        fail(NO_AD_AVAILABLE_MESSAGE);
      }
    }, 150);
  });
}

/**
 * Initializes Adsgram AdController with the configured blockId (default 64497),
 * immediately invokes AdController.show() strictly once per user click,
 * and resolves ONLY after the user completes the ad.
 * On rejection, error, or missing Telegram launch params, enforces a 30-second cooldown.
 */
export function invokeAdsgramRewardedAd(blockId: string = DEFAULT_ADSGRAM_BLOCK_ID): Promise<void> {
  if (activeAdPromise) {
    return activeAdPromise;
  }

  if (getAdCooldownRemainingSeconds() > 0) {
    return Promise.reject(new Error(NO_AD_AVAILABLE_MESSAGE));
  }

  const resolvedBlockId = normalizeAdsgramBlockId(blockId);

  const runPromise = (async () => {
    if (!hasAdsgramTelegramLaunchParams()) {
      throw new Error('Open inside Telegram Mini App to load Adsgram ads.');
    }

    const adsgram = getAdsgramSdk() ?? (await waitForAdsgramSdk());
    console.log('[Adsgram] Initializing AdController:', { blockId: resolvedBlockId });
    const AdController = adsgram.init({ blockId: resolvedBlockId });

    const noopListener = () => {};
    const handledEvents: AdsgramEventName[] = [
      'onBannerNotFound',
      'onTooLongSession',
      'onNonStopShow',
      'onError',
    ];
    for (const evt of handledEvents) {
      try {
        AdController.addEventListener?.(evt, noopListener);
      } catch {
        // ignore listener registration failure
      }
    }

    try {
      console.log('[Adsgram] Ad started: invoking AdController.show()');
      const result = await AdController.show();
      if (result && typeof result === 'object') {
        if (result.error) {
          throw new Error(result.description || NO_AD_AVAILABLE_MESSAGE);
        }
        if (result.done === false) {
          throw new Error(result.description || 'Ad was not completed');
        }
      }
      console.log('[Adsgram] Ad completed: AdController.show() resolved', result);
    } finally {
      for (const evt of handledEvents) {
        try {
          AdController.removeEventListener?.(evt, noopListener);
        } catch {
          // ignore cleanup failure
        }
      }
    }
  })()
    .then(() => {
      clearAdCooldown();
    })
    .catch((err) => {
      console.warn(
        '[Adsgram] Ad unavailable or rejected:',
        err instanceof Error ? err.message : err
      );
      startAdCooldown(AD_COOLDOWN_SECONDS);
      throw err;
    })
    .finally(() => {
      activeAdPromise = null;
    });

  activeAdPromise = runPromise;
  return runPromise;
}
