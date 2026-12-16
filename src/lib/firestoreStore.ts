import {
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  increment,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  DEFAULT_EARNMONEY_CONFIG,
  isReferActivationComplete,
  isTaskCompletedForUser,
  normalizeAdsterraSmartlink,
  normalizeTaskType,
} from '../data/defaultEarnMoneyState';
import type {
  AdminWithdrawalRecord,
  AdSlotClaimRecord,
  BonusTaskItem,
  EarnMoneyConfig,
  EarnMoneyState,
  ReferralItem,
  TaskType,
  WithdrawalItem,
} from '../types/earnMoney';
import type { TelegramUserInfo } from '../utils/telegram';
import { db, handleFirestoreError, OperationType } from './firebase';

const SETTINGS_COLLECTION = 'settings';
const ADS_CONFIG_COLLECTION = 'ads_config';
const TASKS_COLLECTION = 'tasks';
const USERS_COLLECTION = 'users';
const WITHDRAWS_COLLECTION = 'withdraws';
const SINGLETON_DOC_ID = 'app';

export function getTodayDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

function sanitizeId(raw: string, fallback = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 128);
  return cleaned || fallback;
}

function numOr(val: unknown, fallback: number, min = 0): number {
  const parsed = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function generateId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function buildBotSettingsDoc(cfg: EarnMoneyConfig) {
  return {
    botName: (cfg.botName || DEFAULT_EARNMONEY_CONFIG.botName).trim().slice(0, 80),
    welcomeTitle: (cfg.welcomeTitle || DEFAULT_EARNMONEY_CONFIG.welcomeTitle).trim().slice(0, 140),
    welcomeSubtitle: (cfg.welcomeSubtitle || DEFAULT_EARNMONEY_CONFIG.welcomeSubtitle)
      .trim()
      .slice(0, 240),
    channel1Url: (cfg.channel1Url || DEFAULT_EARNMONEY_CONFIG.channel1Url).trim().slice(0, 300),
    channel2Url: (cfg.channel2Url || DEFAULT_EARNMONEY_CONFIG.channel2Url).trim().slice(0, 300),
    minWithdrawAmount: Number(numOr(cfg.minWithdrawAmount, 1, 0).toFixed(4)),
    maxWithdrawAmount: Number(numOr(cfg.maxWithdrawAmount, 100, 0).toFixed(4)),
    withdrawRequiredAds: Math.floor(numOr(cfg.withdrawRequiredAds, 10, 0)),
    withdrawFeePercent: Math.min(100, Number(numOr(cfg.withdrawFeePercent, 0, 0).toFixed(2))),
    supportUsername: (cfg.supportUsername || DEFAULT_EARNMONEY_CONFIG.supportUsername)
      .trim()
      .slice(0, 80),
    referBonusAmount: Number(numOr(cfg.referBonusAmount, 0.1, 0).toFixed(4)),
    referMinAdsWatched: Math.floor(numOr(cfg.referMinAdsWatched, 0, 0)),
    referMinChannelsJoined: Math.floor(numOr(cfg.referMinChannelsJoined, 0, 0)),
    referMinTasksCompleted: Math.floor(numOr(cfg.referMinTasksCompleted, 0, 0)),
    referBonusType:
      cfg.referBonusType === 'instant' || cfg.referBonusType === 'after_activation'
        ? cfg.referBonusType
        : ('after_activation' as const),
    maxReferPerUser: Math.floor(numOr(cfg.maxReferPerUser, 0, 0)),
    referLinkFormat: (cfg.referLinkFormat || DEFAULT_EARNMONEY_CONFIG.referLinkFormat)
      .trim()
      .slice(0, 200),
    maintenanceMode: Boolean(cfg.maintenanceMode),
    maintenanceMessage: (cfg.maintenanceMessage || DEFAULT_EARNMONEY_CONFIG.maintenanceMessage)
      .trim()
      .slice(0, 500),
    maintenanceAdminId: (cfg.maintenanceAdminId || '').trim().slice(0, 64),
    updatedAt: (cfg.updatedAt || new Date().toISOString()).slice(0, 64),
  };
}

export function buildAdsConfigDoc(cfg: EarnMoneyConfig) {
  return {
    premiumAdsEnabled: cfg.premiumAdsEnabled !== false,
    premiumAdsBudget: Number(numOr(cfg.premiumAdsBudget, 100, 0).toFixed(4)),
    perAdViewReward: Number(numOr(cfg.perAdViewReward, 0.01, 0).toFixed(4)),
    perAdClickReward: 0,
    dailyAdsLimitPerUser: Math.max(
      1,
      Math.floor(numOr(cfg.dailyAdsLimitPerUser, DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser, 1))
    ),
    adsSlotPriceForAdvertiser: Number(numOr(cfg.adsSlotPriceForAdvertiser, 5, 0).toFixed(4)),
    adsterraSmartlink: normalizeAdsterraSmartlink(cfg.adsterraSmartlink).slice(0, 500),
    updatedAt: (cfg.updatedAt || new Date().toISOString()).slice(0, 64),
  };
}

function mergeConfigParts(
  settingsRaw?: Record<string, unknown> | null,
  adsRaw?: Record<string, unknown> | null,
  tasksList: BonusTaskItem[] = []
): EarnMoneyConfig {
  const s = settingsRaw || {};
  const a = adsRaw || {};
  return {
    botName:
      typeof s.botName === 'string' && s.botName.trim()
        ? s.botName.trim()
        : DEFAULT_EARNMONEY_CONFIG.botName,
    welcomeTitle:
      typeof s.welcomeTitle === 'string' && s.welcomeTitle.trim()
        ? s.welcomeTitle.trim()
        : DEFAULT_EARNMONEY_CONFIG.welcomeTitle,
    welcomeSubtitle:
      typeof s.welcomeSubtitle === 'string' && s.welcomeSubtitle.trim()
        ? s.welcomeSubtitle.trim()
        : DEFAULT_EARNMONEY_CONFIG.welcomeSubtitle,
    channel1Url:
      typeof s.channel1Url === 'string' && s.channel1Url.trim()
        ? s.channel1Url.trim()
        : DEFAULT_EARNMONEY_CONFIG.channel1Url,
    channel2Url:
      typeof s.channel2Url === 'string' && s.channel2Url.trim()
        ? s.channel2Url.trim()
        : DEFAULT_EARNMONEY_CONFIG.channel2Url,
    minWithdrawAmount: numOr(s.minWithdrawAmount, DEFAULT_EARNMONEY_CONFIG.minWithdrawAmount, 0),
    maxWithdrawAmount: numOr(s.maxWithdrawAmount, DEFAULT_EARNMONEY_CONFIG.maxWithdrawAmount, 0),
    withdrawRequiredAds: Math.floor(
      numOr(s.withdrawRequiredAds, DEFAULT_EARNMONEY_CONFIG.withdrawRequiredAds, 0)
    ),
    withdrawFeePercent: Math.min(
      100,
      numOr(s.withdrawFeePercent, DEFAULT_EARNMONEY_CONFIG.withdrawFeePercent, 0)
    ),
    supportUsername:
      typeof s.supportUsername === 'string' && s.supportUsername.trim()
        ? s.supportUsername.trim()
        : DEFAULT_EARNMONEY_CONFIG.supportUsername,

    referBonusAmount: numOr(s.referBonusAmount, DEFAULT_EARNMONEY_CONFIG.referBonusAmount, 0),
    referMinAdsWatched: Math.floor(
      numOr(s.referMinAdsWatched, DEFAULT_EARNMONEY_CONFIG.referMinAdsWatched, 0)
    ),
    referMinChannelsJoined: Math.floor(
      numOr(s.referMinChannelsJoined, DEFAULT_EARNMONEY_CONFIG.referMinChannelsJoined, 0)
    ),
    referMinTasksCompleted: Math.floor(
      numOr(s.referMinTasksCompleted, DEFAULT_EARNMONEY_CONFIG.referMinTasksCompleted, 0)
    ),
    referBonusType:
      s.referBonusType === 'instant' || s.referBonusType === 'after_activation'
        ? s.referBonusType
        : DEFAULT_EARNMONEY_CONFIG.referBonusType,
    maxReferPerUser: Math.floor(
      numOr(s.maxReferPerUser, DEFAULT_EARNMONEY_CONFIG.maxReferPerUser, 0)
    ),
    referLinkFormat:
      typeof s.referLinkFormat === 'string' && s.referLinkFormat.trim()
        ? s.referLinkFormat.trim()
        : DEFAULT_EARNMONEY_CONFIG.referLinkFormat,

    premiumAdsEnabled:
      typeof a.premiumAdsEnabled === 'boolean'
        ? a.premiumAdsEnabled
        : DEFAULT_EARNMONEY_CONFIG.premiumAdsEnabled,
    premiumAdsBudget: numOr(a.premiumAdsBudget, DEFAULT_EARNMONEY_CONFIG.premiumAdsBudget, 0),
    perAdViewReward:
      typeof a.adsterraSmartlink === 'string' && a.adsterraSmartlink.trim()
        ? numOr(a.perAdViewReward, DEFAULT_EARNMONEY_CONFIG.perAdViewReward, 0)
        : DEFAULT_EARNMONEY_CONFIG.perAdViewReward,
    perAdClickReward: numOr(a.perAdClickReward, DEFAULT_EARNMONEY_CONFIG.perAdClickReward, 0),
    dailyAdsLimitPerUser: Math.max(
      1,
      Math.floor(
        numOr(a.dailyAdsLimitPerUser, DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser, 1)
      )
    ),
    adsSlotPriceForAdvertiser: numOr(
      a.adsSlotPriceForAdvertiser,
      DEFAULT_EARNMONEY_CONFIG.adsSlotPriceForAdvertiser,
      0
    ),
    adsterraSmartlink: normalizeAdsterraSmartlink(
      typeof a.adsterraSmartlink === 'string'
        ? a.adsterraSmartlink
        : DEFAULT_EARNMONEY_CONFIG.adsterraSmartlink
    ),

    maintenanceMode: Boolean(s.maintenanceMode),
    maintenanceMessage:
      typeof s.maintenanceMessage === 'string' && s.maintenanceMessage.trim()
        ? s.maintenanceMessage.trim()
        : DEFAULT_EARNMONEY_CONFIG.maintenanceMessage,
    maintenanceAdminId:
      typeof s.maintenanceAdminId === 'string' ? s.maintenanceAdminId.trim() : '',

    tasks: tasksList,
    updatedAt:
      (typeof s.updatedAt === 'string' && s.updatedAt) ||
      (typeof a.updatedAt === 'string' && a.updatedAt) ||
      new Date().toISOString(),
  };
}

function normalizeTaskDoc(id: string, raw: Record<string, unknown>): BonusTaskItem {
  const taskType = normalizeTaskType(
    typeof raw.taskType === 'string' ? raw.taskType : undefined,
    typeof raw.badge === 'string' ? raw.badge : undefined
  );
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title : 'Task',
    taskType,
    badge: typeof raw.badge === 'string' && raw.badge ? raw.badge : taskType,
    rewardUsdt: numOr(raw.rewardUsdt, 0.1, 0),
    url: typeof raw.url === 'string' ? raw.url : '',
    completed: false,
    active: raw.active !== false,
    createdBy: raw.createdBy === 'user' ? 'user' : 'admin',
  };
}

