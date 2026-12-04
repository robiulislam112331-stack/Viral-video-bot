import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ShieldAlert, Wrench } from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { BottomNav } from './components/earnmoney/BottomNav';
import { ForceJoinGate } from './components/earnmoney/ForceJoinGate';
import { HomeInterstitialAd } from './components/earnmoney/HomeInterstitialAd';
import { HomeView } from './components/earnmoney/HomeView';
import { Modals } from './components/earnmoney/Modals';
import { ReferView } from './components/earnmoney/ReferView';
import { TasksView } from './components/earnmoney/TasksView';
import { TopHeader } from './components/earnmoney/TopHeader';
import { WithdrawView } from './components/earnmoney/WithdrawView';
import {
  buildSupportTelegramUrl,
  createInitialEarnMoneyState,
  DEFAULT_EARNMONEY_CONFIG,
  formatReferralLink,
  isReferActivationComplete,
  isTaskCompletedForUser,
} from './data/defaultEarnMoneyState';
import {
  activateReferInFirestore,
  addCustomTaskInFirestore,
  claimAdSlotInFirestore,
  completeTaskInFirestore,
  ensureUserDocInFirestore,
  fetchAppConfigFromServer,
  fetchMonetagDirectLink,
  markChannelJoinedInFirestore,
  submitWithdrawInFirestore,
  subscribeToAppConfig,
  subscribeToUserDoc,
} from './lib/firestoreStore';
import type {
  BonusTaskItem,
  EarnMoneyConfig,
  EarnMoneyState,
  EarnMoneyTab,
  ModalType,
} from './types/earnMoney';
import { NO_AD_AVAILABLE_MESSAGE } from './utils/adVerification';
import {
  type AdLaunchAttempt,
  getMonetagDirectUrl,
  initTelegramWebApp,
  openDirectLinkUrlDetailed,
  openExternalTelegramLink,
} from './utils/telegram';

function getLocalUserStateKey(uid: string): string {
  return `earnmoney_user_state_${uid}`;
}

function loadLocalUserState(
  uid: string,
  name: string,
  avatarUrl: string,
  config: EarnMoneyConfig
): EarnMoneyState {
  const base = createInitialEarnMoneyState(uid, name, avatarUrl, config);
  if (typeof window === 'undefined') return base;
  try {
    const raw = window.localStorage.getItem(getLocalUserStateKey(uid));
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<EarnMoneyState>;
    if (!parsed || typeof parsed !== 'object') return base;
    const today = new Date().toISOString().slice(0, 10);
    const isNewDay = parsed.lastResetDate !== today;
    const balance =
      typeof parsed.balance === 'number' && parsed.balance >= 0
        ? parsed.balance
        : typeof parsed.totalBalance === 'number' && parsed.totalBalance >= 0
          ? parsed.totalBalance
          : base.totalBalance;
    const totalIncome =
      typeof parsed.totalIncome === 'number' && parsed.totalIncome >= 0 ? parsed.totalIncome : base.totalIncome;
    const referBalance =
      typeof parsed.referBalance === 'number' && parsed.referBalance >= 0
        ? parsed.referBalance
        : base.referBalance;
    const totalWithdraw =
      typeof parsed.totalWithdraw === 'number' && parsed.totalWithdraw >= 0
        ? parsed.totalWithdraw
        : base.totalWithdraw;
    const dailyAdsCompleted = isNewDay
      ? 0
      : typeof parsed.dailyAdsCompleted === 'number' && parsed.dailyAdsCompleted >= 0
        ? parsed.dailyAdsCompleted
        : 0;
    return {
      ...base,
      ...parsed,
      userId: uid,
      userName: name || parsed.userName || base.userName,
      userAvatar: avatarUrl || parsed.userAvatar || base.userAvatar,
      balance,
      totalBalance: balance,
      totalIncome,
      referBalance,
      totalWithdraw,
      dailyAdsCompleted,
      dailyAdCount: dailyAdsCompleted,
      adSlotClaims: isNewDay ? {} : parsed.adSlotClaims || {},
      lastResetDate: today,
    };
  } catch {
    return base;
  }
}

