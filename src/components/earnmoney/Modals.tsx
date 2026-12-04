import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Headphones,
  Home,
  Lock,
  PlayCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { buildSupportTelegramUrl } from '../../data/defaultEarnMoneyState';
import type {
  AdSessionStartResponse,
  BonusTaskItem,
  EarnMoneyConfig,
  EarnMoneyState,
  EarnMoneyTab,
  ModalType,
} from '../../types/earnMoney';
import {
  type AdVerificationDebug,
  NO_AD_AVAILABLE_MESSAGE,
  loadAndShowVerifiedAd,
} from '../../utils/adVerification';
import {
  getMonetagDirectUrl,
  openDirectLinkUrlDetailed,
  openExternalTelegramLink,
  parseMonetagConfig,
} from '../../utils/telegram';

interface ModalsProps {
  activeModal: ModalType;
  activeSlotId?: number;
  isTelegramUser?: boolean;
  state: EarnMoneyState;
  config: EarnMoneyConfig;
  onClose: () => void;
  onClaimAdSlot: (
    mode?: 'view',
    slotId?: number,
    sessionProof?: { sessionId: string; adSessionToken: string }
  ) => void;
  onSelectAdSlot?: (slotId: number) => void;
  onAddTask: (task: Omit<BonusTaskItem, 'id' | 'completed'>) => void;
  onNavigateTab: (tab: EarnMoneyTab, scrollToHistory?: boolean) => void;
  onOpenModal: (modal: ModalType) => void;
  onNotify: (msg: string) => void;
}