export function normalizeUserDocToEarnMoneyState(
  userId: string,
  raw: Record<string, unknown>,
  config: EarnMoneyConfig
): EarnMoneyState {
  const now = Date.now();
  const today = getTodayDateString();
  const rawLastReset = typeof raw.lastResetDate === 'string' ? raw.lastResetDate : today;
  const isNewDay = rawLastReset !== today;

  const balance = Number(numOr(raw.balance, 0, 0).toFixed(4));
  const referBalance = Number(numOr(raw.referBalance, 0, 0).toFixed(4));
  const totalIncome = Number(numOr(raw.totalIncome, 0, 0).toFixed(4));
  const totalWithdraw = Number(numOr(raw.totalWithdraw, 0, 0).toFixed(4));

  const adSlotClaims: Record<string, AdSlotClaimRecord> = isNewDay
    ? {}
    : raw.adSlotClaims && typeof raw.adSlotClaims === 'object'
      ? (raw.adSlotClaims as Record<string, AdSlotClaimRecord>)
      : {};

  const dailyTotal = Math.max(
    1,
    Number(config.dailyAdsLimitPerUser) || DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser
  );
  const dailyAdsCompleted = isNewDay
    ? 0
    : Math.min(dailyTotal, Math.floor(numOr(raw.dailyAdCount, 0, 0)));
  const dailyCeiling = Number((dailyTotal * (Number(config.perAdViewReward) || 0)).toFixed(4));

  const completedTaskIds = Array.isArray(raw.completedTaskIds)
    ? raw.completedTaskIds.map((v) => String(v))
    : [];
  const taskCompletions =
    raw.taskCompletions && typeof raw.taskCompletions === 'object'
      ? (raw.taskCompletions as Record<string, number>)
      : {};

  const userSnapshot = { completedTaskIds, taskCompletions };

  const adminTasks = config.tasks
    .filter((t) => t.active !== false)
    .map((t) => {
      const taskType = normalizeTaskType(t.taskType, t.badge);
      const lastCompletedAt =
        typeof taskCompletions[t.id] === 'number' ? taskCompletions[t.id] : undefined;
      return {
        ...t,
        taskType,
        badge: taskType,
        lastCompletedAt,
        completed: isTaskCompletedForUser(
          { ...t, taskType, badge: taskType, completed: false, lastCompletedAt },
          userSnapshot,
          now
        ),
        createdBy: 'admin' as const,
      };
    })
    .filter((t) => t.taskType === 'Permanent' || !t.completed);

  const rawCustomTasks = Array.isArray(raw.bonusTasks)
    ? (raw.bonusTasks as BonusTaskItem[])
    : [];
  const userCustomTasks = rawCustomTasks
    .filter((t) => t && t.createdBy === 'user')
    .map((t) => {
      const taskType = normalizeTaskType(t.taskType, 'Permanent');
      const lastCompletedAt =
        typeof taskCompletions[t.id] === 'number'
          ? taskCompletions[t.id]
          : typeof t.lastCompletedAt === 'number'
            ? t.lastCompletedAt
            : undefined;
      const done =
        taskType === '1 Time Remove'
          ? Boolean(t.completed) ||
            isTaskCompletedForUser(
              { ...t, taskType, badge: t.badge || 'Community', lastCompletedAt },
              userSnapshot,
              now
            )
          : isTaskCompletedForUser(
              { ...t, taskType, badge: t.badge || 'Community', completed: false, lastCompletedAt },
              userSnapshot,
              now
            );
      return { ...t, taskType, lastCompletedAt, completed: done };
    })
    .filter((t) => t.taskType === 'Permanent' || !t.completed);

  const referralsList = Array.isArray(raw.referralsList)
    ? (raw.referralsList as ReferralItem[])
    : [];
  const withdrawHistory = Array.isArray(raw.withdrawHistory)
    ? (raw.withdrawHistory as WithdrawalItem[])
    : [];

  const firstName =
    typeof raw.firstName === 'string' && raw.firstName.trim() ? raw.firstName.trim() : undefined;
  const lastName =
    typeof raw.lastName === 'string' && raw.lastName.trim() ? raw.lastName.trim() : undefined;
  const username =
    typeof raw.username === 'string' ? raw.username.trim().replace(/^@+/, '') : '';
  const userName =
    (typeof raw.userName === 'string' && raw.userName.trim()) ||
    [firstName, lastName].filter(Boolean).join(' ').trim() ||
    (username ? `@${username}` : `User ${userId}`);
  const isTelegramUser = Boolean(raw.isTelegramUser);

  const userAvatar =
    (typeof raw.userAvatar === 'string' && raw.userAvatar.trim()) ||
    (isTelegramUser
      ? `/api/telegram/avatar/${userId}`
      : '/src/assets/images/earnmoney_avatar_1795708537961.jpg');

  const adsWatchedTotal = Math.floor(numOr(raw.adsWatchedTotal, 0, 0));
  const joinedWaincomesite = Boolean(raw.joinedWaincomesite);
  const joinedPremiumApps = Boolean(raw.joinedPremiumApps);

  const totalCompletionsFromMap = completedTaskIds.reduce((sum, id) => {
    const c = taskCompletions[`${id}__count`];
    return sum + (typeof c === 'number' && c >= 1 ? Math.floor(c) : 1);
  }, 0);

  const state: EarnMoneyState = {
    userId,
    userName,
    firstName,
    lastName,
    username: username || undefined,
    isTelegramUser,
    joinedAt: typeof raw.joinedAt === 'string' ? raw.joinedAt : new Date().toISOString(),
    lastActiveAt: typeof raw.lastActiveAt === 'string' ? raw.lastActiveAt : new Date().toISOString(),
    lastResetDate: today,
    tasksCompletedCount: Math.max(completedTaskIds.length, totalCompletionsFromMap),
    userAvatar,
    isBlocked: Boolean(raw.isBlocked),
    referredBy: typeof raw.referredBy === 'string' && raw.referredBy ? raw.referredBy : undefined,
    totalBalance: balance,
    balance,
    referBalance,
    totalIncome,
    totalWithdraw,
    dailyAdsCompleted,
    dailyAdCount: dailyAdsCompleted,
    dailyAdsTotal: dailyTotal,
    nextSlotNumber: Math.min(dailyTotal, dailyAdsCompleted + 1),
    dailyCeilingUsdt: dailyCeiling,
    referralsInvited: Math.floor(numOr(raw.referralsInvited, 0, 0)),
    adsWatchedTotal,
    totalReferrals: Math.floor(numOr(raw.totalReferrals, 0, 0)),
    activeReferrals: Math.floor(numOr(raw.activeReferrals, 0, 0)),
    pendingReferrals: Math.floor(numOr(raw.pendingReferrals, 0, 0)),
    referralActivated: Boolean(raw.referralActivated),
    joinedWaincomesite,
    joinedPremiumApps,
    activateAdsDone: adsWatchedTotal,
    completedTaskIds,
    taskCompletions,
    adSlotClaims,
    bonusTasks: [...adminTasks, ...userCustomTasks],
    referralsList,
    withdrawHistory,
  };

  state.referralActivated =
    Boolean(raw.referralActivated) || isReferActivationComplete(state, config);
  return state;
}