function saveLocalUserState(state: EarnMoneyState): void {
  if (typeof window === 'undefined' || !state.userId) return;
  try {
    window.localStorage.setItem(getLocalUserStateKey(state.userId), JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

const EarnMoneyApp: React.FC = () => {
  const [tgUser] = useState(() => initTelegramWebApp());
  const [config, setConfig] = useState<EarnMoneyConfig>(DEFAULT_EARNMONEY_CONFIG);
  const [state, setState] = useState<EarnMoneyState>(() =>
    loadLocalUserState(tgUser.id, tgUser.name, tgUser.avatarUrl, DEFAULT_EARNMONEY_CONFIG)
  );
  const [enteredApp, setEnteredApp] = useState(false);

  const [activeTab, setActiveTab] = useState<EarnMoneyTab>('home');
  const [activeModal, setActiveModal] = useState<ModalType>(null);
  const [activeAdSlotId, setActiveAdSlotId] = useState<number>(1);
  const [adLaunchAttempt, setAdLaunchAttempt] = useState<AdLaunchAttempt | null>(null);
  const [showHomeInterstitial, setShowHomeInterstitial] = useState(false);
  const [homeAdTriggerCount, setHomeAdTriggerCount] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [scrollHistoryQueued, setScrollHistoryQueued] = useState(false);

  const historyRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const configRef = useRef<EarnMoneyConfig>(config);
  configRef.current = config;
  const userEnsuredRef = useRef(false);

  const isMaintenanceAdmin = Boolean(
    config.maintenanceAdminId?.trim() && tgUser.id === config.maintenanceAdminId.trim()
  );

  const notify = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 2800);
  };

  useEffect(() => {
    document.title = `${config.botName} — USDT BEP20 Mini App`;
  }, [config.botName]);

  // Server-forced Firestore settings, Ads Config, and Active Tasks listener (no cached settings)
  useEffect(() => {
    let active = true;
    let latestDirectLink = '';

    const applyServerConfig = (nextConfig: EarnMoneyConfig, fallbackDirectLink: string) => {
      if (!active) return;
      const resolvedDirect =
        getMonetagDirectUrl(nextConfig.monetagDirectLink) ||
        getMonetagDirectUrl(nextConfig.monetagLink) ||
        getMonetagDirectUrl(fallbackDirectLink) ||
        '';
      setConfig({
        ...nextConfig,
        monetagLink: resolvedDirect,
        monetagDirectLink: resolvedDirect,
      });
    };

    const forceReloadFromServer = async () => {
      try {
        const [directLink, serverCfg] = await Promise.all([
          fetchMonetagDirectLink(),
          fetchAppConfigFromServer(false),
        ]);
        latestDirectLink = directLink;
        applyServerConfig(serverCfg, directLink);
      } catch (err) {
        console.warn('[AppConfig] Server refresh failed:', err);
      }
    };

    void forceReloadFromServer();

    const unsubConfig = subscribeToAppConfig(false, (nextConfig) => {
      applyServerConfig(nextConfig, latestDirectLink);
    });

    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void forceReloadFromServer();
      }
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('pageshow', handleResume);

    return () => {
      active = false;
      unsubConfig();
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('pageshow', handleResume);
    };
  }, []);

  // Persist user balance & state snapshot in localStorage on every update
  useEffect(() => {
    saveLocalUserState(state);
  }, [state]);

  // Ensure user document exists in Firestore users/{id} on app open (creates with balance: 0)
  // and handles midnight reset ONLY for dailyAdCount / adSlotClaims (balance NEVER resets)
  useEffect(() => {
    if (userEnsuredRef.current) return;
    userEnsuredRef.current = true;
    void ensureUserDocInFirestore(tgUser, configRef.current);
  }, [tgUser]);

  // Real-time Firestore onSnapshot listener on users/{id} so balance updates instantly
  useEffect(() => {
    const unsubUser = subscribeToUserDoc(tgUser.id, config, (nextUserState) => {
      if (nextUserState) {
        setState(nextUserState);
      } else {
        setState((prev) => ({
          ...loadLocalUserState(tgUser.id, tgUser.name, tgUser.avatarUrl, config),
          balance: prev.balance,
          totalBalance: prev.totalBalance,
          totalIncome: prev.totalIncome,
          referBalance: prev.referBalance,
          dailyAdsCompleted: prev.dailyAdsCompleted,
          dailyAdCount: prev.dailyAdCount,
          adSlotClaims: prev.adSlotClaims,
          bonusTasks: createInitialEarnMoneyState(tgUser.id, tgUser.name, tgUser.avatarUrl, config)
            .bonusTasks,
        }));
      }
    });
    return () => unsubUser();
  }, [tgUser.id, tgUser.name, tgUser.avatarUrl, config]);

  useEffect(() => {
    if (activeTab === 'withdraw' && scrollHistoryQueued) {
      setScrollHistoryQueued(false);
      window.setTimeout(() => {
        historyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
  }, [activeTab, scrollHistoryQueued]);

  const handleNavigateTab = (tab: EarnMoneyTab, scrollToHistory = false) => {
    if (tab === 'home') {
      // Every Home click shows a full-screen Interstitial Ad first (no limit, no cooldown)
      setHomeAdTriggerCount((prev) => prev + 1);
      setShowHomeInterstitial(true);
      return;
    }
    setActiveTab(tab);
    if (tab === 'withdraw' && scrollToHistory) {
      setScrollHistoryQueued(true);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleCloseHomeInterstitial = () => {
    setShowHomeInterstitial(false);
    setActiveTab('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenModal = (modal: ModalType, slotId?: number) => {
    if (modal === 'ad_watch') {
      const dailyLimit = Math.max(
        1,
        Number(config.dailyAdsLimitPerUser) ||
          Number(state.dailyAdsTotal) ||
          DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser
      );
      const nextSlot = Math.min(
        dailyLimit,
        Math.max(1, slotId ?? state.nextSlotNumber ?? state.dailyAdsCompleted + 1)
      );
      setActiveAdSlotId(nextSlot);

      const adsEmpty = !config.premiumAdsEnabled || config.premiumAdsBudget <= 0;
      const alreadyClaimed = Boolean(state.adSlotClaims?.[String(nextSlot)]?.view_reward_claimed);
      const limitReached = state.dailyAdsCompleted >= dailyLimit;

      if (!adsEmpty && !alreadyClaimed && !limitReached) {
        const directUrl =
          getMonetagDirectUrl(config.monetagDirectLink) ||
          getMonetagDirectUrl(config.monetagLink) ||
          '';
        const openResult = openDirectLinkUrlDetailed(directUrl);
        setAdLaunchAttempt({
          nonce: Date.now() + Math.random(),
          slotId: nextSlot,
          openedAt: Date.now(),
          directLink: directUrl,
          openResult,
        });
      } else {
        setAdLaunchAttempt(null);
      }
    }
    setActiveModal(modal);
  };

  const handleClaimAdSlot = (
    _mode: 'view' = 'view',
    slotId?: number,
    sessionProof?: { sessionId: string; adSessionToken: string }
  ) => {
    if (!config.premiumAdsEnabled || config.premiumAdsBudget <= 0) {
      notify('Premium Ads Slot Empty');
      return;
    }
    if (!sessionProof?.sessionId || !sessionProof?.adSessionToken) {
      notify(NO_AD_AVAILABLE_MESSAGE);
      return;
    }
    const dailyLimit = Math.max(
      1,
      Number(config.dailyAdsLimitPerUser) ||
        Number(state.dailyAdsTotal) ||
        DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser
    );
    const targetSlot = slotId ?? activeAdSlotId ?? Math.min(dailyLimit, state.dailyAdsCompleted + 1);
    const existingClaim = state.adSlotClaims?.[String(targetSlot)];

    if (existingClaim?.view_reward_claimed) {
      notify(`View reward already claimed for Slot #${targetSlot}.`);
      return;
    }
    if (state.dailyAdsCompleted >= dailyLimit) {
      notify(`Daily ${dailyLimit} ad slots already completed.`);
      return;
    }

    const reward = Number(Math.min(config.perAdViewReward, config.premiumAdsBudget).toFixed(4));
    if (reward <= 0) {
      notify('Premium Ads Slot Empty');
      return;
    }

    // Step 1: Server-side HMAC ad session & elapsed watch duration verification
    fetch('/api/earnmoney/ad-session/verify-claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uid: state.userId,
        mode: 'view',
        slotId: targetSlot,
        sessionId: sessionProof.sessionId,
        adSessionToken: sessionProof.adSessionToken,
      }),
    })
      .then(async (res) => {
        const data = (await res.json()) as { verified?: boolean; error?: string };
        if (!res.ok || !data.verified) {
          notify(data.error || NO_AD_AVAILABLE_MESSAGE);
          return;
        }

        // Step 2: Persist immediately to Firestore via updateDoc + increment
        await claimAdSlotInFirestore({
          userId: state.userId,
          mode: 'view',
          slotId: targetSlot,
          reward,
          currentState: state,
          config,
        });

        notify(`+${reward.toFixed(4)} USDT added to your balance!`);
      })
      .catch((err) => {
        console.error('[Monetag] Verify ad claim error:', err);
        notify('Unable to verify ad claim. Please try again.');
      });
  };

  const handleCompleteBonusTask = (task: BonusTaskItem) => {
    const now = Date.now();
    if (isTaskCompletedForUser(task, state, now)) return;
    if (task.url) {
      openExternalTelegramLink(task.url);
    }

    const safeReward = Number(Math.min(100, Math.max(0, task.rewardUsdt)).toFixed(4));
    const applyLocalTaskCompletion = () => {
      setState((prev) => {
        const prevCompletions = prev.taskCompletions || {};
        const prevCountRaw = prevCompletions[`${task.id}__count`];
        const prevCount =
          typeof prevCountRaw === 'number' && prevCountRaw >= 1
            ? Math.floor(prevCountRaw)
            : prev.completedTaskIds?.includes(task.id)
              ? 1
              : 0;
        const prevEarnedRaw = prevCompletions[`${task.id}__earned`];
        const prevEarned =
          typeof prevEarnedRaw === 'number' && prevEarnedRaw >= 0
            ? prevEarnedRaw
            : prev.completedTaskIds?.includes(task.id)
              ? safeReward
              : 0;
        const nextCompletedIds = Array.from(new Set([...(prev.completedTaskIds || []), task.id]));
        const nextBalance = Number(((prev.totalBalance || 0) + safeReward).toFixed(4));
        const nextIncome = Number(((prev.totalIncome || 0) + safeReward).toFixed(4));
        const nextTaskCompletions: Record<string, number> = {
          ...prevCompletions,
          [task.id]: now,
          [`${task.id}__count`]: prevCount + 1,
          [`${task.id}__earned`]: Number((prevEarned + safeReward).toFixed(4)),
        };

        return {
          ...prev,
          balance: nextBalance,
          totalBalance: nextBalance,
          totalIncome: nextIncome,
          completedTaskIds: nextCompletedIds,
          tasksCompletedCount: (prev.tasksCompletedCount ?? prev.completedTaskIds?.length ?? 0) + 1,
          taskCompletions: nextTaskCompletions,
          bonusTasks: prev.bonusTasks.map((t) =>
            t.id === task.id ? { ...t, lastCompletedAt: now, completed: true } : t
          ),
        };
      });
    };

    void completeTaskInFirestore({
      userId: state.userId,
      task,
      currentState: state,
      config,
    })
      .then(() => {
        applyLocalTaskCompletion();
        notify(`Verified! +${task.rewardUsdt.toFixed(2)} USDT credited.`);
      })
      .catch(() => {
        notify('Unable to verify task right now.');
      });
  };

  const handleAddTask = (taskInput: Omit<BonusTaskItem, 'id' | 'completed'>) => {
    void addCustomTaskInFirestore({
      userId: state.userId,
      taskInput,
      currentState: state,
    })
      .then(() => {
        notify('Your custom task has been added to Task Center.');
      })
      .catch(() => {
        notify('Could not add custom task.');
      });
  };

  const handleCopyInviteLink = () => {
    const inviteLink = formatReferralLink(config.referLinkFormat, state.userId);
    try {
      void navigator.clipboard.writeText(inviteLink);
    } catch {
      // ignore clipboard errors
    }
    notify('Invite link copied to clipboard.');
  };

  const handleJoinChannel = (channel: 'waincomesite' | 'premiumapps') => {
    setState((prev) => ({
      ...prev,
      joinedWaincomesite: channel === 'waincomesite' ? true : prev.joinedWaincomesite,
      joinedPremiumApps: channel === 'premiumapps' ? true : prev.joinedPremiumApps,
    }));

    void markChannelJoinedInFirestore({
      userId: tgUser.id,
      channel,
      currentState: state,
      config,
    }).catch(() => {
      // already updated optimistically
    });
  };

  const handleVerifyGate = () => {
    if (config.maintenanceMode && !isMaintenanceAdmin) {
      notify(config.maintenanceMessage);
      return;
    }
    setActiveTab('home');
    setEnteredApp(true);
    notify(`Welcome to ${config.botName}!`);
  };

  const handleVerifyActivate = () => {
    if (!isReferActivationComplete(state, config)) {
      const minAds = config.referMinAdsWatched || 0;
      if (minAds > 0 && (state.adsWatchedTotal || 0) < minAds) {
        notify(`Watch ${minAds} Ads to Activate Refer.`);
      } else {
        notify('Complete the required refer activation rules first.');
      }
      return;
    }

    void activateReferInFirestore({
      userId: state.userId,
      currentState: state,
      config,
    })
      .then(() => {
        notify('Referral rewards verified and active!');
      })
      .catch(() => {
        notify('Could not activate referral rewards.');
      });
  };

  const handleSubmitWithdraw = async (
    amount: number,
    address: string
  ): Promise<{ ok: boolean; message: string }> => {
    const requiredAds = Math.max(0, Math.floor(Number(config.withdrawRequiredAds ?? 0)));
    const adsWatchedToday = Math.max(0, Number(state.dailyAdsCompleted || 0));
    if (requiredAds > 0 && adsWatchedToday < requiredAds) {
      return {
        ok: false,
        message: `Withdraw is locked. ${adsWatchedToday} / ${requiredAds} Ads Watched.`,
      };
    }

    const minWithdraw = Math.max(0, Number(config.minWithdrawAmount ?? 1));
    if (!Number.isFinite(amount) || amount < minWithdraw) {
      return {
        ok: false,
        message: `Minimum Withdraw is $${minWithdraw.toFixed(2)} USDT`,
      };
    }

    const maxWithdraw = Math.max(0, Number(config.maxWithdrawAmount ?? 0));
    if (maxWithdraw > 0 && amount > maxWithdraw) {
      return {
        ok: false,
        message: `Maximum Withdraw is $${maxWithdraw.toFixed(2)} USDT`,
      };
    }

    if (!/^0x[a-fA-F0-9]{10,42}$/.test(address.trim())) {
      return {
        ok: false,
        message: 'Enter a valid BEP20 (BSC) wallet address starting with 0x.',
      };
    }

    const pendingTotal = (state.withdrawHistory || [])
      .filter((w) => w.status === 'Pending')
      .reduce((sum, w) => sum + (Number(w.amountUsdt) || 0), 0);
    const availableBalance = Math.max(0, Number((state.totalBalance - pendingTotal).toFixed(4)));
    if (amount > availableBalance) {
      return {
        ok: false,
        message:
          pendingTotal > 0
            ? 'Insufficient available USDT balance (pending withdrawals are queued).'
            : 'Insufficient USDT balance.',
      };
    }

    try {
      const result = await submitWithdrawInFirestore({
        userId: state.userId,
        userName: state.userName,
        amount,
        address: address.trim(),
        currentHistory: state.withdrawHistory || [],
        config,
      });
      notify(`Withdrawal of ${amount.toFixed(2)} USDT submitted to BEP20.`);
      return {
        ok: true,
        message: result.message,
      };
    } catch {
      return { ok: false, message: 'Unable to submit withdrawal request.' };
    }
  };

  if (config.maintenanceMode && !isMaintenanceAdmin) {
    const supportUrl = buildSupportTelegramUrl(config.supportUsername);
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F2F4F7] px-4 py-8 text-[#111827]">
        <div className="mf-card-3d w-full max-w-md space-y-4 p-6 text-center">
          <div className="mf-icon-circle mx-auto flex h-14 w-14 items-center justify-center">
            <Wrench className="h-7 w-7 text-[#00944A]" />
          </div>
          <h1 className="font-display text-xl font-extrabold text-[#111827]">
            Maintenance Mode
          </h1>
          <p className="text-sm font-medium leading-relaxed text-slate-600">
            {config.maintenanceMessage}
          </p>
          <a
            href={supportUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (openExternalTelegramLink(supportUrl)) e.preventDefault();
            }}
            className="mf-btn-outline-3d flex min-h-[46px] w-full items-center justify-center px-4 py-2.5 text-xs font-extrabold"
          >
            Support ({config.supportUsername})
          </a>
        </div>
      </div>
    );
  }

  if (state.isBlocked) {
    const supportUrl = buildSupportTelegramUrl(config.supportUsername);
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F2F4F7] px-4 py-8 text-[#111827]">
        <div className="mf-card-3d w-full max-w-md space-y-4 p-6 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-50 text-red-600">
            <ShieldAlert className="h-7 w-7" />
          </div>
          <h1 className="font-display text-xl font-extrabold text-[#111827]">
            Account Suspended
          </h1>
          <p className="text-sm font-medium text-slate-600">
            Your account (ID: <span className="font-mono font-bold">{state.userId}</span>) has been
            blocked by the administrator.
          </p>
          <a
            href={supportUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              if (openExternalTelegramLink(supportUrl)) e.preventDefault();
            }}
            className="mf-btn-green-3d flex min-h-[48px] w-full items-center justify-center px-4 py-3 text-sm font-extrabold"
          >
            Contact Support ({config.supportUsername})
          </a>
        </div>
      </div>
    );
  }

  if (!enteredApp) {
    return (
      <ForceJoinGate
        config={config}
        joinedWaincomesite={state.joinedWaincomesite}
        joinedPremiumApps={state.joinedPremiumApps}
        onJoinChannel={handleJoinChannel}
        onVerifyMembership={handleVerifyGate}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F2F4F7] text-[#111827] pb-24">
      <TopHeader
        botName={config.botName}
        userName={state.userName}
        userId={state.userId}
        userAvatar={state.userAvatar}
        onOpenMenu={() => setActiveModal('menu')}
      />

      {toastMsg && (
        <div className="fixed left-1/2 top-4 z-50 -translate-x-1/2 px-4">
          <div className="mf-card-3d flex items-center gap-2 border border-[#00944A]/30 bg-white px-4 py-2.5 text-xs font-extrabold text-[#111827] shadow-lg">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#00944A]" />
            <span className="whitespace-nowrap">{toastMsg}</span>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-5xl px-4 pt-4">
        {activeTab === 'home' && (
          <HomeView
            state={state}
            config={config}
            onNavigateTab={handleNavigateTab}
            onOpenModal={handleOpenModal}
          />
        )}

        {activeTab === 'tasks' && (
          <TasksView
            state={state}
            config={config}
            onOpenModal={handleOpenModal}
            onCompleteBonusTask={handleCompleteBonusTask}
          />
        )}

        {activeTab === 'refer' && (
          <ReferView
            state={state}
            config={config}
            onCopyInviteLink={handleCopyInviteLink}
            onJoinChannel={handleJoinChannel}
            onVerifyActivate={handleVerifyActivate}
            onOpenModal={handleOpenModal}
          />
        )}

        {activeTab === 'withdraw' && (
          <WithdrawView
            state={state}
            config={config}
            historyRef={historyRef}
            onJoinChannel={handleJoinChannel}
            onSubmitWithdraw={handleSubmitWithdraw}
          />
        )}
      </main>

      <Modals
        activeModal={activeModal}
        activeSlotId={activeAdSlotId}
        adLaunchAttempt={adLaunchAttempt}
        isTelegramUser={tgUser.isTelegramUser}
        state={state}
        config={config}
        onClose={() => {
          setAdLaunchAttempt(null);
          setActiveModal(null);
        }}
        onClaimAdSlot={handleClaimAdSlot}
        onSelectAdSlot={(slotId) => handleOpenModal('ad_watch', slotId)}
        onAddTask={handleAddTask}
        onNavigateTab={handleNavigateTab}
        onOpenModal={handleOpenModal}
        onNotify={notify}
      />

      <HomeInterstitialAd
        open={showHomeInterstitial}
        triggerCount={homeAdTriggerCount}
        config={config}
        onCloseToHome={handleCloseHomeInterstitial}
      />

      <BottomNav activeTab={activeTab} onSelectTab={handleNavigateTab} />
    </div>
  );
};

export default function App() {
  const isAdminRoute =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');

  if (isAdminRoute) {
    return <AdminPanel />;
  }

  return <EarnMoneyApp />;
}
