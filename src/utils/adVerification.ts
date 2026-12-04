export const MONETAG_ZONE_ID = '12421207';
export const MONETAG_SDK_FN = 'show_12421207';
export const NO_AD_AVAILABLE_MESSAGE = 'No ad available right now, try again shortly';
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
  const until = readStoredCooldownUntil();
  if (until <= Date.now()) {
    memoryCooldownUntilMs = 0;
    return 0;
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
    await Promise.resolve(readyFn());
  })()
    .then(() => {
      clearAdCooldown();
    })
    .catch((err) => {
      startAdCooldown(AD_COOLDOWN_SECONDS);
      throw err;
    })
    .finally(() => {
      activeAdPromise = null;
    });

  activeAdPromise = runPromise;
  return runPromise;
}
