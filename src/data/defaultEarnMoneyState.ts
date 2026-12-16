import type { BonusTaskItem, EarnMoneyConfig, EarnMoneyState, TaskType } from '../types/earnMoney';

export const TASK_TYPES: TaskType[] = ['Permanent', 'Daily', '1 Week', '1 Time Remove'];

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export function normalizeTaskType(rawType?: string, rawBadge?: string): TaskType {
  const candidate = (rawType || rawBadge || '').trim().toLowerCase();
  if (candidate === 'permanent') return 'Permanent';
  if (
    candidate === '1 time remove' ||
    candidate === '1timeremove' ||
    candidate === 'one time remove' ||
    candidate === '1 time' ||
    candidate === 'onetime'
  ) {
    return '1 Time Remove';
  }
  if (candidate === '1 week' || candidate === '1week' || candidate === 'weekly' || candidate === 'week') {
    return '1 Week';
  }
  return 'Daily';
}

export function getTaskCooldownMs(taskType: TaskType): number {
  if (taskType === '1 Time Remove') return Number.POSITIVE_INFINITY;
  if (taskType === '1 Week') return WEEK_MS;
  // Both 'Permanent' and 'Daily' repeat on a 24-hour cooldown
  return DAY_MS;
}

export function getTaskRemainingCooldownMs(
  task: Pick<BonusTaskItem, 'id' | 'taskType' | 'badge' | 'completed' | 'lastCompletedAt'>,
  state: Pick<EarnMoneyState, 'completedTaskIds' | 'taskCompletions'>,
  now = Date.now()
): number {
  const resolvedType = normalizeTaskType(task.taskType, task.badge);
  if (resolvedType === '1 Time Remove') return 0;

  const rawCompletedAt = state.taskCompletions?.[task.id] ?? task.lastCompletedAt;
  if (typeof rawCompletedAt === 'number' && Number.isFinite(rawCompletedAt) && rawCompletedAt > 0) {
    const cooldownMs = getTaskCooldownMs(resolvedType);
    const remaining = cooldownMs - (now - rawCompletedAt);
    return remaining > 0 ? remaining : 0;
  }
  return 0;
}