export const Modals: React.FC<ModalsProps> = ({
  activeModal,
  activeSlotId,
  isTelegramUser = false,
  state,
  config,
  onClose,
  onClaimAdSlot,
  onSelectAdSlot,
  onAddTask,
  onNavigateTab,
  onOpenModal,
  onNotify,
}) => {
  const supportUrl = buildSupportTelegramUrl(config.supportUsername);
  const dailyTotal = Math.max(
    1,
    Number(config.dailyAdsLimitPerUser) || Number(state.dailyAdsTotal) || 1
  );
  const dailyCeiling = Number((dailyTotal * (Number(config.perAdViewReward) || 0)).toFixed(4));
  const adsSlotEmpty = !config.premiumAdsEnabled || config.premiumAdsBudget <= 0;
  const currentSlotId = Math.min(
    dailyTotal,
    Math.max(1, activeSlotId ?? state.nextSlotNumber ?? state.dailyAdsCompleted + 1)
  );
  const currentSlotClaim = state.adSlotClaims?.[String(currentSlotId)];
  const viewClaimedForSlot = Boolean(currentSlotClaim?.view_reward_claimed);

  const [adSecondsLeft, setAdSecondsLeft] = useState(15);
  const [adStarted, setAdStarted] = useState(false);
  const [adLoading, setAdLoading] = useState(false);
  const [adLoadError, setAdLoadError] = useState<string | null>(null);
  const [adDebugLine, setAdDebugLine] = useState<string | null>(null);
  const [adRetryStatus, setAdRetryStatus] = useState<string | null>(null);
  const [adFallbackActive, setAdFallbackActive] = useState(false);
  const [adSdkCompleted, setAdSdkCompleted] = useState(false);
  const [adRetryNonce, setAdRetryNonce] = useState(0);
  const [viewSession, setViewSession] = useState<{
    sessionId: string;
    adSessionToken: string;
  } | null>(null);

  const activeSessionRef = useRef<{ sessionId: string; adSessionToken: string } | null>(null);
  activeSessionRef.current = viewSession;
  const adDeadlineRef = useRef<number | null>(null);
  const autoClaimedRef = useRef(false);
  const fallbackAttemptedRef = useRef(false);

  const [supportMsg, setSupportMsg] = useState('');
  const [supportSent, setSupportSent] = useState(false);

  const [taskTitle, setTaskTitle] = useState('');
  const [taskReward, setTaskReward] = useState('0.10');
  const [taskUrl, setTaskUrl] = useState('https://t.me/');
  const [taskError, setTaskError] = useState('');

  const cancelServerSession = useCallback(
    async (session?: { sessionId: string; adSessionToken: string } | null) => {
      if (!session) return;
      try {
        await fetch('/api/earnmoney/ad-session/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: state.userId,
            sessionId: session.sessionId,
            adSessionToken: session.adSessionToken,
          }),
        });
      } catch {
        // ignore cancel transport errors
      }
    },
    [state.userId]
  );

  useEffect(() => {
    if (activeModal !== 'ad_watch') {
      fallbackAttemptedRef.current = false;
      adDeadlineRef.current = null;
    }
  }, [activeModal, currentSlotId]);

  useEffect(() => {
    if (activeModal !== 'ad_watch') {
      setAdStarted(false);
      setAdLoading(false);
      setAdLoadError(null);
      setAdDebugLine(null);
      setAdRetryStatus(null);
      setAdFallbackActive(false);
      setAdSdkCompleted(false);
      setViewSession(null);
      adDeadlineRef.current = null;
      autoClaimedRef.current = false;
      return;
    }

    if (adsSlotEmpty) {
      setAdStarted(false);
      setAdLoading(false);
      setAdLoadError(null);
      setAdDebugLine(null);
      setAdRetryStatus(null);
      setAdFallbackActive(false);
      setAdSdkCompleted(false);
      setViewSession(null);
      adDeadlineRef.current = null;
      return;
    }

    if (viewClaimedForSlot) {
      setAdSecondsLeft(0);
      setAdLoading(false);
      setAdStarted(false);
      setAdLoadError(null);
      setAdDebugLine(null);
      setAdRetryStatus(null);
      setAdFallbackActive(false);
      setAdSdkCompleted(false);
      setViewSession(null);
      adDeadlineRef.current = null;
      return;
    }

    let cancelled = false;
    let startedSession: { sessionId: string; adSessionToken: string } | null = null;
    let latestSdkDebug: AdVerificationDebug | undefined;
    autoClaimedRef.current = false;
    fallbackAttemptedRef.current = false;
    adDeadlineRef.current = null;

    setAdSecondsLeft(15);
    setAdStarted(false);
    setAdLoading(true);
    setAdLoadError(null);
    setAdDebugLine(null);
    setAdRetryStatus(null);
    setAdFallbackActive(false);
    setAdSdkCompleted(false);
    setViewSession(null);

    const buildDebugLine = (
      sdkDebug: AdVerificationDebug | undefined,
      directLink: string,
      fallbackStatus: string
    ): string => {
      const parsed = parseMonetagConfig(config.monetagLink);
      const sdkFunc =
        sdkDebug?.sdkFunc ||
        parsed.sdkFunc ||
        (parsed.zoneId ? `show_${parsed.zoneId}` : 'none');
      const zoneId = sdkDebug?.zoneId || parsed.zoneId || 'none';
      const winType =
        sdkDebug?.sdkTypeof ||
        (typeof window !== 'undefined' && sdkFunc && sdkFunc !== 'none'
          ? typeof (window as unknown as Record<string, unknown>)[sdkFunc]
          : 'undefined');
      const sdkExists = sdkDebug ? sdkDebug.sdkExists : winType === 'function';
      const sdkErr = sdkDebug?.sdkError || 'none';

      let directDomain = '';
      if (directLink) {
        try {
          directDomain = new URL(directLink).hostname || 'invalid';
        } catch {
          directDomain = 'invalid-url';
        }
      }
      const directStatus = directLink ? `yes (${directDomain})` : 'no';

      return `SDK: ${sdkFunc} (zone ${zoneId}, typeof=${winType}, exists=${sdkExists ? 'yes' : 'no'}) | SDK Error: ${sdkErr} | DirectLink: ${directStatus} | Fallback: ${fallbackStatus}`;
    };

    const runDirectLinkFallback = async (
      sessionToCancel?: { sessionId: string; adSessionToken: string } | null,
      sdkDebug?: AdVerificationDebug
    ): Promise<void> => {
      if (cancelled || fallbackAttemptedRef.current) return;
      fallbackAttemptedRef.current = true;
      const effectiveSdkDebug = sdkDebug || latestSdkDebug;

      if (sessionToCancel) {
        void cancelServerSession(sessionToCancel);
      }

      const directLink =
        (config.monetagDirectLink || '').trim() || getMonetagDirectUrl(config.monetagLink) || '';

      if (!directLink) {
        console.error('[Monetag] No monetagDirectLink configured for fallback.');
        setViewSession(null);
        setAdLoading(false);
        setAdStarted(false);
        setAdRetryStatus(null);
        setAdFallbackActive(false);
        setAdDebugLine(
          buildDebugLine(effectiveSdkDebug, directLink, 'failed (no direct link URL set)')
        );
        setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
        return;
      }

      let openResult: ReturnType<typeof openDirectLinkUrlDetailed> | null = null;
      try {
        setAdRetryStatus('Opening sponsored link...');
        openResult = openDirectLinkUrlDetailed(directLink);
        if (!openResult.opened) {
          console.error('[Monetag] Unable to open Direct Link fallback:', openResult.reason);
          setViewSession(null);
          setAdLoading(false);
          setAdStarted(false);
          setAdRetryStatus(null);
          setAdFallbackActive(false);
          setAdDebugLine(
            buildDebugLine(effectiveSdkDebug, directLink, `failed (${openResult.reason})`)
          );
          setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        const fbStartRes = await fetch('/api/earnmoney/ad-session/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: state.userId,
            mode: 'view',
            slotId: currentSlotId,
            isTg: isTelegramUser,
            fallbackMode: 'direct_link',
          }),
        });
        const fbStartData = (await fbStartRes.json()) as Partial<AdSessionStartResponse> & {
          error?: string;
        };
        if (cancelled) return;

        if (!fbStartRes.ok || !fbStartData.sessionId || !fbStartData.adSessionToken) {
          console.error('[Monetag] Fallback session start failed:', fbStartData.error);
          setViewSession(null);
          setAdLoading(false);
          setAdStarted(false);
          setAdRetryStatus(null);
          setAdFallbackActive(false);
          setAdDebugLine(
            buildDebugLine(
              effectiveSdkDebug,
              directLink,
              `opened via ${openResult.method}, session start failed (${fbStartData.error || fbStartRes.status})`
            )
          );
          setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        const fbSession = {
          sessionId: fbStartData.sessionId,
          adSessionToken: fbStartData.adSessionToken,
        };

        const fbImpRes = await fetch('/api/earnmoney/ad-session/impression', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: state.userId,
            sessionId: fbSession.sessionId,
            adSessionToken: fbSession.adSessionToken,
            adLoaded: true,
            adImpression: true,
            sdkProvider: 'DirectLink',
          }),
        });
        const fbImpData = (await fbImpRes.json()) as { ok?: boolean; error?: string };
        if (cancelled) return;

        if (!fbImpRes.ok || !fbImpData.ok) {
          console.error('[Monetag] Fallback impression failed:', fbImpData.error);
          void cancelServerSession(fbSession);
          setViewSession(null);
          setAdLoading(false);
          setAdStarted(false);
          setAdRetryStatus(null);
          setAdFallbackActive(false);
          setAdDebugLine(
            buildDebugLine(
              effectiveSdkDebug,
              directLink,
              `opened via ${openResult.method}, impression failed (${fbImpData.error || fbImpRes.status})`
            )
          );
          setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        const fallbackSeconds = Math.max(5, Number(fbStartData.minWatchSeconds) || 5);
        adDeadlineRef.current = Date.now() + fallbackSeconds * 1000;
        setViewSession(fbSession);
        setAdFallbackActive(true);
        setAdSecondsLeft(fallbackSeconds);
        setAdSdkCompleted(true);
        setAdLoading(false);
        setAdRetryStatus(null);
        setAdLoadError(null);
        setAdDebugLine(null);
        setAdStarted(true);
      } catch (err) {
        console.error('[Monetag] Direct Link fallback failed:', err);
        if (cancelled) return;
        const errMsg = err instanceof Error ? err.message : String(err || 'unknown error');
        const statusPrefix = openResult?.opened
          ? `opened via ${openResult.method}, request error: `
          : 'failed: ';
        setViewSession(null);
        setAdLoading(false);
        setAdStarted(false);
        setAdRetryStatus(null);
        setAdFallbackActive(false);
        setAdDebugLine(
          buildDebugLine(effectiveSdkDebug, directLink, `${statusPrefix}${errMsg}`)
        );
        setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
      }
    };

    const runVerifiedAdFlow = async () => {
      try {
        // Step 1: Start signed SDK view session
        const startRes = await fetch('/api/earnmoney/ad-session/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: state.userId,
            mode: 'view',
            slotId: currentSlotId,
            isTg: isTelegramUser,
            fallbackMode: 'sdk',
          }),
        });
        const startData = (await startRes.json()) as Partial<AdSessionStartResponse> & {
          error?: string;
        };
        if (cancelled) return;

        if (!startRes.ok || !startData.sessionId || !startData.adSessionToken) {
          console.error('[Monetag] Ad session start failed, trying fallback:', startData.error);
          latestSdkDebug = {
            zoneId: parseMonetagConfig(config.monetagLink).zoneId || 'none',
            sdkFunc: parseMonetagConfig(config.monetagLink).sdkFunc || 'none',
            sdkExists: false,
            sdkTypeof: 'not-checked',
            sdkError: `Session start failed: ${startData.error || startRes.status}`,
          };
          await runDirectLinkFallback(null, latestSdkDebug);
          return;
        }

        startedSession = {
          sessionId: startData.sessionId,
          adSessionToken: startData.adSessionToken,
        };
        const minSeconds = Math.max(15, Number(startData.minWatchSeconds) || 15);
        setAdSecondsLeft(minSeconds);

        // Step 2: Call Monetag SDK (parsed dynamically from config.monetagLink), retry ONCE on failure/no-fill, then fall back to Direct Link
        let adLoadedConfirmed = false;

        await loadAndShowVerifiedAd({
          monetagLink: config.monetagLink,
          openDirectPopup: true,
          maxRetries: 1,
          isCancelled: () => cancelled,
          callbacks: {
            onAdRetry: (_attempt, _maxRetries, msg) => {
              if (cancelled) return;
              latestSdkDebug = {
                zoneId: parseMonetagConfig(config.monetagLink).zoneId || 'none',
                sdkFunc: parseMonetagConfig(config.monetagLink).sdkFunc || 'none',
                sdkExists:
                  typeof (window as unknown as Record<string, unknown>)[
                    parseMonetagConfig(config.monetagLink).sdkFunc || ''
                  ] === 'function',
                sdkTypeof:
                  typeof (window as unknown as Record<string, unknown>)[
                    parseMonetagConfig(config.monetagLink).sdkFunc || ''
                  ],
                sdkError: msg,
              };
              setAdRetryStatus('Retrying ad...');
            },
            onAdLoaded: () => {
              adLoadedConfirmed = true;
            },
            onAdImpression: (provider) => {
              if (cancelled || !startedSession || !adLoadedConfirmed) return;
              void (async () => {
                try {
                  const impRes = await fetch('/api/earnmoney/ad-session/impression', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      uid: state.userId,
                      sessionId: startedSession.sessionId,
                      adSessionToken: startedSession.adSessionToken,
                      adLoaded: true,
                      adImpression: true,
                      sdkProvider: provider,
                    }),
                  });
                  const impData = (await impRes.json()) as { ok?: boolean; error?: string };
                  if (cancelled) return;

                  if (!impRes.ok || !impData.ok) {
                    console.error('[Monetag] Impression failed:', impData.error);
                    await runDirectLinkFallback(startedSession, latestSdkDebug);
                    return;
                  }

                  adDeadlineRef.current = Date.now() + minSeconds * 1000;
                  setViewSession(startedSession);
                  setAdFallbackActive(false);
                  setAdLoading(false);
                  setAdRetryStatus(null);
                  setAdLoadError(null);
                  setAdDebugLine(null);
                  setAdStarted(true);
                } catch (err) {
                  console.error('[Monetag] Impression request error:', err);
                  if (!cancelled) {
                    await runDirectLinkFallback(startedSession, latestSdkDebug);
                  }
                }
              })();
            },
            onAdCompleted: () => {
              if (!cancelled) {
                setAdSdkCompleted(true);
              }
            },
            onAdRejectedAfterImpression: (msg, debug) => {
              if (cancelled || autoClaimedRef.current) return;
              console.error('[Monetag] Ad rejected after impression:', msg);
              if (debug) latestSdkDebug = debug;
              setAdStarted(false);
              setViewSession(null);
              setAdLoading(true);
              void runDirectLinkFallback(startedSession, debug || latestSdkDebug);
            },
            onAdFailedToLoad: (msg, debug) => {
              if (cancelled) return;
              console.error('[Monetag] SDK failed after retry, switching to Direct Link fallback:', msg);
              if (debug) latestSdkDebug = debug;
              void runDirectLinkFallback(startedSession, debug || latestSdkDebug);
            },
          },
        });
      } catch (err) {
        console.error('[Monetag] runVerifiedAdFlow error:', err);
        if (cancelled) return;
        const parsed = parseMonetagConfig(config.monetagLink);
        const fnName = parsed.sdkFunc || 'none';
        const winType =
          typeof window !== 'undefined' && fnName !== 'none'
            ? typeof (window as unknown as Record<string, unknown>)[fnName]
            : 'undefined';
        latestSdkDebug = {
          zoneId: parsed.zoneId || 'none',
          sdkFunc: fnName,
          sdkExists: winType === 'function',
          sdkTypeof: winType,
          sdkError: err instanceof Error ? err.message : String(err || 'runVerifiedAdFlow error'),
        };
        await runDirectLinkFallback(startedSession, latestSdkDebug);
      }
    };

    void runVerifiedAdFlow();

    return () => {
      cancelled = true;
    };
  }, [
    activeModal,
    currentSlotId,
    adsSlotEmpty,
    viewClaimedForSlot,
    adRetryNonce,
    config.monetagLink,
    config.monetagDirectLink,
    state.userId,
    isTelegramUser,
    cancelServerSession,
  ]);

  useEffect(() => {
    if (activeModal !== 'ad_watch') {
      setSupportSent(false);
      setSupportMsg('');
    }
    if (activeModal !== 'add_task') {
      setTaskError('');
    }
  }, [activeModal]);

  // Wall-clock countdown so Direct Link 5s stay and SDK countdown track real elapsed time accurately
  const isCountingDown =
    activeModal === 'ad_watch' && adStarted && !adLoadError && adSecondsLeft > 0;

  useEffect(() => {
    if (!isCountingDown) return;

    const syncRemaining = () => {
      if (adDeadlineRef.current) {
        const remaining = Math.max(0, Math.ceil((adDeadlineRef.current - Date.now()) / 1000));
        setAdSecondsLeft(remaining);
      } else {
        setAdSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
      }
    };

    const timer = window.setInterval(syncRemaining, 250);
    const deadlineMs = adDeadlineRef.current
      ? Math.max(50, adDeadlineRef.current - Date.now() + 60)
      : 5060;
    const exactTimeout = window.setTimeout(syncRemaining, deadlineMs);

    window.addEventListener('visibilitychange', syncRemaining);
    window.addEventListener('focus', syncRemaining);
    window.addEventListener('pageshow', syncRemaining);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(exactTimeout);
      window.removeEventListener('visibilitychange', syncRemaining);
      window.removeEventListener('focus', syncRemaining);
      window.removeEventListener('pageshow', syncRemaining);
    };
  }, [isCountingDown]);

  // Complete the slot automatically when verified ad view / 5s Direct Link stay completes
  useEffect(() => {
    if (
      activeModal !== 'ad_watch' ||
      !adStarted ||
      !adSdkCompleted ||
      adSecondsLeft > 0 ||
      adLoadError ||
      viewClaimedForSlot ||
      !viewSession ||
      autoClaimedRef.current
    ) {
      return;
    }
    autoClaimedRef.current = true;
    onClaimAdSlot('view', currentSlotId, viewSession);
  }, [
    activeModal,
    adStarted,
    adSdkCompleted,
    adSecondsLeft,
    adLoadError,
    viewClaimedForSlot,
    viewSession,
    currentSlotId,
    onClaimAdSlot,
  ]);

  // For normal SDK ads, cancel if user hides/leaves before countdown completes.
  // For Direct Link fallback, the user intentionally visits the opened Direct Link for 5s, so keep running!
  useEffect(() => {
    if (
      activeModal !== 'ad_watch' ||
      !adStarted ||
      adFallbackActive ||
      adSecondsLeft <= 0 ||
      adLoadError
    ) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void cancelServerSession(activeSessionRef.current);
        setAdStarted(false);
        setViewSession(null);
        setAdLoadError('Ad closed or hidden early. Watch full ad to earn.');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeModal, adStarted, adFallbackActive, adSecondsLeft, adLoadError, cancelServerSession]);

  if (!activeModal) return null;

  const handleCloseModal = () => {
    if (activeModal === 'ad_watch' && adStarted && adSecondsLeft > 0 && viewSession) {
      void cancelServerSession(viewSession);
      onNotify('Ad closed early. Reward cancelled.');
    }
    onClose();
  };

  const handleCreateTask = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = taskTitle.trim();
    const parsedReward = Number.parseFloat(taskReward);
    const cleanUrl = taskUrl.trim();

    if (cleanTitle.length < 3) {
      setTaskError('Task title must be at least 3 characters.');
      return;
    }
    if (!Number.isFinite(parsedReward) || parsedReward <= 0 || parsedReward > 50) {
      setTaskError('Enter a valid USDT reward between 0.01 and 50.00.');
      return;
    }
    if (!/^https?:\/\//i.test(cleanUrl)) {
      setTaskError('Enter a valid link starting with https:// or http://.');
      return;
    }

    onAddTask({
      title: cleanTitle,
      badge: 'Community',
      rewardUsdt: parsedReward,
      url: cleanUrl,
    });
    setTaskTitle('');
    setTaskReward('0.10');
    setTaskUrl('https://t.me/');
    onClose();
  };

  const handleSupportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!supportMsg.trim()) return;
    setSupportSent(true);
    setSupportMsg('');
    onNotify('Support ticket received. Team replies within 2 hours.');
  };

  const slots = Array.from({ length: dailyTotal }, (_, idx) => idx + 1);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="mf-card-3d relative max-h-[88vh] w-full max-w-md overflow-y-auto p-5">
        <button
          type="button"
          onClick={handleCloseModal}
          aria-label="Close modal"
          className="mf-btn-3d absolute right-4 top-4 flex h-9 w-9 items-center justify-center !rounded-full text-slate-600"
        >
          <X className="h-4 w-4" />
        </button>

        {/* 1. AD WATCH MODAL */}
        {activeModal === 'ad_watch' && (
          <div className="space-y-4 pt-1">
            <div className="flex items-center gap-3 pr-10">
              <span className="mf-icon-circle flex h-11 w-11 shrink-0 items-center justify-center">
                <PlayCircle className="h-6 w-6" />
              </span>
              <div>
                <h3 className="font-display text-lg font-extrabold text-[#111827]">
                  Premium Ad Slot #{currentSlotId}
                </h3>
                <p className="text-xs font-medium text-slate-500">
                  Reward: +{config.perAdViewReward.toFixed(4)} USDT per full ad view
                </p>
              </div>
            </div>

            {adsSlotEmpty ? (
              <div className="rounded-2xl bg-red-50 p-5 text-center">
                <p className="font-display text-base font-extrabold text-red-700">
                  Premium Ads Slot Empty
                </p>
                <p className="mt-1 text-xs text-red-600">
                  Ads budget is currently empty. Please check back later.
                </p>
              </div>
            ) : adLoadError ? (
              <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center">
                <AlertTriangle className="mx-auto h-10 w-10 text-amber-600" />
                <p className="font-display text-base font-extrabold text-amber-900">
                  {adLoadError}
                </p>
                {adDebugLine && (
                  <p className="break-words text-[10px] leading-snug font-mono text-slate-500">
                    {adDebugLine}
                  </p>
                )}
                <p className="text-xs text-amber-700">
                  Tap below to check for another available sponsored ad slot.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    fallbackAttemptedRef.current = false;
                    setAdRetryStatus(null);
                    setAdDebugLine(null);
                    setAdRetryNonce((n) => n + 1);
                  }}
                  className="mf-btn-outline-3d inline-flex min-h-[42px] items-center justify-center gap-2 px-4 py-2 text-xs font-extrabold text-amber-900"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Try Again</span>
                </button>
              </div>
            ) : (
              <>
                <div className="rounded-2xl bg-[#F6F8FA] p-5 text-center">
                  {adLoading ? (
                    <>
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        {adRetryStatus || 'Loading Ad... Please wait'}
                      </p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#00944A]">
                        Verifying Ad Load...
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Preparing your sponsored ad view.
                      </p>
                    </>
                  ) : !viewClaimedForSlot && adSecondsLeft > 0 ? (
                    <>
                      <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        {adFallbackActive ? 'Sponsored Offer Opened' : 'Verifying Sponsored Ad'}
                      </p>
                      <p className="mt-2 font-display text-4xl font-extrabold text-[#00944A] tabular-nums">
                        {adSecondsLeft}s
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {adFallbackActive
                          ? 'Stay 5 seconds on the opened ad page to complete this slot.'
                          : 'Keep this window open until the timer finishes to earn your reward.'}
                      </p>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="mx-auto h-10 w-10 text-[#00944A]" />
                      <p className="mt-2 font-display text-base font-extrabold text-[#111827]">
                        Ad Verification Complete!
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        +{config.perAdViewReward.toFixed(4)} USDT view reward credited to your balance.
                      </p>
                    </>
                  )}
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    disabled={
                      adLoading ||
                      Boolean(adLoadError) ||
                      (!viewClaimedForSlot && (!adStarted || adSecondsLeft > 0 || !viewSession)) ||
                      viewClaimedForSlot
                    }
                    onClick={() => {
                      if (!viewSession) return;
                      if (!autoClaimedRef.current) {
                        autoClaimedRef.current = true;
                        onClaimAdSlot('view', currentSlotId, viewSession);
                      }
                      onClose();
                    }}
                    className="mf-btn-green-3d flex min-h-[48px] w-full items-center justify-center gap-2 px-4 py-3 text-sm font-extrabold disabled:opacity-60"
                  >
                    <span>
                      {adLoading
                        ? 'Waiting for Ad to Load...'
                        : !viewClaimedForSlot && adSecondsLeft > 0
                          ? `Please watch ad... ${adSecondsLeft}s`
                          : viewClaimedForSlot
                            ? 'View Reward Claimed ✅'
                            : `Claim +${config.perAdViewReward.toFixed(4)} USDT`}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* 2. DAILY SLOTS MODAL */}
        {activeModal === 'slots_list' && (
          <div className="space-y-4 pt-1">
            <div className="pr-10">
              <h3 className="font-display text-lg font-extrabold text-[#111827]">
                {dailyTotal} Daily Ad Slots
              </h3>
              <p className="text-xs font-medium text-slate-500">
                Completed {state.dailyAdsCompleted}/{dailyTotal} &middot; Ceiling $
                {dailyCeiling.toFixed(4)} USDT &middot; Slot Price $
                {config.adsSlotPriceForAdvertiser.toFixed(2)} USDT
              </p>
            </div>

            <div className="grid max-h-[340px] grid-cols-4 gap-2 overflow-y-auto pr-1">
              {slots.map((slotNum) => {
                const slotClaim = state.adSlotClaims?.[String(slotNum)];
                const isDone = Boolean(slotClaim?.view_reward_claimed) || slotNum <= state.dailyAdsCompleted;
                const isNext = !isDone && slotNum === state.nextSlotNumber;
                const clickable = !adsSlotEmpty && isNext;

                return (
                  <button
                    key={slotNum}
                    type="button"
                    disabled={!clickable}
                    onClick={() => {
                      if (!clickable) return;
                      if (onSelectAdSlot) {
                        onSelectAdSlot(slotNum);
                      } else {
                        onOpenModal('ad_watch');
                      }
                    }}
                    className={`flex flex-col items-center justify-center rounded-2xl px-2 py-2.5 text-center transition-all ${
                      isNext
                        ? 'mf-btn-green-3d'
                        : isDone
                          ? 'bg-emerald-50 text-[#00944A] border border-emerald-200'
                          : 'bg-[#F6F8FA] text-slate-400 border border-slate-200/80'
                    }`}
                  >
                    <span className="text-[11px] font-extrabold tabular-nums">
                      #{slotNum}
                    </span>
                    <span className="mt-0.5 flex items-center gap-0.5 text-[9px] font-bold">
                      {isDone ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Done</span>
                        </>
                      ) : isNext ? (
                        <span>Start</span>
                      ) : (
                        <>
                          <Lock className="h-2.5 w-2.5" />
                          <span>Wait</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. CUSTOMER SERVICE MODAL */}
        {activeModal === 'customer_service' && (
          <div className="space-y-4 pt-1">
            <div className="flex items-center gap-3 pr-10">
              <span className="mf-icon-circle flex h-11 w-11 shrink-0 items-center justify-center">
                <Headphones className="h-5 w-5" />
              </span>
              <div>
                <h3 className="font-display text-lg font-extrabold text-[#111827]">
                  Customer Service
                </h3>
                <p className="text-xs font-medium text-slate-500">
                  24/7 Telegram Help Desk &amp; Payout Support
                </p>
              </div>
            </div>

            <a
              href={supportUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                if (openExternalTelegramLink(supportUrl)) {
                  e.preventDefault();
                }
              }}
              className="mf-btn-outline-3d flex min-h-[46px] w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-extrabold"
            >
              <Send className="h-4 w-4" />
              <span>Open Official Telegram Support ({config.supportUsername})</span>
            </a>

            <form onSubmit={handleSupportSubmit} className="space-y-3 border-t border-slate-200 pt-3">
              <label
                htmlFor="support-message"
                className="block text-xs font-bold text-slate-600"
              >
                Send a Quick Message
              </label>
              <textarea
                id="support-message"
                rows={3}
                placeholder="Describe your question or withdrawal ID..."
                value={supportMsg}
                onChange={(e) => {
                  setSupportMsg(e.target.value);
                  setSupportSent(false);
                }}
                className="w-full rounded-2xl border border-slate-200 bg-[#F8FAFC] p-3 text-xs font-medium text-[#111827] outline-none focus:border-[#00944A]"
              />
              {supportSent && (
                <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-[#00944A]">
                  Message sent! Our support team will reply shortly.
                </p>
              )}
              <button
                type="submit"
                className="mf-btn-green-3d flex min-h-[44px] w-full items-center justify-center px-4 py-2.5 text-xs font-extrabold"
              >
                Submit Support Ticket
              </button>
            </form>
          </div>
        )}

        {/* 5. HOW TO USE MODAL */}
        {activeModal === 'how_to_use' && (
          <div className="space-y-4 pt-1">
            <div className="flex items-center gap-3 pr-10">
              <span className="mf-icon-circle flex h-11 w-11 shrink-0 items-center justify-center">
                <BookOpen className="h-5 w-5" />
              </span>
              <div>
                <h3 className="font-display text-lg font-extrabold text-[#111827]">
                  How to Use Bot?
                </h3>
                <p className="text-xs font-medium text-slate-500">
                  Earn USDT BEP20 in 4 simple steps
                </p>
              </div>
            </div>

            <div className="space-y-2.5">
              {[
                {
                  step: '01',
                  title: 'Watch Daily Ad Slots',
                  desc: `Complete up to ${dailyTotal} sponsored video ad slots daily to earn +${config.perAdViewReward.toFixed(4)} USDT per view.`,
                },
                {
                  step: '02',
                  title: 'Finish Bonus Tasks',
                  desc: 'Open the Task Center and verify daily partner tasks for USDT rewards.',
                },
                {
                  step: '03',
                  title: 'Invite Friends via Refer',
                  desc: `Share your personal referral link to earn +${config.referBonusAmount.toFixed(2)} USDT referral bonus rewards.`,
                },
                {
                  step: '04',
                  title: 'Withdraw to BEP20 (BSC)',
                  desc: `Once your balance reaches ${config.minWithdrawAmount.toFixed(2)} USDT and rules are met, submit your BEP20 wallet address.`,
                },
              ].map((row) => (
                <div
                  key={row.step}
                  className="flex items-start gap-3 rounded-2xl bg-[#F6F8FA] p-3.5"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#00944A] font-mono text-xs font-extrabold text-white">
                    {row.step}
                  </span>
                  <div>
                    <p className="text-xs font-extrabold text-[#111827]">{row.title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                      {row.desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 6. ADD TASK MODAL */}
        {activeModal === 'add_task' && (
          <div className="space-y-4 pt-1">
            <div className="pr-10">
              <h3 className="font-display text-lg font-extrabold text-[#111827]">
                Add Your Task
              </h3>
              <p className="text-xs font-medium text-slate-500">
                Publish a new task to the {config.botName} Task Center.
              </p>
            </div>

            <form onSubmit={handleCreateTask} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Task Title
                </label>
                <input
                  type="text"
                  placeholder="e.g., Join Partner Channel"
                  value={taskTitle}
                  onChange={(e) => {
                    setTaskTitle(e.target.value);
                    setTaskError('');
                  }}
                  className="min-h-[44px] w-full rounded-2xl border border-slate-200 bg-[#F8FAFC] px-3.5 text-xs font-semibold text-[#111827] outline-none focus:border-[#00944A]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Reward (USDT)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={taskReward}
                  onChange={(e) => {
                    setTaskReward(e.target.value);
                    setTaskError('');
                  }}
                  className="min-h-[44px] w-full rounded-2xl border border-slate-200 bg-[#F8FAFC] px-3.5 font-mono text-xs font-bold text-[#111827] outline-none focus:border-[#00944A]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-slate-600">
                  Target URL
                </label>
                <input
                  type="url"
                  placeholder="https://t.me/yourchannel"
                  value={taskUrl}
                  onChange={(e) => {
                    setTaskUrl(e.target.value);
                    setTaskError('');
                  }}
                  className="min-h-[44px] w-full rounded-2xl border border-slate-200 bg-[#F8FAFC] px-3.5 font-mono text-xs font-semibold text-[#111827] outline-none focus:border-[#00944A]"
                />
              </div>

              {taskError && (
                <p className="rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-600">
                  {taskError}
                </p>
              )}

              <button
                type="submit"
                className="mf-btn-green-3d flex min-h-[46px] w-full items-center justify-center px-4 py-2.5 text-sm font-extrabold"
              >
                Publish Task
              </button>
            </form>
          </div>
        )}

        {/* 7. MENU MODAL */}
        {activeModal === 'menu' && (
          <div className="space-y-4 pt-1">
            <div className="pr-10">
              <h3 className="font-display text-lg font-extrabold text-[#111827]">
                {config.botName} Menu
              </h3>
              <p className="text-xs font-medium text-slate-500">
                USDT BEP20 &middot; 1 USDT = $1.00 USD
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {[
                { label: 'Home', icon: <Home className="h-4 w-4" />, action: () => onNavigateTab('home') },
                { label: 'Task Center', icon: <ClipboardList className="h-4 w-4" />, action: () => onNavigateTab('tasks') },
                { label: 'Refer & Earn', icon: <Users className="h-4 w-4" />, action: () => onNavigateTab('refer') },
                { label: 'Withdraw', icon: <Wallet className="h-4 w-4" />, action: () => onNavigateTab('withdraw') },
              ].map((entry) => (
                <button
                  key={entry.label}
                  type="button"
                  onClick={() => {
                    onClose();
                    entry.action();
                  }}
                  className="mf-btn-3d flex min-h-[54px] items-center gap-2.5 px-3.5 py-2.5 text-left"
                >
                  <span className="mf-icon-circle flex h-8 w-8 shrink-0 items-center justify-center">
                    {entry.icon}
                  </span>
                  <span className="text-xs font-extrabold text-[#111827]">{entry.label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onOpenModal('how_to_use')}
              className="mf-btn-3d flex min-h-[50px] w-full items-center justify-center gap-2.5 px-4 py-2.5 text-xs font-extrabold text-[#111827]"
            >
              <BookOpen className="h-4 w-4 text-[#00944A]" />
              <span>How to Use</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenModal('customer_service')}
              className="mf-btn-green-3d flex min-h-[46px] w-full items-center justify-center gap-2 px-4 py-2.5 text-xs font-extrabold"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Contact Customer Service</span>
            </button>
          </div>
        )}

        {/* 8. BALANCE INFO MODAL */}
        {activeModal === 'balance_info' && (
          <div className="space-y-4 pt-1">
            <div className="flex items-center gap-3 pr-10">
              <span className="mf-icon-circle flex h-11 w-11 shrink-0 items-center justify-center">
                <Wallet className="h-5 w-5" />
              </span>
              <div>
                <h3 className="font-display text-lg font-extrabold text-[#111827]">
                  USDT BEP20 Wallet
                </h3>
                <p className="text-xs font-medium text-slate-500">1 USDT = $1.00 USD</p>
              </div>
            </div>

            <div className="space-y-2 rounded-2xl bg-[#F6F8FA] p-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-500">Total Balance</span>
                <span className="font-mono font-extrabold text-[#111827] tabular-nums">
                  {state.totalBalance.toFixed(2)} USDT
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-500">Refer Balance</span>
                <span className="font-mono font-extrabold text-[#111827] tabular-nums">
                  {state.referBalance.toFixed(2)} USDT
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-500">Total Income</span>
                <span className="font-mono font-extrabold text-[#00944A] tabular-nums">
                  {state.totalIncome.toFixed(2)} USDT
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-500">Total Withdraw</span>
                <span className="font-mono font-extrabold text-[#111827] tabular-nums">
                  {state.totalWithdraw.toFixed(2)} USDT
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigateTab('withdraw');
              }}
              className="mf-btn-green-3d flex min-h-[46px] w-full items-center justify-center px-4 py-2.5 text-sm font-extrabold"
            >
              Withdraw USDT (BEP20)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
