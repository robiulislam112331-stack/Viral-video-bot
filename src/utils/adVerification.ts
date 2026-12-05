export const MONETAG_ZONE_ID = '12421207';
export const MONETAG_SDK_FN = 'show_12421207';
export const NO_AD_AVAILABLE_MESSAGE = 'No ad, try again in 30 seconds';
export const AD_COOLDOWN_SECONDS = 30;

const COOLDOWN_STORAGE_KEY = 'earnmoney_ad_cooldown_until';

interface MonetagWindow extends Window {
  show_12421207?: () => Promise<unknown> | unknown;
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

export function isMonetagAdInFlight(): boolean {
  return activeAdPromise !== null;
}

export function formatAdCooldownTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function getShowSdkFn(): (() => Promise<unknown> | unknown) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as MonetagWindow;
  return typeof win.show_12421207 === 'function' ? win.show_12421207 : null;
}

function waitForMonetagSdk(timeoutMs = 3500): Promise<() => Promise<unknown> | unknown> {
  const existing = getShowSdkFn();
  if (existing) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const scriptEl =
      typeof document !== 'undefined'
        ? document.querySelector<HTMLScriptElement>("script[data-sdk='show_12421207']")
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
      const fn = getShowSdkFn();
      if (fn && !settled) {
        settled = true;
        cleanup();
        resolve(fn);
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
 * Calls Monetag Rewarded Interstitial `show_12421207()` strictly once per user click,
 * prevents concurrent/spam invocations, and resolves ONLY in `.then()` after the user
 * completes the ad. On rejection ("No ad available"), enforces a 30-second cooldown.
 */
export function invokeMonetagRewardedAd(): Promise<void> {
  if (activeAdPromise) {
    return activeAdPromise;
  }

  if (getAdCooldownRemainingSeconds() > 0) {
    return Promise.reject(new Error(NO_AD_AVAILABLE_MESSAGE));
  }

  const runPromise = (async () => {
    const readyFn = getShowSdkFn() ?? (await waitForMonetagSdk());
    console.log('[Monetag] Ad started: invoking show_12421207()');
    await Promise.resolve(readyFn());
    console.log('[Monetag] Ad completed: show_12421207() resolved');
  })()
    .then(() => {
      clearAdCooldown();
    })
    .catch((err) => {
      console.warn(
        '[Monetag] Ad unavailable or rejected:',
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