export function formatCooldownRemaining(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0h 00m';
  const totalMinutes = Math.floor(Math.max(0, ms - 1) / 60000);
  if (totalMinutes <= 0) return '0h 01m';
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

export function isTaskCompletedForUser(
  task: Pick<BonusTaskItem, 'id' | 'taskType' | 'badge' | 'completed' | 'lastCompletedAt'>,
  state: Pick<EarnMoneyState, 'completedTaskIds' | 'taskCompletions'>,
  now = Date.now()
): boolean {
  const resolvedType = normalizeTaskType(task.taskType, task.badge);
  const completedAt = state.taskCompletions?.[task.id] ?? task.lastCompletedAt;
  if (typeof completedAt === 'number' && Number.isFinite(completedAt) && completedAt > 0) {
    if (resolvedType === '1 Time Remove') return true;
    return now - completedAt < getTaskCooldownMs(resolvedType);
  }
  if (resolvedType === '1 Time Remove') {
    return Boolean(task.completed) || Boolean(state.completedTaskIds?.includes(task.id));
  }
  return false;
}

export const DEFAULT_ADSTERRA_SMARTLINK =
  'https://arwf.org/4/90b0e8b832e84d8a22a9ee48496dbe2f';

export function normalizeAdsterraSmartlink(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return DEFAULT_ADSTERRA_SMARTLINK;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return DEFAULT_ADSTERRA_SMARTLINK;
}

export const DEFAULT_EARNMONEY_CONFIG: EarnMoneyConfig = {
  botName: 'Earn Money',
  welcomeTitle: 'Welcome to Earn Money',
  welcomeSubtitle: 'Join our 2 official channels to stay updated.',
  channel1Url: 'https://t.me/waincomesite',
  channel2Url: 'https://t.me/premiumapps5462',
  minWithdrawAmount: 1,
  maxWithdrawAmount: 100,
  withdrawRequiredAds: 10,
  withdrawFeePercent: 0,
  supportUsername: '@waincomesite',

  // 1. Refer System Settings
  referBonusAmount: 0.1,
  referMinAdsWatched: 0,
  referMinChannelsJoined: 0,
  referMinTasksCompleted: 0,
  referBonusType: 'after_activation',
  maxReferPerUser: 0,
  referLinkFormat: 'https://t.me/moneyxearnbot?start=ref_[USER_ID]',

  // 2. Premium Ads Slot Settings
  premiumAdsEnabled: true,
  premiumAdsBudget: 100,
  perAdViewReward: 0.01,
  perAdClickReward: 0,
  dailyAdsLimitPerUser: 100,
  adsSlotPriceForAdvertiser: 5,
  adsterraSmartlink: DEFAULT_ADSTERRA_SMARTLINK,

  // 3. Maintenance Mode Settings
  maintenanceMode: false,
  maintenanceMessage:
    'Bot is under maintenance. New features coming soon. Please try again later.',
  maintenanceAdminId: '',

  tasks: [],
  updatedAt: '2026-11-27T00:00:00.000Z',
};

export function deriveTelegramHandle(urlStr: string, fallback = '@Channel'): string {
  const trimmed = (urlStr || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    const segment = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
    if (segment && !segment.startsWith('+')) {
      return segment.startsWith('@') ? segment : `@${segment}`;
    }
  } catch {
    // ignore URL parse error
  }
  if (trimmed.startsWith('@')) return trimmed;
  return fallback;
}

export function buildSupportTelegramUrl(supportUsername: string): string {
  const clean = (supportUsername || '').trim();
  if (!clean) return 'https://t.me/waincomesite';
  if (/^https?:\/\//i.test(clean)) return clean;
  const handle = clean.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '');
  return handle ? `https://t.me/${handle}` : 'https://t.me/waincomesite';
}

export function formatReferralLink(format: string, userId: string): string {
  const template =
    (format || '').trim() || 'https://t.me/moneyxearnbot?start=ref_[USER_ID]';
  if (/\[USER_ID\]|\{USER_ID\}/i.test(template)) {
    return template.replace(/\[USER_ID\]|\{USER_ID\}/gi, userId);
  }
  return `${template}${userId}`;
}

export const WITHDRAW_RULE_TASK_IDS = [
  'withdraw_rule_task_1',
  'withdraw_rule_task_2',
  'withdraw_rule_task_3',
] as const;

export const WITHDRAW_REQUIRED_TASKS = 3;

export function getWithdrawTasksProgress(
  state: Pick<EarnMoneyState, 'completedTaskIds'>
): {
  completedCount: number;
  slots: [boolean, boolean, boolean];
} {
  const completedSet = new Set(state.completedTaskIds || []);
  const slots: [boolean, boolean, boolean] = [
    completedSet.has(WITHDRAW_RULE_TASK_IDS[0]),
    completedSet.has(WITHDRAW_RULE_TASK_IDS[1]),
    completedSet.has(WITHDRAW_RULE_TASK_IDS[2]),
  ];

  let bonusCredits = (state.completedTaskIds || []).filter(
    (id) => !WITHDRAW_RULE_TASK_IDS.includes(id as (typeof WITHDRAW_RULE_TASK_IDS)[number])
  ).length;

  for (let i = 0; i < slots.length && bonusCredits > 0; i++) {
    if (!slots[i]) {
      slots[i] = true;
      bonusCredits -= 1;
    }
  }

  return {
    completedCount: slots.filter(Boolean).length,
    slots,
  };
}

export function isReferActivationComplete(
  state: Pick<
    EarnMoneyState,
    'adsWatchedTotal' | 'joinedWaincomesite' | 'joinedPremiumApps' | 'completedTaskIds' | 'bonusTasks'
  >,
  config: Pick<
    EarnMoneyConfig,
    'referMinAdsWatched' | 'referMinChannelsJoined' | 'referMinTasksCompleted'
  >
): boolean {
  const channelsDone = (state.joinedWaincomesite ? 1 : 0) + (state.joinedPremiumApps ? 1 : 0);
  const tasksDone =
    state.completedTaskIds?.length ?? state.bonusTasks.filter((t) => t.completed).length;

  return (
    state.adsWatchedTotal >= config.referMinAdsWatched &&
    channelsDone >= config.referMinChannelsJoined &&
    tasksDone >= config.referMinTasksCompleted
  );
}

export function createInitialEarnMoneyState(
  userId: string,
  userName: string,
  userAvatar: string,
  config: EarnMoneyConfig = DEFAULT_EARNMONEY_CONFIG
): EarnMoneyState {
  const dailyTotal = Math.max(1, Number(config.dailyAdsLimitPerUser) || DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser);
  const ceiling = Number((dailyTotal * (config.perAdViewReward || 0.01)).toFixed(4));
  const instantRefer =
    config.referMinAdsWatched === 0 &&
    config.referMinChannelsJoined === 0 &&
    config.referMinTasksCompleted === 0;

  return {
    userId,
    userName,
    userAvatar,
    isBlocked: false,
    totalBalance: 0,
    referBalance: 0,
    totalIncome: 0,
    totalWithdraw: 0,
    dailyAdsCompleted: 0,
    dailyAdsTotal: dailyTotal,
    nextSlotNumber: 1,
    dailyCeilingUsdt: ceiling,
    referralsInvited: 0,
    adsWatchedTotal: 0,
    totalReferrals: 0,
    activeReferrals: 0,
    pendingReferrals: 0,
    referralActivated: instantRefer,
    joinedWaincomesite: false,
    joinedPremiumApps: false,
    activateAdsDone: 0,
    completedTaskIds: [],
    taskCompletions: {},
    adSlotClaims: {},
    bonusTasks: config.tasks
      .filter((t) => t.active !== false)
      .map((t) => {
        const taskType = normalizeTaskType(t.taskType, t.badge);
        return { ...t, taskType, badge: taskType, completed: false };
      }),
    referralsList: [],
    withdrawHistory: [],
  };
}
