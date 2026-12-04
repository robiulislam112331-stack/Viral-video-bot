import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Clock,
  Headphones,
  Home,
  Loader2,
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
  AD_COOLDOWN_SECONDS,
  getAdCooldownRemainingSeconds,
  invokeMonetagRewardedAd,
  isMonetagAdInFlight,
  NO_AD_AVAILABLE_MESSAGE,
  startAdCooldown,
} from '../../utils/adVerification';
import { openExternalTelegramLink } from '../../utils/telegram';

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
  ) => Promise<boolean> | void;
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

  const [adLoading, setAdLoading] = useState(false);
  const [adLoadError, setAdLoadError] = useState<string | null>(null);
  const [adCompleted, setAdCompleted] = useState(false);
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(() =>
    getAdCooldownRemainingSeconds()
  );

  const clickLockRef = useRef(false);
  const activeRunIdRef = useRef(0);
  const pendingSessionRef = useRef<{ sessionId: string; adSessionToken: string } | null>(null);
  const onClaimAdSlotRef = useRef(onClaimAdSlot);
  onClaimAdSlotRef.current = onClaimAdSlot;
  const userIdRef = useRef(state.userId);
  userIdRef.current = state.userId;
  const isTelegramUserRef = useRef(isTelegramUser);
  isTelegramUserRef.current = isTelegramUser;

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
            uid: userIdRef.current,
            sessionId: session.sessionId,
            adSessionToken: session.adSessionToken,
          }),
        });
      } catch {
        // ignore cancel transport errors
      }
    },
    []
  );

  // Sync cooldown countdown ticker every second while cooldown is active
  useEffect(() => {
    if (activeModal !== 'ad_watch') return;
    const syncRemaining = () => {
      const secs = getAdCooldownRemainingSeconds();
      setCooldownRemaining(secs);
      return secs;
    };
    syncRemaining();

    const intervalId = window.setInterval(() => {
      syncRemaining();
    }, 500);
    return () => window.clearInterval(intervalId);
  }, [activeModal, adLoadError]);

  // Reset modal-local state when modal closes or target slot switches
  useEffect(() => {
    if (activeModal !== 'ad_watch') {
      activeRunIdRef.current += 1;
      clickLockRef.current = false;
      setAdLoading(false);
      setAdLoadError(null);
      setAdCompleted(false);
      if (pendingSessionRef.current) {
        void cancelServerSession(pendingSessionRef.current);
        pendingSessionRef.current = null;
      }
      return;
    }

    const remaining = getAdCooldownRemainingSeconds();
    setCooldownRemaining(remaining);
    if (viewClaimedForSlot) {
      setAdLoading(false);
      setAdLoadError(null);
      setAdCompleted(true);
    } else if (!adLoading && !isMonetagAdInFlight()) {
      setAdCompleted(false);
      if (remaining > 0) {
        setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
      } else {
        setAdLoadError(null);
      }
    }
  }, [activeModal, currentSlotId, viewClaimedForSlot, adLoading, cancelServerSession]);

  const handleWatchAdClick = useCallback(() => {
    if (
      clickLockRef.current ||
      adLoading ||
      isMonetagAdInFlight() ||
      adsSlotEmpty ||
      viewClaimedForSlot
    ) {
      return;
    }

    const activeCooldown = getAdCooldownRemainingSeconds();
    if (activeCooldown > 0) {
      setCooldownRemaining(activeCooldown);
      setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
      return;
    }

    clickLockRef.current = true;
    const runId = ++activeRunIdRef.current;
    const slotForAttempt = currentSlotId;
    const uid = userIdRef.current;

    pendingSessionRef.current = null;
    setAdLoading(true);
    setAdLoadError(null);
    setAdCompleted(false);

    // Prepare server-side verification session
    const sessionStartPromise = fetch('/api/earnmoney/ad-session/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid,
        mode: 'view',
        slotId: slotForAttempt,
        isTg: isTelegramUserRef.current,
      }),
    }).then(async (res) => {
      const data = (await res.json()) as Partial<AdSessionStartResponse> & { error?: string };
      if (!res.ok || !data.sessionId || !data.adSessionToken) {
        throw new Error(data.error || 'Unable to start ad verification session.');
      }
      const sess = { sessionId: data.sessionId, adSessionToken: data.adSessionToken };
      if (activeRunIdRef.current === runId) {
        pendingSessionRef.current = sess;
      }
      return sess;
    });

    // Call show_12421207() strictly once per click and credit reward ONLY inside .then()
    invokeMonetagRewardedAd()
      .then(async () => {
        if (activeRunIdRef.current !== runId) {
          void sessionStartPromise.then((sess) => cancelServerSession(sess)).catch(() => undefined);
          return;
        }

        const sess = await sessionStartPromise;
        if (activeRunIdRef.current !== runId) {
          void cancelServerSession(sess);
          return;
        }

        const impRes = await fetch('/api/earnmoney/ad-session/impression', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid,
            sessionId: sess.sessionId,
            adSessionToken: sess.adSessionToken,
            adLoaded: true,
            adImpression: true,
            sdkProvider: 'Monetag_12421207',
          }),
        });
        const impData = (await impRes.json()) as { ok?: boolean; error?: string };
        if (activeRunIdRef.current !== runId) {
          void cancelServerSession(sess);
          return;
        }
        if (!impRes.ok || !impData.ok) {
          void cancelServerSession(sess);
          startAdCooldown(AD_COOLDOWN_SECONDS);
          setCooldownRemaining(getAdCooldownRemainingSeconds());
          setAdLoading(false);
          setAdCompleted(false);
          setAdLoadError(impData.error || NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        pendingSessionRef.current = null;
        const credited = await onClaimAdSlotRef.current('view', slotForAttempt, sess);
        if (activeRunIdRef.current !== runId) return;

        if (credited === false) {
          startAdCooldown(AD_COOLDOWN_SECONDS);
          setCooldownRemaining(getAdCooldownRemainingSeconds());
          setAdLoading(false);
          setAdCompleted(false);
          setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        setAdLoading(false);
        setAdLoadError(null);
        setCooldownRemaining(0);
        setAdCompleted(true);
      })
      .catch((err) => {
        console.error('[Monetag] show_12421207() rejected or failed:', err);
        void sessionStartPromise
          .then((sess) => cancelServerSession(sess))
          .catch(() => undefined);
        if (activeRunIdRef.current !== runId) return;

        pendingSessionRef.current = null;
        if (getAdCooldownRemainingSeconds() <= 0) {
          startAdCooldown(AD_COOLDOWN_SECONDS);
        }
        setCooldownRemaining(Math.max(1, getAdCooldownRemainingSeconds()));
        setAdLoading(false);
        setAdCompleted(false);
        setAdLoadError(NO_AD_AVAILABLE_MESSAGE);
      })
      .finally(() => {
        clickLockRef.current = false;
      });
  }, [adLoading, adsSlotEmpty, cancelServerSession, currentSlotId, viewClaimedForSlot]);

  useEffect(() => {
    if (activeModal !== 'ad_watch') {
      setSupportSent(false);
      setSupportMsg('');
    }
    if (activeModal !== 'add_task') {
      setTaskError('');
    }
  }, [activeModal]);

  if (!activeModal) return null;

  const handleCloseModal = () => {
    if (activeModal === 'ad_watch' && adLoading && pendingSessionRef.current) {
      activeRunIdRef.current += 1;
      void cancelServerSession(pendingSessionRef.current);
      pendingSessionRef.current = null;
      onNotify('Ad cancelled before completion.');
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
  const isSlotFinished = viewClaimedForSlot || adCompleted;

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
            ) : isSlotFinished ? (
              <div className="space-y-3">
                <div className="rounded-2xl bg-[#F6F8FA] p-5 text-center">
                  <CheckCircle2 className="mx-auto h-10 w-10 text-[#00944A]" />
                  <p className="mt-2 font-display text-base font-extrabold text-[#111827]">
                    Ad Verification Complete!
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    +{config.perAdViewReward.toFixed(4)} USDT view reward credited to your balance.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="mf-btn-green-3d flex min-h-[48px] w-full items-center justify-center gap-2 px-4 py-3 text-sm font-extrabold"
                >
                  <span>Done — Reward Claimed ✅</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3.5">
                {/* Clear 3-Step Instructions */}
                <div className="rounded-2xl border border-[#00944A]/20 bg-emerald-50/70 p-4 text-left">
                  <p className="font-display text-xs font-extrabold uppercase tracking-wide text-[#00944A]">
                    Important Instructions to Earn Reward
                  </p>
                  <ol className="mt-2 space-y-1.5 text-xs font-semibold text-[#111827]">
                    <li className="flex items-start gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#00944A] text-[10px] font-extrabold text-white">
                        1
                      </span>
                      <span className="pt-0.5">Step 1: Click on the ad image</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#00944A] text-[10px] font-extrabold text-white">
                        2
                      </span>
                      <span className="pt-0.5">Step 2: Wait for timer to finish</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#00944A] text-[10px] font-extrabold text-white">
                        3
                      </span>
                      <span className="pt-0.5">Step 3: Click Continue</span>
                    </li>
                  </ol>
                </div>

                {adLoading ? (
                  <div className="rounded-2xl bg-[#F6F8FA] p-5 text-center">
                    <Loader2 className="mx-auto h-10 w-10 animate-spin text-[#00944A]" />
                    <p className="mt-2 font-display text-lg font-extrabold text-[#111827]">
                      Loading Ad... Please wait
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Follow Steps 1–3 above inside the ad so Monetag verifies +{config.perAdViewReward.toFixed(4)} USDT.
                    </p>
                  </div>
                ) : adLoadError ? (
                  <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-center">
                    <AlertTriangle className="mx-auto h-10 w-10 text-amber-600" />
                    <p className="font-display text-base font-extrabold text-amber-900">
                      {adLoadError}
                    </p>
                    {cooldownRemaining > 0 ? (
                      <div className="space-y-2">
                        <div className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-amber-100/80 px-4 py-2 text-xs font-extrabold text-amber-900 tabular-nums">
                          <Clock className="h-4 w-4 text-amber-700" />
                          <span>Please wait {cooldownRemaining}s before retrying</span>
                        </div>
                        <p className="text-[11px] font-medium text-amber-700">
                          30-second cooldown active to prevent ad spam.
                        </p>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={handleWatchAdClick}
                        className="mf-btn-outline-3d inline-flex min-h-[44px] items-center justify-center gap-2 px-5 py-2.5 text-xs font-extrabold text-amber-900"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Watch Ad Again</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {cooldownRemaining > 0 ? (
                      <button
                        type="button"
                        disabled
                        className="flex min-h-[48px] w-full cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-extrabold text-amber-800 tabular-nums"
                      >
                        <Clock className="h-4 w-4" />
                        <span>Ad Cooldown: Wait {cooldownRemaining}s</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={adLoading || isMonetagAdInFlight()}
                        onClick={handleWatchAdClick}
                        className="mf-btn-green-3d flex min-h-[48px] w-full items-center justify-center gap-2 px-4 py-3 text-sm font-extrabold disabled:opacity-60"
                      >
                        <PlayCircle className="h-5 w-5" />
                        <span>
                          {adLoading || isMonetagAdInFlight()
                            ? 'Ad In Progress... Please Wait'
                            : `Watch Ad (+${config.perAdViewReward.toFixed(4)} USDT)`}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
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