export async function fetchAppConfigFromServer(
  includeInactiveTasks: boolean
): Promise<EarnMoneyConfig> {
  const settingsRef = doc(db, SETTINGS_COLLECTION, SINGLETON_DOC_ID);
  const adsRef = doc(db, ADS_CONFIG_COLLECTION, SINGLETON_DOC_ID);
  const tasksRef = includeInactiveTasks
    ? collection(db, TASKS_COLLECTION)
    : query(collection(db, TASKS_COLLECTION), where('active', '==', true));

  const [sSnap, aSnap, tSnap] = await Promise.all([
    getDocFromServer(settingsRef),
    getDocFromServer(adsRef),
    getDocsFromServer(tasksRef),
  ]);

  const settingsRaw = sSnap.exists() ? (sSnap.data() as Record<string, unknown>) : null;
  const adsRaw = aSnap.exists() ? (aSnap.data() as Record<string, unknown>) : null;
  const tasksList: BonusTaskItem[] = [];
  tSnap.forEach((docSnap) => {
    tasksList.push(normalizeTaskDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
  });
  tasksList.sort((a, b) => a.title.localeCompare(b.title));

  return mergeConfigParts(settingsRaw, adsRaw, tasksList);
}

/**
 * Force-loads Settings, Ads Config, and Tasks directly from Firestore server on open,
 * then keeps them synced in real time via Firestore onSnapshot.
 */
export function subscribeToAppConfig(
  includeInactiveTasks: boolean,
  onChange: (
    config: EarnMoneyConfig,
    meta?: { adsConfigLoaded: boolean; settingsLoaded: boolean }
  ) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  let cancelled = false;
  let settingsRaw: Record<string, unknown> | null = null;
  let adsRaw: Record<string, unknown> | null = null;
  let settingsLoaded = false;
  let adsConfigLoaded = false;
  let tasksList: BonusTaskItem[] = [];

  const emit = () => {
    if (cancelled) return;
    onChange(mergeConfigParts(settingsRaw, adsRaw, tasksList), {
      adsConfigLoaded,
      settingsLoaded,
    });
  };

  const settingsRef = doc(db, SETTINGS_COLLECTION, SINGLETON_DOC_ID);
  const adsRef = doc(db, ADS_CONFIG_COLLECTION, SINGLETON_DOC_ID);
  const tasksRef = includeInactiveTasks
    ? collection(db, TASKS_COLLECTION)
    : query(collection(db, TASKS_COLLECTION), where('active', '==', true));

  void Promise.all([
    getDocFromServer(settingsRef)
      .then((snap) => {
        settingsRaw = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        settingsLoaded = true;
      })
      .catch((err) => {
        settingsLoaded = true;
        onError?.(err);
      }),
    getDocFromServer(adsRef)
      .then((snap) => {
        adsRaw = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        adsConfigLoaded = true;
      })
      .catch((err) => {
        adsConfigLoaded = true;
        onError?.(err);
      }),
    getDocsFromServer(tasksRef)
      .then((snap) => {
        const next: BonusTaskItem[] = [];
        snap.forEach((docSnap) => {
          next.push(normalizeTaskDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
        });
        next.sort((a, b) => a.title.localeCompare(b.title));
        tasksList = next;
      })
      .catch((err) => {
        onError?.(err);
      }),
  ]).then(() => {
    emit();
  });

  const unsubSettings = onSnapshot(
    settingsRef,
    (snap) => {
      if (snap.metadata.fromCache) return;
      settingsRaw = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      settingsLoaded = true;
      emit();
    },
    (err) => {
      settingsLoaded = true;
      emit();
      onError?.(err);
      handleFirestoreError(err, OperationType.GET, `${SETTINGS_COLLECTION}/${SINGLETON_DOC_ID}`);
    }
  );

  const unsubAds = onSnapshot(
    adsRef,
    (snap) => {
      if (snap.metadata.fromCache) return;
      adsRaw = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      adsConfigLoaded = true;
      emit();
    },
    (err) => {
      adsConfigLoaded = true;
      emit();
      onError?.(err);
      handleFirestoreError(err, OperationType.GET, `${ADS_CONFIG_COLLECTION}/${SINGLETON_DOC_ID}`);
    }
  );

  const unsubTasks = onSnapshot(
    tasksRef,
    (snap) => {
      if (snap.metadata.fromCache) return;
      const next: BonusTaskItem[] = [];
      snap.forEach((docSnap) => {
        next.push(normalizeTaskDoc(docSnap.id, docSnap.data() as Record<string, unknown>));
      });
      next.sort((a, b) => a.title.localeCompare(b.title));
      tasksList = next;
      emit();
    },
    (err) => {
      onError?.(err);
      handleFirestoreError(err, OperationType.LIST, TASKS_COLLECTION);
    }
  );

  return () => {
    cancelled = true;
    unsubSettings();
    unsubAds();
    unsubTasks();
  };
}

/**
 * Ensures the Telegram user document exists in Firestore under users/{telegramId}
 * with balance: 0 if missing, or resets ONLY dailyAdCount at midnight without ever touching balance.
 */
export async function ensureUserDocInFirestore(
  tgUser: TelegramUserInfo,
  config: EarnMoneyConfig
): Promise<void> {
  const uid = sanitizeId(tgUser.id, '');
  if (!uid) return;
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  const today = getTodayDateString();
  const nowIso = new Date().toISOString();

  try {
    const snap = await getDoc(userRef);

    if (!snap.exists()) {
      const instantRefer =
        config.referMinAdsWatched === 0 &&
        config.referMinChannelsJoined === 0 &&
        config.referMinTasksCompleted === 0;

      const cleanUsername = (tgUser.username || '').replace(/^@+/, '').slice(0, 64);
      const initialDoc = {
        userId: uid,
        balance: 0,
        totalIncome: 0,
        referBalance: 0,
        totalWithdraw: 0,
        dailyAdCount: 0,
        adsWatchedTotal: 0,
        lastResetDate: today,
        username: cleanUsername,
        userName: (tgUser.name || `User ${uid}`).slice(0, 120),
        firstName: (tgUser.firstName || '').slice(0, 80),
        lastName: (tgUser.lastName || '').slice(0, 80),
        userAvatar: (tgUser.avatarUrl || '').slice(0, 500),
        isTelegramUser: Boolean(tgUser.isTelegramUser),
        isBlocked: false,
        joinedAt: nowIso,
        lastActiveAt: nowIso,
        referralsInvited: 0,
        totalReferrals: 0,
        activeReferrals: 0,
        pendingReferrals: 0,
        referralActivated: instantRefer,
        referredBy:
          tgUser.referrerId && tgUser.referrerId !== uid
            ? sanitizeId(tgUser.referrerId, '').slice(0, 64)
            : '',
        joinedWaincomesite: false,
        joinedPremiumApps: false,
        completedTaskIds: [],
        taskCompletions: {},
        adSlotClaims: {},
        bonusTasks: [],
        referralsList: [],
        withdrawHistory: [],
      };

      await setDoc(userRef, initialDoc);

      if (initialDoc.referredBy) {
        await attributeNewReferralInFirestore(uid, tgUser.name, initialDoc.referredBy, config);
      }
      return;
    }

    const existing = snap.data() as Record<string, unknown>;
    if (existing.isBlocked) return;

    // Midnight Reset: ONLY dailyAdCount & adSlotClaims reset; balance NEVER resets!
    if (existing.lastResetDate !== today) {
      await updateDoc(userRef, {
        dailyAdCount: 0,
        adSlotClaims: {},
        lastResetDate: today,
        lastActiveAt: nowIso,
      });
    }

    // Sync latest Telegram / Firebase Auth profile fields cleanly without touching balances
    const profilePatch: Record<string, unknown> = {
      lastActiveAt: nowIso,
    };
    if (tgUser.isTelegramUser) {
      profilePatch.isTelegramUser = true;
      if (tgUser.username) {
        profilePatch.username = tgUser.username.replace(/^@+/, '').slice(0, 64);
      }
      if (tgUser.firstName) profilePatch.firstName = tgUser.firstName.slice(0, 80);
      if (tgUser.lastName) profilePatch.lastName = tgUser.lastName.slice(0, 80);
      if (tgUser.name && tgUser.name !== 'Preview Guest' && tgUser.name !== 'Earn Money User') {
        profilePatch.userName = tgUser.name.slice(0, 120);
      }
      if (tgUser.avatarUrl) {
        profilePatch.userAvatar = tgUser.avatarUrl.slice(0, 500);
      }
    } else {
      if (tgUser.username) {
        profilePatch.username = tgUser.username.replace(/^@+/, '').slice(0, 64);
      }
      if (tgUser.name && tgUser.name !== 'Preview Guest' && tgUser.name !== 'Earn Money User') {
        profilePatch.userName = tgUser.name.slice(0, 120);
      }
      if (tgUser.avatarUrl) {
        profilePatch.userAvatar = tgUser.avatarUrl.slice(0, 500);
      }
    }

    await updateDoc(userRef, profilePatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

async function attributeNewReferralInFirestore(
  newUserId: string,
  newUserName: string,
  referrerId: string,
  config: EarnMoneyConfig
): Promise<void> {
  if (!referrerId || referrerId === newUserId) return;
  const refPath = `${USERS_COLLECTION}/${referrerId}`;
  const refDocRef = doc(db, USERS_COLLECTION, referrerId);

  try {
    const snap = await getDoc(refDocRef);
    if (!snap.exists()) return;
    const data = snap.data() as Record<string, unknown>;
    if (data.isBlocked) return;

    const existingList = Array.isArray(data.referralsList)
      ? (data.referralsList as ReferralItem[])
      : [];
    if (existingList.some((r) => r.id === `ref_${newUserId}`)) return;
    if (config.maxReferPerUser > 0 && existingList.length >= config.maxReferPerUser) return;

    const cleanUsername = `@${
      newUserName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() || `user_${newUserId.slice(-4)}`
    }`;
    const initials =
      newUserName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase() || '')
        .join('') || 'EM';

    const instant =
      config.referBonusType === 'instant' ||
      (config.referMinAdsWatched === 0 &&
        config.referMinChannelsJoined === 0 &&
        config.referMinTasksCompleted === 0);

    const bonus = Number(numOr(config.referBonusAmount, 0, 0).toFixed(4));
    const entry: ReferralItem = {
      id: `ref_${newUserId}`,
      username: cleanUsername,
      initials,
      channelsJoined: 0,
      adsWatched: 0,
      status: instant ? 'ACTIVE' : 'PENDING',
      rewardUsdt: instant ? bonus : 0,
    };

    const nextList = [entry, ...existingList].slice(0, 500);
    if (instant && bonus > 0) {
      await updateDoc(refDocRef, {
        referralsInvited: increment(1),
        totalReferrals: increment(1),
        activeReferrals: increment(1),
        referBalance: increment(bonus),
        balance: increment(bonus),
        totalIncome: increment(bonus),
        referralsList: nextList,
        lastActiveAt: new Date().toISOString(),
      });
    } else {
      await updateDoc(refDocRef, {
        referralsInvited: increment(1),
        totalReferrals: increment(1),
        pendingReferrals: increment(1),
        referralsList: nextList,
        lastActiveAt: new Date().toISOString(),
      });
    }
  } catch (error) {
    console.warn('Referral attribution skipped:', refPath, error);
  }
}

async function syncReferrerProgressInFirestore(
  userState: EarnMoneyState,
  config: EarnMoneyConfig
): Promise<void> {
  const refId = userState.referredBy;
  if (!refId || refId === userState.userId) return;
  const refDocRef = doc(db, USERS_COLLECTION, refId);

  try {
    const snap = await getDoc(refDocRef);
    if (!snap.exists()) return;
    const data = snap.data() as Record<string, unknown>;
    if (data.isBlocked) return;

    const list = Array.isArray(data.referralsList)
      ? [...(data.referralsList as ReferralItem[])]
      : [];
    const idx = list.findIndex((r) => r.id === `ref_${userState.userId}`);
    if (idx < 0) return;

    const item = { ...list[idx] };
    item.channelsJoined =
      (userState.joinedWaincomesite ? 1 : 0) + (userState.joinedPremiumApps ? 1 : 0);
    item.adsWatched = userState.adsWatchedTotal;

    const canActivate =
      item.status === 'PENDING' && isReferActivationComplete(userState, config);

    if (canActivate) {
      const bonus = Number(numOr(config.referBonusAmount, 0, 0).toFixed(4));
      item.status = 'ACTIVE';
      item.rewardUsdt = bonus;
      list[idx] = item;
      const currentPending = Math.floor(numOr(data.pendingReferrals, 0, 0));

      await updateDoc(refDocRef, {
        activeReferrals: increment(1),
        pendingReferrals: Math.max(0, currentPending - 1),
        referBalance: increment(bonus),
        balance: increment(bonus),
        totalIncome: increment(bonus),
        referralsList: list,
        lastActiveAt: new Date().toISOString(),
      });
    } else {
      list[idx] = item;
      await updateDoc(refDocRef, {
        referralsList: list,
      });
    }
  } catch {
    // non-fatal referrer sync error
  }
}

export function subscribeToUserDoc(
  userId: string,
  config: EarnMoneyConfig,
  onChange: (userState: EarnMoneyState | null) => void
): Unsubscribe {
  const uid = sanitizeId(userId, '');
  if (!uid) return () => undefined;
  const userPath = `${USERS_COLLECTION}/${uid}`;

  return onSnapshot(
    doc(db, USERS_COLLECTION, uid),
    (snap) => {
      if (!snap.exists()) {
        onChange(null);
        return;
      }
      onChange(normalizeUserDocToEarnMoneyState(uid, snap.data() as Record<string, unknown>, config));
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, userPath);
    }
  );
}

export async function fetchUserDocFromServer(
  userId: string,
  config: EarnMoneyConfig
): Promise<EarnMoneyState | null> {
  const uid = sanitizeId(userId, '');
  if (!uid) return null;
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  try {
    const snap = await getDocFromServer(userRef);
    if (!snap.exists()) return null;
    return normalizeUserDocToEarnMoneyState(uid, snap.data() as Record<string, unknown>, config);
  } catch (error) {
    console.warn('[Firestore] Server reload failed, falling back to getDoc:', userPath, error);
    try {
      const snap = await getDoc(userRef);
      if (!snap.exists()) return null;
      return normalizeUserDocToEarnMoneyState(uid, snap.data() as Record<string, unknown>, config);
    } catch {
      return null;
    }
  }
}

/**
 * Atomically credits user balance in Firestore using runTransaction(db, ...),
 * reading the authoritative rewardAmount from Admin Panel settings (ads_config/app)
 * whenever available, and adhering strictly to firestore.rules.
 */
export async function addBalance(
  userId: string,
  rewardAmount: number,
  options?: {
    slotId?: number;
    currentState?: EarnMoneyState;
    config?: EarnMoneyConfig;
  }
): Promise<{
  previousBalance: number;
  newBalance: number;
  creditedAmount: number;
  slotId: number;
}> {
  const uid = sanitizeId(userId, '');
  if (!uid) {
    throw new Error('Valid userId is required for addBalance.');
  }

  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  const adsRef = doc(db, ADS_CONFIG_COLLECTION, SINGLETON_DOC_ID);
  const nowIso = new Date().toISOString();
  const today = getTodayDateString();

  // Always check latest Admin Panel settings (ads_config/app) for authoritative perAdViewReward
  let effectiveReward = Number.isFinite(rewardAmount) && rewardAmount > 0 ? rewardAmount : 0;
  let dailyLimit = Math.max(
    1,
    Number(options?.config?.dailyAdsLimitPerUser) ||
      Number(options?.currentState?.dailyAdsTotal) ||
      DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser
  );

  try {
    const adsSnap = await getDocFromServer(adsRef);
    if (adsSnap.exists()) {
      const adsData = adsSnap.data() as Record<string, unknown>;
      const enabled = adsData.premiumAdsEnabled !== false;
      const budget = numOr(adsData.premiumAdsBudget, 0, 0);
      const hasMigratedToAdsterra =
        typeof adsData.adsterraSmartlink === 'string' && adsData.adsterraSmartlink.trim().length > 0;
      const adminViewReward = hasMigratedToAdsterra
        ? numOr(adsData.perAdViewReward, effectiveReward, 0)
        : effectiveReward;
      const adminDailyLimit = Math.max(
        1,
        Math.floor(numOr(adsData.dailyAdsLimitPerUser, dailyLimit, 1))
      );
      dailyLimit = adminDailyLimit;

      if (!enabled || budget <= 0) {
        throw new Error('Premium Ads Slot Empty');
      }
      effectiveReward = Math.min(adminViewReward, budget);
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'Premium Ads Slot Empty') {
      throw err;
    }
    console.warn('[Adsterra] Could not refresh ads_config/app before transaction, using current config:', err);
  }

  const safeReward = Number(Math.min(10, Math.max(0, effectiveReward)).toFixed(4));
  if (safeReward <= 0) {
    throw new Error('Reward amount is 0 in Admin Panel settings.');
  }

  try {
    // Ensure user document exists & midnight reset has been applied before balance transaction
    const preSnap = await getDocFromServer(userRef).catch(() => getDoc(userRef));
    if (!preSnap.exists()) {
      const fallbackCfg = options?.config || DEFAULT_EARNMONEY_CONFIG;
      await ensureUserDocInFirestore(
        {
          id: uid,
          name: options?.currentState?.userName || `User ${uid}`,
          firstName: options?.currentState?.firstName,
          lastName: options?.currentState?.lastName,
          username: options?.currentState?.username,
          avatarUrl: options?.currentState?.userAvatar || '',
          isTelegramUser: Boolean(options?.currentState?.isTelegramUser),
          referrerId: options?.currentState?.referredBy,
        },
        fallbackCfg
      );
    } else {
      const preData = preSnap.data() as Record<string, unknown>;
      if (preData.isBlocked === true) {
        throw new Error('Account is blocked.');
      }
      if (preData.lastResetDate !== today) {
        await updateDoc(userRef, {
          dailyAdCount: 0,
          adSlotClaims: {},
          lastResetDate: today,
          lastActiveAt: nowIso,
        });
      }
    }

    const txResult = await runTransaction(db, async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists()) {
        throw new Error(`User document ${userPath} not found in Firestore.`);
      }

      const data = userSnap.data() as Record<string, unknown>;
      if (data.isBlocked === true) {
        throw new Error('Account is blocked.');
      }

      const currBalance = numOr(data.balance, 0, 0);
      const currTotalIncome = numOr(data.totalIncome, 0, 0);
      const currDailyAdCount = Math.floor(numOr(data.dailyAdCount, 0, 0));
      const currAdsWatchedTotal = Math.floor(numOr(data.adsWatchedTotal, 0, 0));

      if (currDailyAdCount >= dailyLimit) {
        throw new Error(`Daily ${dailyLimit} ad slots already completed.`);
      }

      const existingClaims =
        data.adSlotClaims && typeof data.adSlotClaims === 'object'
          ? { ...(data.adSlotClaims as Record<string, AdSlotClaimRecord>) }
          : {};

      let resolvedSlotId = Math.min(
        dailyLimit,
        Math.max(1, Math.floor(options?.slotId ?? currDailyAdCount + 1))
      );
      if (existingClaims[String(resolvedSlotId)]?.view_reward_claimed) {
        resolvedSlotId = Math.min(dailyLimit, currDailyAdCount + 1);
      }

      const nextClaim: AdSlotClaimRecord = {
        user_id: uid,
        slot_id: resolvedSlotId,
        view_reward_claimed: true,
        click_bonus_claimed: Boolean(existingClaims[String(resolvedSlotId)]?.click_bonus_claimed),
        updated_at: nowIso,
      };
      existingClaims[String(resolvedSlotId)] = nextClaim;

      const nextBalance = Number((currBalance + safeReward).toFixed(4));
      const nextTotalIncome = Number((currTotalIncome + safeReward).toFixed(4));

      transaction.update(userRef, {
        balance: nextBalance,
        totalIncome: nextTotalIncome,
        dailyAdCount: currDailyAdCount + 1,
        adsWatchedTotal: currAdsWatchedTotal + 1,
        adSlotClaims: existingClaims,
        lastActiveAt: nowIso,
      });

      return {
        previousBalance: currBalance,
        newBalance: nextBalance,
        creditedAmount: safeReward,
        slotId: resolvedSlotId,
        nextAdsWatchedTotal: currAdsWatchedTotal + 1,
      };
    });

    console.log('[Adsterra] Firestore updated (transaction committed):', {
      userId: uid,
      previousBalance: txResult.previousBalance,
      newBalance: txResult.newBalance,
      creditedAmount: txResult.creditedAmount,
      slotId: txResult.slotId,
    });

    // Non-blocking budget decrement & referrer progress sync
    try {
      const adsSnap = await getDocFromServer(adsRef);
      if (adsSnap.exists() && typeof adsSnap.data().adsterraSmartlink === 'string') {
        const currBudget = numOr(adsSnap.data().premiumAdsBudget, 0, 0);
        const nextBudget = Math.max(0, Number((currBudget - txResult.creditedAmount).toFixed(4)));
        await updateDoc(adsRef, {
          premiumAdsBudget: nextBudget,
          updatedAt: nowIso,
        });
      }
    } catch (budgetErr) {
      console.warn('[Adsterra] Non-fatal ads_config budget update skipped:', budgetErr);
    }

    if (options?.currentState && options?.config) {
      const updatedState: EarnMoneyState = {
        ...options.currentState,
        adsWatchedTotal: txResult.nextAdsWatchedTotal,
      };
      await syncReferrerProgressInFirestore(updatedState, options.config);
    }

    return {
      previousBalance: txResult.previousBalance,
      newBalance: txResult.newBalance,
      creditedAmount: txResult.creditedAmount,
      slotId: txResult.slotId,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

/**
 * Updates user balance & dailyAdCount atomically in Firestore using addBalance transaction.
 */
export async function claimAdSlotInFirestore(params: {
  userId: string;
  mode: 'view' | 'click';
  slotId: number;
  reward: number;
  currentState: EarnMoneyState;
  config: EarnMoneyConfig;
}): Promise<{
  previousBalance: number;
  newBalance: number;
  creditedAmount: number;
  slotId: number;
}> {
  return addBalance(params.userId, params.reward, {
    slotId: params.slotId,
    currentState: params.currentState,
    config: params.config,
  });
}

export async function completeTaskInFirestore(params: {
  userId: string;
  task: BonusTaskItem;
  currentState: EarnMoneyState;
  config: EarnMoneyConfig;
}): Promise<void> {
  const { userId, task, currentState, config } = params;
  const uid = sanitizeId(userId, '');
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const safeReward = Number(Math.min(100, Math.max(0, task.rewardUsdt)).toFixed(4));
  const resolvedType = normalizeTaskType(task.taskType, task.badge);
  const prevCountRaw = currentState.taskCompletions?.[`${task.id}__count`];
  const prevCount =
    typeof prevCountRaw === 'number' && prevCountRaw >= 1
      ? Math.floor(prevCountRaw)
      : currentState.completedTaskIds?.includes(task.id)
        ? 1
        : 0;
  const prevEarnedRaw = currentState.taskCompletions?.[`${task.id}__earned`];
  const prevEarned =
    typeof prevEarnedRaw === 'number' && prevEarnedRaw >= 0
      ? prevEarnedRaw
      : currentState.completedTaskIds?.includes(task.id)
        ? safeReward
        : 0;

  try {
    const updatePayload: Record<string, unknown> = {
      balance: increment(safeReward),
      totalIncome: increment(safeReward),
      completedTaskIds: arrayUnion(task.id),
      [`taskCompletions.${task.id}`]: now,
      [`taskCompletions.${task.id}__count`]: prevCount + 1,
      [`taskCompletions.${task.id}__earned`]: Number((prevEarned + safeReward).toFixed(4)),
      lastActiveAt: nowIso,
    };

    if (task.createdBy === 'user') {
      const nextCustom = (currentState.bonusTasks || [])
        .filter((t) => t.createdBy === 'user')
        .map((t) =>
          t.id === task.id
            ? {
                ...t,
                lastCompletedAt: now,
                completed: resolvedType === '1 Time Remove',
              }
            : t
        );
      updatePayload.bonusTasks = nextCustom;
    }

    await updateDoc(userRef, updatePayload);

    const nextIds = Array.from(new Set([...(currentState.completedTaskIds || []), task.id]));
    await syncReferrerProgressInFirestore(
      { ...currentState, completedTaskIds: nextIds },
      config
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function completeWithdrawRuleTaskInFirestore(params: {
  userId: string;
  taskId: string;
  currentState: EarnMoneyState;
  config: EarnMoneyConfig;
}): Promise<void> {
  const { userId, taskId, currentState, config } = params;
  const uid = sanitizeId(userId, '');
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  try {
    await updateDoc(userRef, {
      completedTaskIds: arrayUnion(taskId),
      [`taskCompletions.${taskId}`]: now,
      [`taskCompletions.${taskId}__count`]: 1,
      lastActiveAt: nowIso,
    });

    const nextIds = Array.from(new Set([...(currentState.completedTaskIds || []), taskId]));
    await syncReferrerProgressInFirestore(
      { ...currentState, completedTaskIds: nextIds },
      config
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function addCustomTaskInFirestore(params: {
  userId: string;
  taskInput: Omit<BonusTaskItem, 'id' | 'completed'>;
  currentState: EarnMoneyState;
}): Promise<void> {
  const { userId, taskInput, currentState } = params;
  const uid = sanitizeId(userId, '');
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);

  const newTask: BonusTaskItem = {
    id: generateId('utask'),
    title: taskInput.title.trim().slice(0, 80),
    taskType: 'Permanent',
    badge: 'Community',
    rewardUsdt: Number(Math.min(50, Math.max(0.01, taskInput.rewardUsdt)).toFixed(2)),
    url: (taskInput.url || '').trim().slice(0, 500),
    completed: false,
    active: true,
    createdBy: 'user',
  };

  const existingCustom = (currentState.bonusTasks || []).filter((t) => t.createdBy === 'user');
  const nextCustom = [newTask, ...existingCustom].slice(0, 200);

  try {
    await updateDoc(userRef, {
      bonusTasks: nextCustom,
      lastActiveAt: new Date().toISOString(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function markChannelJoinedInFirestore(params: {
  userId: string;
  channel: 'waincomesite' | 'premiumapps';
  currentState: EarnMoneyState;
  config: EarnMoneyConfig;
}): Promise<void> {
  const { userId, channel, currentState, config } = params;
  const uid = sanitizeId(userId, '');
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);
  const nowIso = new Date().toISOString();

  try {
    const patch: Record<string, unknown> = { lastActiveAt: nowIso };
    if (channel === 'waincomesite') {
      patch.joinedWaincomesite = true;
    } else {
      patch.joinedPremiumApps = true;
    }
    await updateDoc(userRef, patch);

    await syncReferrerProgressInFirestore(
      {
        ...currentState,
        joinedWaincomesite:
          channel === 'waincomesite' ? true : currentState.joinedWaincomesite,
        joinedPremiumApps:
          channel === 'premiumapps' ? true : currentState.joinedPremiumApps,
      },
      config
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function activateReferInFirestore(params: {
  userId: string;
  currentState: EarnMoneyState;
  config: EarnMoneyConfig;
}): Promise<void> {
  const { userId, currentState, config } = params;
  const uid = sanitizeId(userId, '');
  const userPath = `${USERS_COLLECTION}/${uid}`;
  const userRef = doc(db, USERS_COLLECTION, uid);

  try {
    await updateDoc(userRef, {
      referralActivated: true,
      lastActiveAt: new Date().toISOString(),
    });
    await syncReferrerProgressInFirestore(
      { ...currentState, referralActivated: true },
      config
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function submitWithdrawInFirestore(params: {
  userId: string;
  userName: string;
  amount: number;
  address: string;
  currentHistory: WithdrawalItem[];
  config: EarnMoneyConfig;
}): Promise<{ message: string }> {
  const { userId, userName, amount, address, currentHistory, config } = params;
  const uid = sanitizeId(userId, '');
  const wdId = generateId('wd');
  const nowIso = new Date().toISOString();

  const feePercent = Math.min(100, Math.max(0, Number(config.withdrawFeePercent ?? 0)));
  const feeUsdt = Number(((amount * feePercent) / 100).toFixed(4));
  const netAmountUsdt = Number((amount - feeUsdt).toFixed(4));
  const shortAddr =
    address.length > 12 ? `${address.slice(0, 5)}...${address.slice(-4)}` : address;
  const todayLabel = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });

  const wdItem: WithdrawalItem = {
    id: wdId,
    amountUsdt: Number(amount.toFixed(4)),
    feePercent: Number(feePercent.toFixed(2)),
    feeUsdt,
    netAmountUsdt,
    address: shortAddr,
    date: todayLabel,
    status: 'Pending',
  };

  try {
    await setDoc(doc(db, WITHDRAWS_COLLECTION, wdId), {
      ...wdItem,
      userId: uid,
      userName: userName.slice(0, 120),
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await updateDoc(doc(db, USERS_COLLECTION, uid), {
      withdrawHistory: [wdItem, ...(currentHistory || [])].slice(0, 200),
      lastActiveAt: nowIso,
    });

    return {
      message:
        feePercent > 0
          ? `Withdrawal request for ${amount.toFixed(2)} USDT submitted (Net: ${netAmountUsdt.toFixed(2)} USDT after ${feePercent}% fee).`
          : `Withdrawal request for ${amount.toFixed(2)} USDT submitted to ${shortAddr}.`,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${WITHDRAWS_COLLECTION}/${wdId}`);
  }
}

// ==========================================
// ADMIN PANEL FIRESTORE OPERATIONS
// ==========================================

export async function ensureAdminConfigDocsSeeded(): Promise<void> {
  const settingsRef = doc(db, SETTINGS_COLLECTION, SINGLETON_DOC_ID);
  const adsRef = doc(db, ADS_CONFIG_COLLECTION, SINGLETON_DOC_ID);

  try {
    const [sSnap, aSnap] = await Promise.all([getDoc(settingsRef), getDoc(adsRef)]);
    if (!sSnap.exists()) {
      await setDoc(settingsRef, buildBotSettingsDoc(DEFAULT_EARNMONEY_CONFIG));
    }
    if (!aSnap.exists()) {
      await setDoc(adsRef, buildAdsConfigDoc(DEFAULT_EARNMONEY_CONFIG));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, SETTINGS_COLLECTION);
  }
}

export async function saveSettingsToFirestore(
  currentConfig: EarnMoneyConfig,
  partial: Partial<EarnMoneyConfig>
): Promise<EarnMoneyConfig> {
  const merged: EarnMoneyConfig = {
    ...currentConfig,
    ...partial,
    updatedAt: new Date().toISOString(),
  };

  const settingsPayload = buildBotSettingsDoc(merged);
  const adsPayload = buildAdsConfigDoc(merged);

  try {
    await Promise.all([
      setDoc(doc(db, SETTINGS_COLLECTION, SINGLETON_DOC_ID), settingsPayload),
      setDoc(doc(db, ADS_CONFIG_COLLECTION, SINGLETON_DOC_ID), adsPayload),
    ]);
    return merged;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${SETTINGS_COLLECTION}/${SINGLETON_DOC_ID}`);
  }
}

export async function saveTaskToFirestore(input: {
  id?: string;
  title: string;
  taskType: TaskType;
  rewardUsdt: number;
  url: string;
  active: boolean;
}): Promise<string> {
  const taskId = input.id ? sanitizeId(input.id) : generateId('task');
  const nowIso = new Date().toISOString();
  const payload = {
    id: taskId,
    title: input.title.trim().slice(0, 80),
    taskType: input.taskType,
    badge: input.taskType,
    rewardUsdt: Number(input.rewardUsdt.toFixed(4)),
    url: input.url.trim().slice(0, 500),
    active: input.active,
    createdBy: 'admin' as const,
    updatedAt: nowIso,
  };

  try {
    await setDoc(doc(db, TASKS_COLLECTION, taskId), payload, { merge: true });
    return taskId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${TASKS_COLLECTION}/${taskId}`);
  }
}

export async function toggleTaskActiveInFirestore(
  task: BonusTaskItem,
  nextActive: boolean
): Promise<void> {
  const taskId = sanitizeId(task.id);
  try {
    await updateDoc(doc(db, TASKS_COLLECTION, taskId), {
      active: nextActive,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${TASKS_COLLECTION}/${taskId}`);
  }
}

export async function deleteTaskFromFirestore(taskId: string): Promise<void> {
  const cleanId = sanitizeId(taskId);
  try {
    await deleteDoc(doc(db, TASKS_COLLECTION, cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${TASKS_COLLECTION}/${cleanId}`);
  }
}

export function isRealTelegramUserDoc(user: EarnMoneyState): boolean {
  if (!user || !user.userId) return false;
  if (!user.isTelegramUser && (!user.userName || user.userName === 'Preview Guest' || user.userName === 'Earn Money User')) {
    return false;
  }
  return Boolean(user.isTelegramUser) || /^\d{4,20}$/.test(user.userId);
}

export function subscribeToAdminUsers(
  config: EarnMoneyConfig,
  onChange: (users: EarnMoneyState[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, USERS_COLLECTION),
    (snap) => {
      const list: EarnMoneyState[] = [];
      snap.forEach((docSnap) => {
        const mapped = normalizeUserDocToEarnMoneyState(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
          config
        );
        if (isRealTelegramUserDoc(mapped)) {
          list.push(mapped);
        }
      });
      list.sort((a, b) => {
        const ta = new Date(a.lastActiveAt || a.joinedAt || 0).getTime();
        const tb = new Date(b.lastActiveAt || b.joinedAt || 0).getTime();
        return tb - ta;
      });
      onChange(list);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, USERS_COLLECTION);
    }
  );
}

export function subscribeToAdminWithdrawals(
  usersById: Map<string, EarnMoneyState>,
  onChange: (records: AdminWithdrawalRecord[]) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, WITHDRAWS_COLLECTION),
    (snap) => {
      const list: AdminWithdrawalRecord[] = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const uid = String(d.userId || '');
        const userRec = usersById.get(uid);
        list.push({
          id: docSnap.id,
          userId: uid,
          userName:
            (typeof d.userName === 'string' && d.userName) ||
            userRec?.userName ||
            `User ${uid}`,
          userBalance: userRec?.totalBalance ?? 0,
          amountUsdt: numOr(d.amountUsdt, 0, 0),
          feePercent: d.feePercent !== undefined ? numOr(d.feePercent, 0, 0) : undefined,
          feeUsdt: d.feeUsdt !== undefined ? numOr(d.feeUsdt, 0, 0) : undefined,
          netAmountUsdt: d.netAmountUsdt !== undefined ? numOr(d.netAmountUsdt, 0, 0) : undefined,
          address: String(d.address || ''),
          date: String(d.date || ''),
          status:
            d.status === 'Completed' || d.status === 'Rejected' ? d.status : 'Pending',
        });
      });
      list.sort((a, b) => {
        if (a.status === 'Pending' && b.status !== 'Pending') return -1;
        if (a.status !== 'Pending' && b.status === 'Pending') return 1;
        return b.id.localeCompare(a.id);
      });
      onChange(list);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, WITHDRAWS_COLLECTION);
    }
  );
}

export async function adjustUserBalanceInFirestore(
  userId: string,
  action: 'add' | 'cut',
  amount: number
): Promise<void> {
  const uid = sanitizeId(userId);
  const userRef = doc(db, USERS_COLLECTION, uid);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) {
        throw new Error('User not found in Firestore.');
      }
      const data = snap.data() as Record<string, unknown>;
      const currBal = numOr(data.balance, 0, 0);
      const currIncome = numOr(data.totalIncome, 0, 0);

      if (action === 'add') {
        tx.update(userRef, {
          balance: Number((currBal + amount).toFixed(4)),
          totalIncome: Number((currIncome + amount).toFixed(4)),
        });
      } else {
        tx.update(userRef, {
          balance: Math.max(0, Number((currBal - amount).toFixed(4))),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${USERS_COLLECTION}/${uid}`);
  }
}

export async function toggleBlockUserInFirestore(
  userId: string,
  isBlocked: boolean
): Promise<void> {
  const uid = sanitizeId(userId);
  try {
    await updateDoc(doc(db, USERS_COLLECTION, uid), {
      isBlocked,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${USERS_COLLECTION}/${uid}`);
  }
}

export async function decideWithdrawalInFirestore(
  record: AdminWithdrawalRecord,
  decision: 'approve' | 'reject'
): Promise<void> {
  const wdId = sanitizeId(record.id);
  const uid = sanitizeId(record.userId);
  const wdRef = doc(db, WITHDRAWS_COLLECTION, wdId);
  const userRef = doc(db, USERS_COLLECTION, uid);
  const nextStatus: 'Completed' | 'Rejected' =
    decision === 'approve' ? 'Completed' : 'Rejected';

  try {
    await runTransaction(db, async (tx) => {
      const [wdSnap, userSnap] = await Promise.all([tx.get(wdRef), tx.get(userRef)]);
      if (!wdSnap.exists()) throw new Error('Withdrawal request not found.');
      if (!userSnap.exists()) throw new Error('User document not found.');

      const wdData = wdSnap.data() as Record<string, unknown>;
      if (wdData.status !== 'Pending') {
        throw new Error(`Withdrawal is already ${String(wdData.status)}.`);
      }

      const uData = userSnap.data() as Record<string, unknown>;
      const currBal = numOr(uData.balance, 0, 0);
      const currWithdrawn = numOr(uData.totalWithdraw, 0, 0);
      const reqAmount = numOr(wdData.amountUsdt, record.amountUsdt, 0);

      if (decision === 'approve' && currBal < reqAmount) {
        throw new Error('User balance is lower than withdrawal amount.');
      }

      const existingHistory = Array.isArray(uData.withdrawHistory)
        ? (uData.withdrawHistory as WithdrawalItem[])
        : [];
      const updatedHistory = existingHistory.map((item) =>
        item.id === wdId ? { ...item, status: nextStatus } : item
      );

      tx.update(wdRef, {
        status: nextStatus,
        updatedAt: new Date().toISOString(),
      });

      if (decision === 'approve') {
        tx.update(userRef, {
          balance: Math.max(0, Number((currBal - reqAmount).toFixed(4))),
          totalWithdraw: Number((currWithdrawn + reqAmount).toFixed(4)),
          withdrawHistory: updatedHistory,
        });
      } else {
        tx.update(userRef, {
          withdrawHistory: updatedHistory,
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${WITHDRAWS_COLLECTION}/${wdId}`);
  }
}

export async function fetchAllAdminSnapshot(config: EarnMoneyConfig): Promise<{
  users: EarnMoneyState[];
  withdrawals: AdminWithdrawalRecord[];
}> {
  try {
    const [usersSnap, wdSnap] = await Promise.all([
      getDocs(collection(db, USERS_COLLECTION)),
      getDocs(collection(db, WITHDRAWS_COLLECTION)),
    ]);

    const usersMap = new Map<string, EarnMoneyState>();
    const users: EarnMoneyState[] = [];
    usersSnap.forEach((docSnap) => {
      const mapped = normalizeUserDocToEarnMoneyState(
        docSnap.id,
        docSnap.data() as Record<string, unknown>,
        config
      );
      if (isRealTelegramUserDoc(mapped)) {
        users.push(mapped);
        usersMap.set(mapped.userId, mapped);
      }
    });

    const withdrawals: AdminWithdrawalRecord[] = [];
    wdSnap.forEach((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      const uid = String(d.userId || '');
      const u = usersMap.get(uid);
      withdrawals.push({
        id: docSnap.id,
        userId: uid,
        userName: (typeof d.userName === 'string' && d.userName) || u?.userName || `User ${uid}`,
        userBalance: u?.totalBalance ?? 0,
        amountUsdt: numOr(d.amountUsdt, 0, 0),
        feePercent: d.feePercent !== undefined ? numOr(d.feePercent, 0, 0) : undefined,
        feeUsdt: d.feeUsdt !== undefined ? numOr(d.feeUsdt, 0, 0) : undefined,
        netAmountUsdt: d.netAmountUsdt !== undefined ? numOr(d.netAmountUsdt, 0, 0) : undefined,
        address: String(d.address || ''),
        date: String(d.date || ''),
        status: d.status === 'Completed' || d.status === 'Rejected' ? d.status : 'Pending',
      });
    });

    return { users, withdrawals };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, USERS_COLLECTION);
  }
}
