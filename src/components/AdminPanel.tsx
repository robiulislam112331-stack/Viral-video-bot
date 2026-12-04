import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  Ban,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Coins,
  Database,
  Edit3,
  Eye,
  EyeOff,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Mail,
  PlayCircle,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  Wallet,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_EARNMONEY_CONFIG,
  normalizeMonetagLink,
  normalizeTaskType,
  TASK_TYPES,
} from '../data/defaultEarnMoneyState';
import { ADMIN_EMAIL, auth, ensurePersistentAuthSession, testConnection } from '../lib/firebase';
import {
  adjustUserBalanceInFirestore,
  decideWithdrawalInFirestore,
  deleteTaskFromFirestore,
  ensureAdminConfigDocsSeeded,
  fetchAllAdminSnapshot,
  fetchAppConfigFromServer,
  fetchMonetagDirectLink,
  saveMonetagDirectLink,
  saveSettingsToFirestore,
  saveTaskToFirestore,
  subscribeToAdminUsers,
  subscribeToAdminWithdrawals,
  subscribeToAppConfig,
  toggleBlockUserInFirestore,
  toggleTaskActiveInFirestore,
} from '../lib/firestoreStore';
import type {
  AdminWithdrawalRecord,
  BonusTaskItem,
  DatabaseConnectionStatus,
  EarnMoneyConfig,
  EarnMoneyState,
  ReferBonusType,
  TaskType,
} from '../types/earnMoney';

type AdminTab =
  | 'dashboard'
  | 'settings'
  | 'withdraw_settings'
  | 'tasks'
  | 'users'
  | 'withdrawals';

function formatDateTime(iso?: string): string {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getRealDisplayName(user: EarnMoneyState): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  if (full) return full;
  if (user.userName && user.userName !== 'Earn Money User') return user.userName;
  if (user.username) return `@${user.username.replace(/^@+/, '')}`;
  return `User ${user.userId}`;
}

function getInitials(name: string): string {
  const parts = name.replace(/^@/, '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'TG';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export const AdminPanel: React.FC = () => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [adminEmailInput, setAdminEmailInput] = useState('');
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);

  const isAuthorizedAdmin = Boolean(
    firebaseUser && firebaseUser.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()
  );

  const [activeTab, setActiveTab] = useState<AdminTab>('settings');
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [currentConfig, setCurrentConfig] = useState<EarnMoneyConfig>(DEFAULT_EARNMONEY_CONFIG);
  const currentConfigRef = useRef<EarnMoneyConfig>(currentConfig);
  currentConfigRef.current = currentConfig;
  const initialConfigPopulatedRef = useRef(false);

  const [users, setUsers] = useState<EarnMoneyState[]>([]);
  const [rawWithdrawals, setRawWithdrawals] = useState<AdminWithdrawalRecord[]>([]);
  const [dbStatus, setDbStatus] = useState<DatabaseConnectionStatus | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Maintenance Mode State (Top of Admin Panel)
  const [maintenanceMode, setMaintenanceMode] = useState(DEFAULT_EARNMONEY_CONFIG.maintenanceMode);
  const [maintenanceMessage, setMaintenanceMessage] = useState(
    DEFAULT_EARNMONEY_CONFIG.maintenanceMessage
  );
  const [maintenanceAdminId, setMaintenanceAdminId] = useState(
    DEFAULT_EARNMONEY_CONFIG.maintenanceAdminId
  );
  const [maintenanceSavedMsg, setMaintenanceSavedMsg] = useState<string | null>(null);

  // General Bot Settings
  const [botName, setBotName] = useState(DEFAULT_EARNMONEY_CONFIG.botName);
  const [welcomeTitle, setWelcomeTitle] = useState(DEFAULT_EARNMONEY_CONFIG.welcomeTitle);
  const [welcomeSubtitle, setWelcomeSubtitle] = useState(DEFAULT_EARNMONEY_CONFIG.welcomeSubtitle);
  const [channel1Url, setChannel1Url] = useState(DEFAULT_EARNMONEY_CONFIG.channel1Url);
  const [channel2Url, setChannel2Url] = useState(DEFAULT_EARNMONEY_CONFIG.channel2Url);
  const [minWithdrawAmount, setMinWithdrawAmount] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.minWithdrawAmount)
  );
  const [maxWithdrawAmount, setMaxWithdrawAmount] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.maxWithdrawAmount)
  );
  const [withdrawRequiredAds, setWithdrawRequiredAds] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.withdrawRequiredAds)
  );
  const [withdrawFeePercent, setWithdrawFeePercent] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.withdrawFeePercent)
  );
  const [supportUsername, setSupportUsername] = useState(DEFAULT_EARNMONEY_CONFIG.supportUsername);
  const [generalSavedMsg, setGeneralSavedMsg] = useState<string | null>(null);
  const [withdrawSavedMsg, setWithdrawSavedMsg] = useState<string | null>(null);

  // 1. Refer System Settings
  const [referBonusAmount, setReferBonusAmount] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.referBonusAmount)
  );
  const [referMinAdsWatched, setReferMinAdsWatched] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.referMinAdsWatched)
  );
  const [referMinChannelsJoined, setReferMinChannelsJoined] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.referMinChannelsJoined)
  );
  const [referMinTasksCompleted, setReferMinTasksCompleted] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.referMinTasksCompleted)
  );
  const [referBonusType, setReferBonusType] = useState<ReferBonusType>(
    DEFAULT_EARNMONEY_CONFIG.referBonusType
  );
  const [maxReferPerUser, setMaxReferPerUser] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.maxReferPerUser)
  );
  const [referLinkFormat, setReferLinkFormat] = useState(DEFAULT_EARNMONEY_CONFIG.referLinkFormat);
  const [referSavedMsg, setReferSavedMsg] = useState<string | null>(null);

  // 2. Premium Ads Slot Settings
  const [premiumAdsEnabled, setPremiumAdsEnabled] = useState(
    DEFAULT_EARNMONEY_CONFIG.premiumAdsEnabled
  );
  const [premiumAdsBudget, setPremiumAdsBudget] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.premiumAdsBudget)
  );
  const [perAdViewReward, setPerAdViewReward] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.perAdViewReward)
  );
  const [dailyAdsLimitPerUser, setDailyAdsLimitPerUser] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser)
  );
  const [adsSlotPriceForAdvertiser, setAdsSlotPriceForAdvertiser] = useState(
    String(DEFAULT_EARNMONEY_CONFIG.adsSlotPriceForAdvertiser)
  );
  const [monetagDirectLink, setMonetagDirectLink] = useState(
    DEFAULT_EARNMONEY_CONFIG.monetagDirectLink || ''
  );
  const [adsSavedMsg, setAdsSavedMsg] = useState<string | null>(null);

  const [savingSection, setSavingSection] = useState<string | null>(null);

  // Task Management State
  const [tasks, setTasks] = useState<BonusTaskItem[]>([]);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('Daily');
  const [taskReward, setTaskReward] = useState('0.20');
  const [taskUrl, setTaskUrl] = useState('https://t.me/waincomesite');
  const [taskActive, setTaskActive] = useState(true);
  const [savingTask, setSavingTask] = useState(false);
  const [taskSavedMsg, setTaskSavedMsg] = useState<string | null>(null);

  // User Management State
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [balanceInputs, setBalanceInputs] = useState<Record<string, string>>({});
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [selectedUserIdForDetails, setSelectedUserIdForDetails] = useState<string | null>(null);
  const [userDetailsTab, setUserDetailsTab] = useState<
    'all' | 'tasks' | 'referrals' | 'withdrawals'
  >('all');
  const [brokenAvatars, setBrokenAvatars] = useState<Record<string, boolean>>({});

  const selectedUserForDetails = useMemo(
    () =>
      selectedUserIdForDetails
        ? users.find((u) => u.userId === selectedUserIdForDetails) ?? null
        : null,
    [users, selectedUserIdForDetails]
  );

  // Withdraw Management State
  const [wdFilter, setWdFilter] = useState<'all' | 'Pending' | 'Completed' | 'Rejected'>('all');
  const [busyWdId, setBusyWdId] = useState<string | null>(null);

  const withdrawals = useMemo<AdminWithdrawalRecord[]>(() => {
    const userMap = new Map(users.map((u) => [u.userId, u]));
    return rawWithdrawals.map((w) => {
      const userRec = userMap.get(w.userId);
      return {
        ...w,
        userName: w.userName || userRec?.userName || `User ${w.userId}`,
        userBalance: userRec?.totalBalance ?? w.userBalance ?? 0,
      };
    });
  }, [rawWithdrawals, users]);

  const selectedUserDetailsSummary = useMemo(() => {
    if (!selectedUserForDetails) return null;

    // 1. Completed tasks list & task earnings
    const taskLookup = new Map<string, BonusTaskItem>();
    for (const t of tasks) {
      taskLookup.set(t.id, t);
    }
    for (const t of selectedUserForDetails.bonusTasks || []) {
      if (!taskLookup.has(t.id)) {
        taskLookup.set(t.id, t);
      }
    }

    const completionsMap = selectedUserForDetails.taskCompletions || {};
    const completedIdsSet = new Set<string>(selectedUserForDetails.completedTaskIds || []);
    for (const key of Object.keys(completionsMap)) {
      if (!key.endsWith('__count') && !key.endsWith('__earned') && key.trim()) {
        completedIdsSet.add(key);
      }
    }

    const completedTasksList = Array.from(completedIdsSet).map((taskId) => {
      const meta = taskLookup.get(taskId);
      const taskTypeLabel = meta
        ? normalizeTaskType(meta.taskType, meta.badge)
        : 'Task';
      const unitReward = meta?.rewardUsdt ?? 0;
      const rawCount = completionsMap[`${taskId}__count`];
      const count = typeof rawCount === 'number' && rawCount >= 1 ? Math.floor(rawCount) : 1;
      const rawEarned = completionsMap[`${taskId}__earned`];
      const earnedUsdt =
        typeof rawEarned === 'number' && rawEarned >= 0
          ? Number(rawEarned.toFixed(4))
          : Number((unitReward * count).toFixed(4));
      const lastCompletedAt =
        typeof completionsMap[taskId] === 'number'
          ? completionsMap[taskId]
          : meta?.lastCompletedAt;

      return {
        id: taskId,
        title: meta?.title || `Task (${taskId})`,
        taskType: taskTypeLabel,
        unitReward,
        count,
        earnedUsdt,
        lastCompletedAt,
      };
    });

    completedTasksList.sort((a, b) => (b.lastCompletedAt || 0) - (a.lastCompletedAt || 0));

    const totalTasksCompleted = Math.max(
      selectedUserForDetails.tasksCompletedCount ?? 0,
      completedTasksList.reduce((sum, item) => sum + item.count, 0)
    );
    const tasksEarnings = Number(
      completedTasksList.reduce((sum, item) => sum + item.earnedUsdt, 0).toFixed(4)
    );

    // 2. Referrals list
    const referralMap = new Map<
      string,
      {
        id: string;
        name: string;
        username?: string;
        status: 'Active' | 'Pending';
        rewardUsdt: number;
        joinedAt?: string;
      }
    >();

    for (const r of selectedUserForDetails.referralsList || []) {
      const key = String(r.id || '').trim() || `${r.username || 'ref'}_${referralMap.size}`;
      const cleanRefUser = (r.username || '').replace(/^@+/, '');
      referralMap.set(key, {
        id: key,
        name: cleanRefUser ? `@${cleanRefUser}` : `User ${key}`,
        username: cleanRefUser || undefined,
        status: r.status === 'ACTIVE' ? 'Active' : 'Pending',
        rewardUsdt: typeof r.rewardUsdt === 'number' ? r.rewardUsdt : 0,
      });
    }

    for (const candidate of users) {
      if (candidate.referredBy === selectedUserForDetails.userId) {
        const existing = referralMap.get(candidate.userId);
        const isActive = Boolean(candidate.referralActivated);
        referralMap.set(candidate.userId, {
          id: candidate.userId,
          name: getRealDisplayName(candidate),
          username: candidate.username,
          status: existing?.status === 'Active' || isActive ? 'Active' : 'Pending',
          rewardUsdt:
            existing?.rewardUsdt ??
            (isActive ? currentConfig.referBonusAmount : 0),
          joinedAt: candidate.joinedAt,
        });
      }
    }

    const referredUsersList = Array.from(referralMap.values());
    const totalReferralsCount = Math.max(
      selectedUserForDetails.totalReferrals || 0,
      referredUsersList.length
    );

    // 3. Withdrawals list & total amount
    const wdMap = new Map<
      string,
      {
        id: string;
        amountUsdt: number;
        address: string;
        date: string;
        status: 'Pending' | 'Completed' | 'Rejected';
      }
    >();

    for (const w of selectedUserForDetails.withdrawHistory || []) {
      wdMap.set(w.id, {
        id: w.id,
        amountUsdt: w.amountUsdt,
        address: w.address,
        date: w.date,
        status: w.status,
      });
    }
    for (const w of withdrawals) {
      if (w.userId === selectedUserForDetails.userId) {
        wdMap.set(w.id, {
          id: w.id,
          amountUsdt: w.amountUsdt,
          address: w.address,
          date: w.date,
          status: w.status,
        });
      }
    }

    const userWithdrawsList = Array.from(wdMap.values());
    const nonRejectedWithdrawSum = Number(
      userWithdrawsList
        .filter((w) => w.status !== 'Rejected')
        .reduce((sum, w) => sum + (w.amountUsdt || 0), 0)
        .toFixed(4)
    );
    const totalWithdrawAmount = Math.max(
      selectedUserForDetails.totalWithdraw || 0,
      nonRejectedWithdrawSum
    );

    // 4. Separate earnings breakdown
    const referralEarnings = Number((selectedUserForDetails.referBalance || 0).toFixed(4));
    const adsEarnings = Math.max(
      0,
      Number(
        ((selectedUserForDetails.totalIncome || 0) - referralEarnings - tasksEarnings).toFixed(4)
      )
    );

    return {
      completedTasksList,
      totalTasksCompleted,
      referredUsersList,
      totalReferralsCount,
      userWithdrawsList,
      totalWithdrawCount: userWithdrawsList.length,
      totalWithdrawAmount,
      tasksEarnings,
      referralEarnings,
      adsEarnings,
    };
  }, [selectedUserForDetails, tasks, users, withdrawals, currentConfig.referBonusAmount]);

  const stats = useMemo(() => {
    const pendingWithdrawals = withdrawals.filter((w) => w.status === 'Pending').length;
    const totalWithdrawAmount = Number(
      users.reduce((acc, u) => acc + (u.totalWithdraw || 0), 0).toFixed(4)
    );
    return {
      totalUsers: users.length,
      activeUsers: users.filter((u) => !u.isBlocked).length,
      blockedUsers: users.filter((u) => Boolean(u.isBlocked)).length,
      totalTasks: tasks.length,
      activeTasks: tasks.filter((t) => t.active !== false).length,
      pendingWithdrawals,
      totalWithdrawAmount,
    };
  }, [tasks, users, withdrawals]);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setBanner({ type, text });
    window.setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 3500);
  };

  const applyConfigToForm = useCallback((cfg: EarnMoneyConfig) => {
    setBotName(cfg.botName);
    setWelcomeTitle(cfg.welcomeTitle);
    setWelcomeSubtitle(cfg.welcomeSubtitle);
    setChannel1Url(cfg.channel1Url);
    setChannel2Url(cfg.channel2Url);
    setMinWithdrawAmount(
      String(cfg.minWithdrawAmount ?? DEFAULT_EARNMONEY_CONFIG.minWithdrawAmount)
    );
    setMaxWithdrawAmount(
      String(cfg.maxWithdrawAmount ?? DEFAULT_EARNMONEY_CONFIG.maxWithdrawAmount)
    );
    setWithdrawRequiredAds(
      String(cfg.withdrawRequiredAds ?? DEFAULT_EARNMONEY_CONFIG.withdrawRequiredAds)
    );
    setWithdrawFeePercent(
      String(cfg.withdrawFeePercent ?? DEFAULT_EARNMONEY_CONFIG.withdrawFeePercent)
    );
    setSupportUsername(cfg.supportUsername);

    setReferBonusAmount(String(cfg.referBonusAmount));
    setReferMinAdsWatched(String(cfg.referMinAdsWatched ?? 0));
    setReferMinChannelsJoined(String(cfg.referMinChannelsJoined ?? 0));
    setReferMinTasksCompleted(String(cfg.referMinTasksCompleted ?? 0));
    setReferBonusType(cfg.referBonusType || 'after_activation');
    setMaxReferPerUser(String(cfg.maxReferPerUser ?? 0));
    setReferLinkFormat(cfg.referLinkFormat || DEFAULT_EARNMONEY_CONFIG.referLinkFormat);

    setPremiumAdsEnabled(cfg.premiumAdsEnabled !== false);
    setPremiumAdsBudget(String(cfg.premiumAdsBudget ?? 100));
    setPerAdViewReward(String(cfg.perAdViewReward ?? 0.01));
    setDailyAdsLimitPerUser(
      String(cfg.dailyAdsLimitPerUser ?? DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser)
    );
    setAdsSlotPriceForAdvertiser(String(cfg.adsSlotPriceForAdvertiser ?? 5));
    const resolvedDirect =
      normalizeMonetagLink(cfg.monetagDirectLink) || normalizeMonetagLink(cfg.monetagLink);
    setMonetagDirectLink(resolvedDirect);

    setMaintenanceMode(Boolean(cfg.maintenanceMode));
    setMaintenanceMessage(cfg.maintenanceMessage || DEFAULT_EARNMONEY_CONFIG.maintenanceMessage);
    setMaintenanceAdminId(cfg.maintenanceAdminId || '');

    setTasks(Array.isArray(cfg.tasks) ? cfg.tasks : []);
  }, []);

  const checkFirestoreConnection = useCallback(async () => {
    const res = await testConnection();
    setDbStatus({
      connected: res.ok,
      provider: 'Firebase Firestore',
      configured: true,
      error: res.error,
    });
    return res.ok;
  }, []);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthChecked(true);
    });
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    if (!authChecked || !isAuthorizedAdmin) return;

    let active = true;
    setLoadingOverview(true);
    initialConfigPopulatedRef.current = false;

    void checkFirestoreConnection().then(async (ok) => {
      if (!active || !ok) {
        if (active) setLoadingOverview(false);
        return;
      }
      await ensureAdminConfigDocsSeeded();
      if (active) setLoadingOverview(false);
    });

    void fetchMonetagDirectLink().then((link) => {
      if (!active || !link) return;
      setMonetagDirectLink((prev) => prev || link);
      setCurrentConfig((prev) => {
        const resolved =
          normalizeMonetagLink(prev.monetagDirectLink) ||
          normalizeMonetagLink(prev.monetagLink) ||
          link;
        return {
          ...prev,
          monetagLink: resolved,
          monetagDirectLink: resolved,
        };
      });
    });

    const unsubConfig = subscribeToAppConfig(
      true,
      (cfg, meta) => {
        setCurrentConfig((prev) => {
          const resolved =
            normalizeMonetagLink(cfg.monetagDirectLink) ||
            normalizeMonetagLink(cfg.monetagLink) ||
            normalizeMonetagLink(prev.monetagDirectLink) ||
            '';
          return {
            ...cfg,
            monetagLink: resolved,
            monetagDirectLink: resolved,
          };
        });
        setTasks(Array.isArray(cfg.tasks) ? cfg.tasks : []);
        if (!initialConfigPopulatedRef.current) {
          applyConfigToForm(cfg);
          if (meta?.settingsLoaded && meta?.adsConfigLoaded) {
            initialConfigPopulatedRef.current = true;
          }
        } else {
          setPremiumAdsBudget(String(cfg.premiumAdsBudget ?? 100));
        }
        setDbStatus({
          connected: true,
          provider: 'Firebase Firestore',
          configured: true,
        });
      },
      (err) => {
        setDbStatus({
          connected: false,
          provider: 'Firebase Firestore',
          configured: true,
          error: err instanceof Error ? err.message : 'Unable to reach Firebase Firestore.',
        });
      }
    );

    const unsubUsers = subscribeToAdminUsers(currentConfigRef.current, (nextUsers) => {
      setUsers(nextUsers);
    });

    const unsubWithdrawals = subscribeToAdminWithdrawals(new Map(), (nextWd) => {
      setRawWithdrawals(nextWd);
    });

    return () => {
      active = false;
      unsubConfig();
      unsubUsers();
      unsubWithdrawals();
    };
  }, [authChecked, isAuthorizedAdmin, applyConfigToForm, checkFirestoreConnection]);

  const fetchOverview = useCallback(async () => {
    if (!isAuthorizedAdmin) return;
    setLoadingOverview(true);
    try {
      const ok = await checkFirestoreConnection();
      if (!ok) {
        showToast('err', 'Unable to reach Firebase Firestore.');
        return;
      }
      await ensureAdminConfigDocsSeeded();
      const [serverCfg, fallbackDirect, snapshot] = await Promise.all([
        fetchAppConfigFromServer(true),
        fetchMonetagDirectLink(),
        fetchAllAdminSnapshot(currentConfigRef.current),
      ]);
      const resolvedDirect =
        normalizeMonetagLink(serverCfg.monetagDirectLink) ||
        normalizeMonetagLink(serverCfg.monetagLink) ||
        fallbackDirect ||
        '';
      const mergedCfg: EarnMoneyConfig = {
        ...serverCfg,
        monetagLink: resolvedDirect,
        monetagDirectLink: resolvedDirect,
      };
      setCurrentConfig(mergedCfg);
      applyConfigToForm(mergedCfg);
      setUsers(snapshot.users);
      setRawWithdrawals(snapshot.withdrawals);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Unable to refresh Firestore data.');
    } finally {
      setLoadingOverview(false);
    }
  }, [isAuthorizedAdmin, applyConfigToForm, checkFirestoreConnection]);

  const handleAdminEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = adminEmailInput.trim();
    if (!cleanEmail || !adminPasswordInput) {
      setAuthError('Enter your admin email and password.');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    try {
      await ensurePersistentAuthSession();
      await signInWithEmailAndPassword(auth, cleanEmail, adminPasswordInput);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code || '')
          : '';
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/user-not-found' ||
        code === 'auth/wrong-password'
      ) {
        setAuthError('Invalid admin email or password.');
      } else if (code === 'auth/operation-not-allowed') {
        setAuthError('Enable Email/Password sign-in in Firebase Console Authentication.');
      } else {
        setAuthError(
          err instanceof Error ? err.message : 'Admin login failed. Please try again.'
        );
      }
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    await signOut(auth);
  };

  // --- Shared Settings Persistence ---
  const saveConfigPayload = async (
    sectionKey: 'maintenance' | 'general' | 'refer' | 'ads' | 'withdraw',
    payload: Partial<EarnMoneyConfig>
  ) => {
    if (!isAuthorizedAdmin) return;
    setSavingSection(sectionKey);
    if (sectionKey === 'maintenance') setMaintenanceSavedMsg(null);
    if (sectionKey === 'general') setGeneralSavedMsg(null);
    if (sectionKey === 'refer') setReferSavedMsg(null);
    if (sectionKey === 'ads') setAdsSavedMsg(null);
    if (sectionKey === 'withdraw') setWithdrawSavedMsg(null);

    try {
      const updated = await saveSettingsToFirestore(currentConfigRef.current, payload);
      setCurrentConfig(updated);
      applyConfigToForm(updated);
      setDbStatus({ connected: true, provider: 'Firebase Firestore', configured: true });
      if (sectionKey === 'maintenance') setMaintenanceSavedMsg('Saved Successfully');
      if (sectionKey === 'general') setGeneralSavedMsg('Saved Successfully');
      if (sectionKey === 'refer') setReferSavedMsg('Saved Successfully');
      if (sectionKey === 'ads') setAdsSavedMsg('Saved Successfully');
      if (sectionKey === 'withdraw') setWithdrawSavedMsg('Saved Successfully');
      showToast('ok', 'Saved Successfully');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to save settings to Firestore.');
    } finally {
      setSavingSection(null);
    }
  };

  const handleSaveMaintenance = (e: React.FormEvent) => {
    e.preventDefault();
    if (!maintenanceMessage.trim()) {
      showToast('err', 'Maintenance Message cannot be empty.');
      return;
    }
    void saveConfigPayload('maintenance', {
      maintenanceMode,
      maintenanceMessage: maintenanceMessage.trim(),
      maintenanceAdminId: maintenanceAdminId.trim(),
    });
  };

  const handleSaveGeneral = (e: React.FormEvent) => {
    e.preventDefault();
    if (!botName.trim() || !welcomeTitle.trim() || !welcomeSubtitle.trim()) {
      showToast('err', 'Bot Name, Welcome Title, and Welcome Subtitle are required.');
      return;
    }
    if (!isValidHttpUrl(channel1Url) || !isValidHttpUrl(channel2Url)) {
      showToast('err', 'Channel 1 and Channel 2 links must be valid http/https URLs.');
      return;
    }
    const parsedMin = Number.parseFloat(minWithdrawAmount);
    if (!Number.isFinite(parsedMin) || parsedMin < 0) {
      showToast('err', 'Minimum Withdraw Amount must be 0 or higher.');
      return;
    }
    const cleanSupport = supportUsername.trim();
    void saveConfigPayload('general', {
      botName: botName.trim(),
      welcomeTitle: welcomeTitle.trim(),
      welcomeSubtitle: welcomeSubtitle.trim(),
      channel1Url: channel1Url.trim(),
      channel2Url: channel2Url.trim(),
      minWithdrawAmount: parsedMin,
      supportUsername:
        cleanSupport.startsWith('@') || cleanSupport.startsWith('http')
          ? cleanSupport
          : `@${cleanSupport}`,
    });
  };

  const handleSaveWithdraw = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedRequiredAds = Number.parseInt(withdrawRequiredAds || '0', 10);
    const parsedMin = Number.parseFloat(minWithdrawAmount);
    const parsedMax = maxWithdrawAmount.trim() === '' ? 0 : Number.parseFloat(maxWithdrawAmount);
    const parsedFee = withdrawFeePercent.trim() === '' ? 0 : Number.parseFloat(withdrawFeePercent);

    if (!Number.isFinite(parsedRequiredAds) || parsedRequiredAds < 0) {
      showToast('err', 'Required Ads to Unlock Withdraw must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(parsedMin) || parsedMin < 0) {
      showToast('err', 'Minimum Withdraw Amount must be 0 or higher.');
      return;
    }
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      showToast('err', 'Maximum Withdraw Amount must be 0 or higher.');
      return;
    }
    if (parsedMax > 0 && parsedMax < parsedMin) {
      showToast(
        'err',
        'Maximum Withdraw Amount must be 0 (unlimited) or >= Minimum Withdraw Amount.'
      );
      return;
    }
    if (!Number.isFinite(parsedFee) || parsedFee < 0 || parsedFee > 100) {
      showToast('err', 'Withdraw Fee % must be between 0 and 100.');
      return;
    }

    void saveConfigPayload('withdraw', {
      withdrawRequiredAds: parsedRequiredAds,
      minWithdrawAmount: parsedMin,
      maxWithdrawAmount: parsedMax,
      withdrawFeePercent: parsedFee,
    });
  };

  const handleSaveRefer = (e: React.FormEvent) => {
    e.preventDefault();
    const formattedRefUrl = referLinkFormat.trim().replace(/\[USER_ID\]|\{USER_ID\}/gi, '12345');
    if (!isValidHttpUrl(formattedRefUrl)) {
      showToast('err', 'Refer Link Format must be a valid http/https URL.');
      return;
    }
    void saveConfigPayload('refer', {
      referBonusAmount: Number.parseFloat(referBonusAmount),
      referMinAdsWatched: Number.parseInt(referMinAdsWatched || '0', 10),
      referMinChannelsJoined: Number.parseInt(referMinChannelsJoined || '0', 10),
      referMinTasksCompleted: Number.parseInt(referMinTasksCompleted || '0', 10),
      referBonusType,
      maxReferPerUser: Number.parseInt(maxReferPerUser || '0', 10),
      referLinkFormat: referLinkFormat.trim(),
    });
  };

  const handleSaveAds = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedLimit = Number.parseInt(
      dailyAdsLimitPerUser || String(DEFAULT_EARNMONEY_CONFIG.dailyAdsLimitPerUser),
      10
    );
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 1000) {
      showToast('err', 'Total Daily Ad Slots must be between 1 and 1000.');
      return;
    }
    const cleanDirectLink = monetagDirectLink.trim();
    if (cleanDirectLink && !isValidHttpUrl(cleanDirectLink)) {
      showToast('err', 'Monetag Direct Link must be a valid http/https URL.');
      return;
    }

    try {
      let savedDirectLink = cleanDirectLink;
      try {
        savedDirectLink = await saveMonetagDirectLink(cleanDirectLink);
      } catch (err) {
        console.warn('[Admin] Server fallback file write skipped:', err);
      }
      setMonetagDirectLink(savedDirectLink);
      await saveConfigPayload('ads', {
        premiumAdsEnabled,
        premiumAdsBudget: Number.parseFloat(premiumAdsBudget),
        perAdViewReward: Number.parseFloat(perAdViewReward),
        perAdClickReward: 0,
        dailyAdsLimitPerUser: parsedLimit,
        adsSlotPriceForAdvertiser: Number.parseFloat(adsSlotPriceForAdvertiser),
        monetagLink: savedDirectLink,
        monetagDirectLink: savedDirectLink,
      });
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to save Premium Ads Settings.');
    }
  };

  // --- Task Management Handlers ---
  const resetTaskForm = () => {
    setEditingTaskId(null);
    setTaskTitle('');
    setTaskType('Daily');
    setTaskReward('0.20');
    setTaskUrl(channel1Url || 'https://t.me/waincomesite');
    setTaskActive(true);
  };

  const handleEditTaskClick = (task: BonusTaskItem) => {
    setEditingTaskId(task.id);
    setTaskTitle(task.title);
    setTaskType(normalizeTaskType(task.taskType, task.badge));
    setTaskReward(String(task.rewardUsdt));
    setTaskUrl(task.url || '');
    setTaskActive(task.active !== false);
    setTaskSavedMsg(null);
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin) return;
    const cleanTitle = taskTitle.trim();
    const parsedReward = Number.parseFloat(taskReward);
    const cleanUrl = taskUrl.trim();

    if (cleanTitle.length < 2) {
      showToast('err', 'Task title is required.');
      return;
    }
    if (!Number.isFinite(parsedReward) || parsedReward <= 0 || parsedReward > 1000) {
      showToast('err', 'Task reward must be greater than 0.');
      return;
    }
    if (!isValidHttpUrl(cleanUrl)) {
      showToast('err', 'Valid http/https Task URL is required.');
      return;
    }

    setSavingTask(true);
    setTaskSavedMsg(null);
    try {
      await saveTaskToFirestore({
        id: editingTaskId || undefined,
        title: cleanTitle,
        taskType,
        rewardUsdt: parsedReward,
        url: cleanUrl,
        active: taskActive,
      });
      resetTaskForm();
      setTaskSavedMsg('Saved Successfully');
      showToast('ok', 'Saved Successfully');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to save task.');
    } finally {
      setSavingTask(false);
    }
  };

  const handleToggleTask = async (task: BonusTaskItem) => {
    if (!isAuthorizedAdmin) return;
    const nextActive = task.active === false;
    try {
      await toggleTaskActiveInFirestore(task, nextActive);
      showToast('ok', `Task ${nextActive ? 'enabled' : 'disabled'}.`);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not update task status.');
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (!isAuthorizedAdmin) return;
    try {
      await deleteTaskFromFirestore(taskId);
      if (editingTaskId === taskId) resetTaskForm();
      showToast('ok', 'Task deleted successfully.');
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Could not delete task.');
    }
  };

  // --- User Management Handlers ---
  const filteredUsers = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) => {
      const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').toLowerCase();
      const uname = (u.username || '').replace(/^@+/, '').toLowerCase();
      return (
        u.userId.toLowerCase().includes(q) ||
        u.userName.toLowerCase().includes(q) ||
        fullName.includes(q) ||
        uname.includes(q) ||
        (uname && `@${uname}`.includes(q))
      );
    });
  }, [userSearchQuery, users]);

  const handleAdjustBalance = async (uid: string, action: 'add' | 'cut') => {
    if (!isAuthorizedAdmin) return;
    const rawVal = balanceInputs[uid] ?? '1.00';
    const amount = Number.parseFloat(rawVal);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('err', 'Enter a valid positive USDT amount.');
      return;
    }

    setBusyUserId(uid);
    try {
      await adjustUserBalanceInFirestore(uid, action, amount);
      showToast(
        'ok',
        `${action === 'add' ? 'Added' : 'Deducted'} ${amount.toFixed(2)} USDT for user ${uid}.`
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Balance update failed.');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleBlockUser = async (user: EarnMoneyState) => {
    if (!isAuthorizedAdmin) return;
    const nextBlocked = !user.isBlocked;
    setBusyUserId(user.userId);
    try {
      await toggleBlockUserInFirestore(user.userId, nextBlocked);
      showToast('ok', `User ${user.userId} ${nextBlocked ? 'blocked' : 'unblocked'}.`);
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to update block status.');
    } finally {
      setBusyUserId(null);
    }
  };

  // --- Withdraw Management Handlers ---
  const filteredWithdrawals = useMemo(() => {
    if (wdFilter === 'all') return withdrawals;
    return withdrawals.filter((w) => w.status === wdFilter);
  }, [wdFilter, withdrawals]);

  const handleDecideWithdrawal = async (
    record: AdminWithdrawalRecord,
    decision: 'approve' | 'reject'
  ) => {
    if (!isAuthorizedAdmin) return;
    setBusyWdId(record.id);
    try {
      await decideWithdrawalInFirestore(record, decision);
      showToast(
        'ok',
        decision === 'approve'
          ? `Approved ${record.amountUsdt.toFixed(2)} USDT withdrawal for ${record.userId}.`
          : `Rejected & refunded ${record.amountUsdt.toFixed(2)} USDT to ${record.userId}.`
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to process withdrawal.');
    } finally {
      setBusyWdId(null);
    }
  };

  // --- Render Auth Gate ---
  if (!authChecked) {
    return (
      <div className="admin-scifi-shell min-h-screen flex items-center justify-center p-4">
        <div className="admin-card rounded-2xl px-6 py-4 flex items-center gap-3 text-sm font-semibold text-orange-200">
          <Loader2 className="w-5 h-5 animate-spin text-orange-400" />
          <span>Checking Firebase Admin Session...</span>
        </div>
      </div>
    );
  }

  if (!firebaseUser || !isAuthorizedAdmin) {
    return (
      <div className="admin-scifi-shell min-h-screen flex items-center justify-center p-4">
        <div className="admin-card w-full max-w-md rounded-2xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-orange-500/25 to-amber-500/10 border border-orange-500/45 flex items-center justify-center text-orange-400 shadow-[0_0_20px_rgba(249,115,22,0.25)]">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-orange-400">
                Earn Money Control
              </p>
              <h1 className="admin-heading text-2xl font-bold text-white">
                {firebaseUser ? 'Admin Access Restricted' : 'Admin Login'}
              </h1>
            </div>
          </div>

          {firebaseUser ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-red-500/10 border border-red-500/35 p-3.5 text-xs text-red-200 space-y-1">
                <p className="font-bold">Signed in as {firebaseUser.email || 'Unknown user'}</p>
                <p>
                  Only the authorized administrator account can access this Firebase Admin Panel.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="admin-btn-danger w-full py-3 rounded-xl font-bold text-sm flex items-center justify-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out &amp; Switch Account</span>
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleAdminEmailLogin(e)} className="space-y-4">
              <p className="text-xs leading-relaxed text-zinc-400">
                Sign in with your administrator Email and Password to manage live Firebase
                Firestore settings, tasks, users, and BEP20 withdrawals.
              </p>

              <div>
                <label
                  htmlFor="admin-login-email"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Admin Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-orange-400/70 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-login-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={adminEmailInput}
                    disabled={authLoading}
                    onChange={(e) => {
                      setAdminEmailInput(e.target.value);
                      if (authError) setAuthError(null);
                    }}
                    placeholder="admin@example.com"
                    className="admin-input w-full pl-10 pr-3.5 py-2.5 rounded-xl text-sm"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="admin-login-password"
                  className="block text-xs font-semibold text-zinc-300 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-orange-400/70 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-login-password"
                    type={showAdminPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={adminPasswordInput}
                    disabled={authLoading}
                    onChange={(e) => {
                      setAdminPasswordInput(e.target.value);
                      if (authError) setAuthError(null);
                    }}
                    placeholder="Enter admin password"
                    className="admin-input w-full pl-10 pr-10 py-2.5 rounded-xl text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminPassword((prev) => !prev)}
                    aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-zinc-400 hover:text-orange-300 transition-colors"
                  >
                    {showAdminPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              {authError && (
                <div className="flex items-center gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={authLoading}
                className="admin-btn-primary w-full py-3.5 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center justify-center gap-2"
              >
                {authLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>{authLoading ? 'Signing in...' : 'Login to Admin Panel'}</span>
              </button>
            </form>
          )}

          <div className="pt-4 border-t border-orange-500/20 flex items-center justify-between text-xs text-zinc-500">
            <a href="/" className="hover:text-orange-400 transition-colors">
              &larr; Back to Mini App
            </a>
            <span className="font-mono text-[11px] text-orange-400/70">/admin</span>
          </div>
        </div>
      </div>
    );
  }

  const adsBudgetEmpty = !premiumAdsEnabled || Number.parseFloat(premiumAdsBudget || '0') <= 0;
  const activeRatioPct =
    stats.totalUsers > 0 ? Math.min(100, Math.round((stats.activeUsers / stats.totalUsers) * 100)) : 0;
  const budgetBarPct = adsBudgetEmpty
    ? 0
    : Math.min(100, Math.max(14, Math.round(Number(premiumAdsBudget || 0))));
  const pendingBarPct =
    withdrawals.length > 0
      ? Math.min(100, Math.round((stats.pendingWithdrawals / withdrawals.length) * 100))
      : stats.pendingWithdrawals > 0
        ? 45
        : 0;
  const completedWithdrawCount = withdrawals.filter((w) => w.status === 'Completed').length;
  const paidBarPct =
    withdrawals.length > 0
      ? Math.min(100, Math.round((completedWithdrawCount / withdrawals.length) * 100))
      : stats.totalWithdrawAmount > 0
        ? 100
        : 0;

  const navItems: {
    id: AdminTab;
    code: string;
    label: string;
    count?: number;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'dashboard',
      code: '01',
      label: 'Dashboard',
      icon: <LayoutDashboard className="w-4 h-4" />,
    },
    {
      id: 'settings',
      code: '02',
      label: 'Settings',
      icon: <Settings className="w-4 h-4" />,
    },
    {
      id: 'withdraw_settings',
      code: '03',
      label: 'Withdraw Settings',
      icon: <ShieldCheck className="w-4 h-4" />,
    },
    {
      id: 'tasks',
      code: '04',
      label: 'Tasks',
      count: stats.totalTasks,
      icon: <ClipboardList className="w-4 h-4" />,
    },
    {
      id: 'users',
      code: '05',
      label: 'Users',
      count: stats.totalUsers,
      icon: <Users className="w-4 h-4" />,
    },
    {
      id: 'withdrawals',
      code: '06',
      label: 'Withdraws',
      count: stats.pendingWithdrawals,
      icon: <Wallet className="w-4 h-4" />,
    },
  ];

  return (
    <div className="admin-scifi-shell min-h-screen flex flex-col">
      {/* Top Control Header */}
      <header className="sticky top-0 z-30 border-b border-orange-500/25 bg-[#06070B]/92 backdrop-blur-md shadow-[0_4px_24px_rgba(0,0,0,0.6)]">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-[#090A0F] shadow-[0_0_20px_rgba(249,115,22,0.45)] shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="admin-heading text-lg sm:text-xl font-bold text-white truncate">
                {botName || 'Earn Money'}
              </h1>
              <p className="text-[11px] text-orange-300/75 truncate">
                Admin Control Center &middot; Live Firebase Firestore
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            {dbStatus && (
              <div
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 whitespace-nowrap ${
                  dbStatus.connected
                    ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                    : 'bg-red-500/15 border-red-500/45 text-red-300'
                }`}
              >
                <Database className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {dbStatus.connected
                    ? 'Database: Connected'
                    : 'Connect Database to Save Permanently'}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void fetchOverview()}
              disabled={loadingOverview}
              className="admin-btn-ghost px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <a
              href="/"
              className="admin-btn-ghost px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0"
            >
              Open Bot
            </a>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="admin-btn-danger p-2 rounded-xl shrink-0"
              aria-label="Logout"
              title={firebaseUser.email || 'Sign Out'}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Scrollable Tab Bar */}
        <nav
          aria-label="Admin sections mobile"
          className="lg:hidden border-t border-orange-500/15 px-3 py-2 flex items-center gap-2 overflow-x-auto no-scrollbar bg-[#07090E]/95"
        >
          {navItems.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all duration-200 ${
                  isActive
                    ? 'bg-gradient-to-r from-orange-500/30 to-amber-500/15 border border-orange-500/70 text-orange-200 shadow-[0_0_16px_rgba(249,115,22,0.28)]'
                    : 'bg-[#0C0F16] border border-orange-500/15 text-zinc-400 hover:text-orange-200 hover:border-orange-500/35'
                }`}
              >
                <span className="font-mono text-[10px] text-orange-400/90">{tab.code} //</span>
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="font-mono text-[10px] text-orange-300/90">({tab.count})</span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Toast Banner */}
      {banner && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm">
          <div
            className={`flex items-center gap-2.5 px-4 py-3 rounded-xl border shadow-2xl text-xs font-bold backdrop-blur-md ${
              banner.type === 'ok'
                ? 'bg-[#061810]/95 border-emerald-500/50 text-emerald-200 shadow-[0_0_24px_rgba(16,185,129,0.25)]'
                : 'bg-[#1A0808]/95 border-red-500/50 text-red-200 shadow-[0_0_24px_rgba(239,68,68,0.25)]'
            }`}
          >
            {banner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        </div>
      )}

      {/* Workspace Shell: Left Sidebar + Main Viewport */}
      <div className="mx-auto w-full max-w-[1440px] flex-1 flex">
        {/* Desktop Left Sidebar */}
        <aside
          aria-label="Admin sections"
          className="hidden lg:flex lg:flex-col lg:w-64 xl:w-72 shrink-0 border-r border-orange-500/20 bg-[#07090E]/90 backdrop-blur-md sticky top-[65px] h-[calc(100vh-65px)] p-4 justify-between"
        >
          <div className="space-y-1.5">
            <p className="px-3 pb-2 font-mono text-[10px] uppercase tracking-[0.2em] text-orange-400/75">
              Navigation Matrix
            </p>
            {navItems.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-all duration-200 ${
                    isActive
                      ? 'bg-gradient-to-r from-orange-500/25 via-amber-500/12 to-transparent border-orange-500/65 text-orange-200 shadow-[0_0_20px_rgba(249,115,22,0.22)]'
                      : 'border-transparent text-zinc-400 hover:text-orange-100 hover:bg-orange-500/10 hover:border-orange-500/25'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`shrink-0 ${isActive ? 'text-orange-400' : 'text-zinc-500'}`}
                    >
                      {tab.icon}
                    </span>
                    <span className="font-mono text-xs font-bold tracking-wide truncate">
                      {tab.code} // {tab.label}
                    </span>
                  </span>
                  {tab.count !== undefined && (
                    <span
                      className={`font-mono text-[11px] font-bold tabular-nums shrink-0 ${
                        isActive ? 'text-orange-300' : 'text-zinc-500'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="admin-subpanel rounded-xl p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Operator</span>
              <span className="font-mono text-[11px] font-semibold text-orange-300 truncate max-w-[130px]">
                {firebaseUser.email || 'Admin'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Firebase Sync</span>
              <span className="font-mono text-[11px] font-bold text-emerald-400">
                {dbStatus?.connected ? 'LIVE' : 'OFFLINE'}
              </span>
            </div>
          </div>
        </aside>

        {/* Main Content Viewport */}
        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 pt-6 pb-20 space-y-6">
          {dbStatus && !dbStatus.connected && (
            <section className="rounded-2xl border border-red-500/50 bg-red-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[0_0_24px_rgba(239,68,68,0.15)]">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="admin-heading text-sm font-extrabold text-red-200">
                    Connect Database to Save Permanently
                  </p>
                  <p className="text-xs text-red-300/90">
                    {dbStatus.error ||
                      'Unable to reach Firebase Firestore. Verify your Firebase config and Firestore security rules.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void fetchOverview()}
                className="admin-btn-danger px-3.5 py-2 rounded-xl text-xs font-bold shrink-0"
              >
                Recheck Connection
              </button>
            </section>
          )}

          {/* TOP SECTION: MAINTENANCE MODE (Always at Top of Admin Panel) */}
          <section
            className={`admin-card rounded-2xl p-5 transition-all duration-200 ${
              maintenanceMode ? '!border-amber-400/70 !shadow-[0_0_28px_rgba(245,158,11,0.22)]' : ''
            }`}
          >
            <form onSubmit={handleSaveMaintenance} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center border ${
                      maintenanceMode
                        ? 'bg-amber-500/20 text-amber-300 border-amber-400/50 shadow-[0_0_16px_rgba(245,158,11,0.28)]'
                        : 'bg-orange-500/12 text-orange-400 border-orange-500/30'
                    }`}
                  >
                    <Wrench className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="admin-heading text-lg font-bold text-white">Maintenance Mode</h2>
                    <p className="text-xs text-zinc-400">
                      When ON, only the configured Admin ID can enter the bot; all other users see Maintenance Message.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  {maintenanceSavedMsg && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {maintenanceSavedMsg}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMaintenanceMode((prev) => !prev);
                      setMaintenanceSavedMsg(null);
                    }}
                    className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition-all duration-200 ${
                      maintenanceMode
                        ? 'admin-btn-primary'
                        : 'admin-btn-ghost'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>Maintenance Mode: {maintenanceMode ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2">
                  <label
                    htmlFor="admin-maintenance-msg"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Maintenance Message
                  </label>
                  <input
                    id="admin-maintenance-msg"
                    type="text"
                    required
                    value={maintenanceMessage}
                    onChange={(e) => {
                      setMaintenanceMessage(e.target.value);
                      setMaintenanceSavedMsg(null);
                    }}
                    placeholder="Bot is under maintenance. New features coming soon. Please try again later."
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                  />
                </div>

                <div>
                  <label
                    htmlFor="admin-maintenance-id"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Admin User ID (Bypass)
                  </label>
                  <input
                    id="admin-maintenance-id"
                    type="text"
                    value={maintenanceAdminId}
                    onChange={(e) => {
                      setMaintenanceAdminId(e.target.value);
                      setMaintenanceSavedMsg(null);
                    }}
                    placeholder="e.g. 74920184"
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={savingSection === 'maintenance'}
                  className="admin-btn-primary px-5 py-2.5 rounded-xl disabled:opacity-50 font-bold text-xs flex items-center gap-2"
                >
                  {savingSection === 'maintenance' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>Save Maintenance Settings</span>
                </button>
              </div>
            </form>
          </section>

          {/* 1. DASHBOARD TAB */}
          {activeTab === 'dashboard' && (
            <section className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                {/* Stat 1: Total Users */}
                <div className="admin-card rounded-2xl p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-zinc-400">Total Users</p>
                      <p className="mt-1.5 admin-heading text-3xl font-extrabold text-white tabular-nums admin-glow-balance">
                        {stats.totalUsers}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400 shrink-0">
                      <Users className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-emerald-400 font-medium">
                        {stats.activeUsers} Active &middot; {stats.blockedUsers} Blocked
                      </span>
                      <span className="font-mono text-orange-300 tabular-nums">{activeRatioPct}%</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden border border-orange-500/20">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-orange-500 to-emerald-400 transition-all duration-300"
                        style={{ width: `${activeRatioPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Stat 2: Ads Slot Budget */}
                <div className="admin-card rounded-2xl p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-zinc-400">Ads Slot Budget</p>
                      <p className="mt-1.5 admin-heading text-3xl font-extrabold text-orange-300 tabular-nums admin-glow-balance">
                        {Number(premiumAdsBudget || 0).toFixed(2)}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400 shrink-0">
                      <PlayCircle className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className={adsBudgetEmpty ? 'text-red-400 font-medium' : 'text-zinc-400'}>
                        {adsBudgetEmpty ? 'Premium Ads Slot Empty' : 'USDT Remaining'}
                      </span>
                      <svg viewBox="0 0 64 16" className="w-16 h-4 text-orange-400" aria-hidden="true">
                        <polyline
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points="2,13 14,10 26,11 38,5 50,7 62,2"
                        />
                      </svg>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden border border-orange-500/20">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-orange-600 to-amber-400 transition-all duration-300"
                        style={{ width: `${budgetBarPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Stat 3: Pending Withdrawals */}
                <div className="admin-card rounded-2xl p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-zinc-400">Pending Withdrawals</p>
                      <p className="mt-1.5 admin-heading text-3xl font-extrabold text-amber-400 tabular-nums admin-glow-balance">
                        {stats.pendingWithdrawals}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center text-amber-400 shrink-0">
                      <Clock className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-zinc-400">Awaiting Approval</span>
                      <svg viewBox="0 0 64 16" className="w-16 h-4 text-amber-400" aria-hidden="true">
                        <polyline
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points="2,11 16,12 28,6 42,9 52,4 62,6"
                        />
                      </svg>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden border border-orange-500/20">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-amber-500 to-orange-400 transition-all duration-300"
                        style={{ width: `${pendingBarPct}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Stat 4: Total Paid Out */}
                <div className="admin-card rounded-2xl p-5 flex flex-col justify-between gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-zinc-400">Total Paid Out</p>
                      <p className="mt-1.5 admin-heading text-3xl font-extrabold text-emerald-400 tabular-nums admin-glow-emerald">
                        {stats.totalWithdrawAmount.toFixed(2)}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-400 shrink-0">
                      <Wallet className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-zinc-400">USDT (BEP20)</span>
                      <svg viewBox="0 0 64 16" className="w-16 h-4 text-emerald-400" aria-hidden="true">
                        <polyline
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points="2,14 15,12 27,8 39,9 51,4 62,2"
                        />
                      </svg>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden border border-emerald-500/25">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-amber-400 transition-all duration-300"
                        style={{ width: `${paidBarPct}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="admin-card rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="admin-heading text-lg font-bold text-white">Active Config</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="text-xs font-bold text-orange-400 hover:text-orange-300 transition-colors"
                    >
                      Edit Settings &rarr;
                    </button>
                  </div>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between py-1.5 border-b border-orange-500/15">
                      <span className="text-zinc-400">Bot Name</span>
                      <span className="font-bold text-white">{botName}</span>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-orange-500/15">
                      <span className="text-zinc-400">Refer Bonus</span>
                      <span className="font-mono font-bold text-orange-300">
                        +{Number(referBonusAmount || 0).toFixed(2)} USDT ({referBonusType})
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-orange-500/15">
                      <span className="text-zinc-400">Reward Per Ad View</span>
                      <span className="font-mono font-bold text-orange-300">
                        ${Number(perAdViewReward || 0).toFixed(4)} USDT
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-orange-500/15">
                      <span className="text-zinc-400">Withdraw Unlock Ads</span>
                      <span className="font-mono font-bold text-orange-300">
                        {Number(withdrawRequiredAds || 0)} Ads
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5 border-b border-orange-500/15">
                      <span className="text-zinc-400">Min / Max Withdraw</span>
                      <span className="font-mono font-bold text-orange-300">
                        ${Number(minWithdrawAmount || 0).toFixed(2)} /{' '}
                        {Number(maxWithdrawAmount || 0) > 0
                          ? `$${Number(maxWithdrawAmount).toFixed(2)}`
                          : 'Unlimited'}{' '}
                        USDT
                      </span>
                    </div>
                    <div className="flex justify-between py-1.5">
                      <span className="text-zinc-400">Withdraw Fee</span>
                      <span className="font-mono font-bold text-orange-300">
                        {Number(withdrawFeePercent || 0)}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="admin-card rounded-2xl p-5 space-y-3">
                  <h2 className="admin-heading text-lg font-bold text-white">Quick Actions</h2>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="admin-subpanel p-3.5 rounded-xl hover:border-orange-500/55 hover:shadow-[0_0_16px_rgba(249,115,22,0.18)] transition-all duration-200 text-left"
                    >
                      <Settings className="w-4 h-4 text-orange-400 mb-1.5" />
                      <p className="text-xs font-bold text-white">All Settings</p>
                      <p className="text-[11px] text-zinc-500">Refer, Ads &amp; General</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('withdraw_settings')}
                      className="admin-subpanel p-3.5 rounded-xl hover:border-orange-500/55 hover:shadow-[0_0_16px_rgba(249,115,22,0.18)] transition-all duration-200 text-left"
                    >
                      <ShieldCheck className="w-4 h-4 text-orange-400 mb-1.5" />
                      <p className="text-xs font-bold text-white">Withdraw Settings</p>
                      <p className="text-[11px] text-zinc-500">Unlock Ads, Limits &amp; Fee</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('tasks')}
                      className="admin-subpanel p-3.5 rounded-xl hover:border-orange-500/55 hover:shadow-[0_0_16px_rgba(249,115,22,0.18)] transition-all duration-200 text-left"
                    >
                      <ClipboardList className="w-4 h-4 text-orange-400 mb-1.5" />
                      <p className="text-xs font-bold text-white">Manage Tasks</p>
                      <p className="text-[11px] text-zinc-500">Add, Edit &amp; Toggle</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('withdrawals')}
                      className="admin-subpanel p-3.5 rounded-xl hover:border-orange-500/55 hover:shadow-[0_0_16px_rgba(249,115,22,0.18)] transition-all duration-200 text-left"
                    >
                      <Wallet className="w-4 h-4 text-orange-400 mb-1.5" />
                      <p className="text-xs font-bold text-white">Withdrawals</p>
                      <p className="text-[11px] text-zinc-500">Approve or Reject</p>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

        {/* 2. SETTINGS TAB */}
        {activeTab === 'settings' && (
          <div className="space-y-6">
            {/* A. REFER SYSTEM SETTINGS */}
            <section className="admin-card rounded-2xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400">
                    <Users className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="admin-heading text-lg font-bold text-white">
                      Refer System Settings
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Configure referral bonus, activation rules (0 = no need), bonus type, limits &amp; link format.
                    </p>
                  </div>
                </div>
                {referSavedMsg && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    {referSavedMsg}
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveRefer} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label
                      htmlFor="admin-refer-bonus"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Refer Bonus Amount (USDT)
                    </label>
                    <input
                      id="admin-refer-bonus"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={referBonusAmount}
                      onChange={(e) => {
                        setReferBonusAmount(e.target.value);
                        setReferSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-refer-type"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Refer Bonus Type
                    </label>
                    <select
                      id="admin-refer-type"
                      value={referBonusType}
                      onChange={(e) => {
                        setReferBonusType(e.target.value as ReferBonusType);
                        setReferSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                    >
                      <option value="instant">Instant</option>
                      <option value="after_activation">After Activation Rule Complete</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-max-refer"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Max Refer Per User (0 = Unlimited)
                    </label>
                    <input
                      id="admin-max-refer"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={maxReferPerUser}
                      onChange={(e) => {
                        setMaxReferPerUser(e.target.value);
                        setReferSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>
                </div>

                {/* Refer Activation Rule Group */}
                <div className="admin-subpanel rounded-xl p-4 space-y-3">
                  <p className="text-xs font-bold uppercase tracking-wider text-orange-400">
                    Refer Activation Rule (0 = No Need)
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="admin-min-ads-watched"
                        className="block text-xs font-semibold text-zinc-300 mb-1.5"
                      >
                        Min Ads Watched
                      </label>
                      <input
                        id="admin-min-ads-watched"
                        type="number"
                        min="0"
                        step="1"
                        required
                        value={referMinAdsWatched}
                        onChange={(e) => {
                          setReferMinAdsWatched(e.target.value);
                          setReferSavedMsg(null);
                        }}
                        className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="admin-min-channels-joined"
                        className="block text-xs font-semibold text-zinc-300 mb-1.5"
                      >
                        Min Channels Joined
                      </label>
                      <input
                        id="admin-min-channels-joined"
                        type="number"
                        min="0"
                        step="1"
                        required
                        value={referMinChannelsJoined}
                        onChange={(e) => {
                          setReferMinChannelsJoined(e.target.value);
                          setReferSavedMsg(null);
                        }}
                        className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="admin-min-tasks-completed"
                        className="block text-xs font-semibold text-zinc-300 mb-1.5"
                      >
                        Min Tasks Completed
                      </label>
                      <input
                        id="admin-min-tasks-completed"
                        type="number"
                        min="0"
                        step="1"
                        required
                        value={referMinTasksCompleted}
                        onChange={(e) => {
                          setReferMinTasksCompleted(e.target.value);
                          setReferSavedMsg(null);
                        }}
                        className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="admin-refer-link-format"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Refer Link Format
                  </label>
                  <input
                    id="admin-refer-link-format"
                    type="text"
                    required
                    value={referLinkFormat}
                    onChange={(e) => {
                      setReferLinkFormat(e.target.value);
                      setReferSavedMsg(null);
                    }}
                    placeholder="https://t.me/moneyxearnbot?start=ref_[USER_ID]"
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={savingSection === 'refer'}
                    className="admin-btn-primary px-6 py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center gap-2"
                  >
                    {savingSection === 'refer' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>Save Refer Settings</span>
                  </button>
                  {referSavedMsg && (
                    <span className="text-sm font-bold text-emerald-400">{referSavedMsg}</span>
                  )}
                </div>
              </form>
            </section>

            {/* B. PREMIUM ADS SLOT SETTINGS */}
            <section className="admin-card rounded-2xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400">
                    <PlayCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="admin-heading text-lg font-bold text-white">
                        Premium Ads Slot
                      </h2>
                      {adsBudgetEmpty && (
                        <span className="px-2 py-0.5 rounded-md bg-red-500/20 border border-red-500/35 text-red-300 text-[10px] font-bold">
                          SLOT EMPTY
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400">
                      Control Ads ON/OFF, total ads budget, view reward, daily limits, and advertiser slot price.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2.5">
                  {adsSavedMsg && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                      <CheckCircle2 className="w-4 h-4" />
                      {adsSavedMsg}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPremiumAdsEnabled((prev) => !prev);
                      setAdsSavedMsg(null);
                    }}
                    className={`px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 transition-all duration-200 ${
                      premiumAdsEnabled ? 'admin-btn-success' : 'admin-btn-ghost'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>Premium Ads Slot: {premiumAdsEnabled ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              </div>

              <form onSubmit={handleSaveAds} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label
                      htmlFor="admin-ads-budget"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Total Ads Budget / Balance (USDT)
                    </label>
                    <input
                      id="admin-ads-budget"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={premiumAdsBudget}
                      onChange={(e) => {
                        setPremiumAdsBudget(e.target.value);
                        setAdsSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-per-ad-view"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Reward Per Ad (USDT)
                    </label>
                    <input
                      id="admin-per-ad-view"
                      type="number"
                      step="0.0001"
                      min="0"
                      required
                      value={perAdViewReward}
                      onChange={(e) => {
                        setPerAdViewReward(e.target.value);
                        setAdsSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-daily-ads-limit"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Total Daily Ad Slots
                    </label>
                    <input
                      id="admin-daily-ads-limit"
                      type="number"
                      step="1"
                      min="1"
                      max="1000"
                      required
                      value={dailyAdsLimitPerUser}
                      onChange={(e) => {
                        setDailyAdsLimitPerUser(e.target.value);
                        setAdsSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-daily-ceiling"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Daily Earning Ceiling (Auto)
                    </label>
                    <input
                      id="admin-daily-ceiling"
                      type="text"
                      readOnly
                      value={`${(
                        Math.max(0, Number.parseInt(dailyAdsLimitPerUser || '0', 10) || 0) *
                        (Number.parseFloat(perAdViewReward || '0') || 0)
                      ).toFixed(4)} USDT`}
                      className="admin-subpanel w-full px-3.5 py-2.5 rounded-xl font-mono text-sm font-bold text-orange-300 outline-none cursor-default"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-slot-price"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Ads Slot Price for Advertiser (USDT)
                    </label>
                    <input
                      id="admin-slot-price"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={adsSlotPriceForAdvertiser}
                      onChange={(e) => {
                        setAdsSlotPriceForAdvertiser(e.target.value);
                        setAdsSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div className="md:col-span-3">
                    <label
                      htmlFor="admin-monetag-direct-link"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Monetag Direct Link (Primary Ad URL)
                    </label>
                    <input
                      id="admin-monetag-direct-link"
                      type="url"
                      required
                      value={monetagDirectLink}
                      onChange={(e) => {
                        setMonetagDirectLink(e.target.value);
                        setAdsSavedMsg(null);
                      }}
                      placeholder="https://otieu.com/4/..."
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-xs"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Opened directly in external browser via Telegram.WebApp.openLink() when users tap Watch Ad. Saved to Firestore and synced live for all users.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={savingSection === 'ads'}
                    className="admin-btn-primary px-6 py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center gap-2"
                  >
                    {savingSection === 'ads' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>Save Premium Ads Settings</span>
                  </button>
                  {adsSavedMsg && (
                    <span className="text-sm font-bold text-emerald-400">{adsSavedMsg}</span>
                  )}
                </div>
              </form>
            </section>

            {/* C. GENERAL BOT & MINI APP SETTINGS */}
            <section className="admin-card rounded-2xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div>
                  <h2 className="admin-heading text-lg font-bold text-white">
                    General Bot &amp; Mini App Settings
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Welcome texts, official channels, minimum withdrawal, and support handle.
                  </p>
                </div>
                {generalSavedMsg && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    {generalSavedMsg}
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveGeneral} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="admin-bot-name"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Bot Name
                    </label>
                    <input
                      id="admin-bot-name"
                      type="text"
                      required
                      value={botName}
                      onChange={(e) => {
                        setBotName(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-support-username"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Support Username
                    </label>
                    <input
                      id="admin-support-username"
                      type="text"
                      required
                      value={supportUsername}
                      onChange={(e) => {
                        setSupportUsername(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-welcome-title"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Welcome Title
                    </label>
                    <input
                      id="admin-welcome-title"
                      type="text"
                      required
                      value={welcomeTitle}
                      onChange={(e) => {
                        setWelcomeTitle(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-welcome-subtitle"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Welcome Subtitle
                    </label>
                    <input
                      id="admin-welcome-subtitle"
                      type="text"
                      required
                      value={welcomeSubtitle}
                      onChange={(e) => {
                        setWelcomeSubtitle(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-channel1-url"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Channel 1 Link
                    </label>
                    <input
                      id="admin-channel1-url"
                      type="url"
                      required
                      value={channel1Url}
                      onChange={(e) => {
                        setChannel1Url(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-channel2-url"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Channel 2 Link
                    </label>
                    <input
                      id="admin-channel2-url"
                      type="url"
                      required
                      value={channel2Url}
                      onChange={(e) => {
                        setChannel2Url(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="admin-min-withdraw"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Min Withdraw Amount (USDT)
                    </label>
                    <input
                      id="admin-min-withdraw"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      value={minWithdrawAmount}
                      onChange={(e) => {
                        setMinWithdrawAmount(e.target.value);
                        setGeneralSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={savingSection === 'general'}
                    className="admin-btn-primary px-6 py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center gap-2"
                  >
                    {savingSection === 'general' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>Save Settings</span>
                  </button>

                  {generalSavedMsg && (
                    <span className="text-sm font-bold text-emerald-400">{generalSavedMsg}</span>
                  )}
                </div>
              </form>
            </section>

            {/* D. WITHDRAW SETTINGS (also accessible via Withdraw Settings tab) */}
            <section className="admin-card rounded-2xl p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="admin-heading text-lg font-bold text-white">
                      Withdraw Settings
                    </h2>
                    <p className="text-xs text-zinc-400">
                      Control required ads to unlock withdraw, minimum/maximum limits, and fee percentage.
                    </p>
                  </div>
                </div>
                {withdrawSavedMsg && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="w-4 h-4" />
                    {withdrawSavedMsg}
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveWithdraw} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="admin-settings-wd-ads"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Required Ads to Unlock Withdraw
                    </label>
                    <input
                      id="admin-settings-wd-ads"
                      type="number"
                      min="0"
                      step="1"
                      required
                      value={withdrawRequiredAds}
                      onChange={(e) => {
                        setWithdrawRequiredAds(e.target.value);
                        setWithdrawSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Default: 10. Set 0 to unlock withdraw without watching ads.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-settings-wd-min"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Minimum Withdraw Amount (USDT)
                    </label>
                    <input
                      id="admin-settings-wd-min"
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={minWithdrawAmount}
                      onChange={(e) => {
                        setMinWithdrawAmount(e.target.value);
                        setWithdrawSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Default: 1.00 USDT. Users cannot withdraw below this amount.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-settings-wd-max"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Maximum Withdraw Amount (USDT) — Optional
                    </label>
                    <input
                      id="admin-settings-wd-max"
                      type="number"
                      min="0"
                      step="0.01"
                      value={maxWithdrawAmount}
                      onChange={(e) => {
                        setMaxWithdrawAmount(e.target.value);
                        setWithdrawSavedMsg(null);
                      }}
                      placeholder="100 (0 = Unlimited)"
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Default: 100 USDT. Leave blank or 0 for unlimited.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-settings-wd-fee"
                      className="block text-xs font-semibold text-zinc-300 mb-1.5"
                    >
                      Withdraw Fee %
                    </label>
                    <input
                      id="admin-settings-wd-fee"
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      required
                      value={withdrawFeePercent}
                      onChange={(e) => {
                        setWithdrawFeePercent(e.target.value);
                        setWithdrawSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Default: 0%. Deducted from payout when user submits a request.
                    </p>
                  </div>
                </div>

                <div className="pt-2 flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    disabled={savingSection === 'withdraw'}
                    className="admin-btn-primary px-6 py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center gap-2"
                  >
                    {savingSection === 'withdraw' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>Save Withdraw Settings</span>
                  </button>

                  {withdrawSavedMsg && (
                    <span className="text-sm font-bold text-emerald-400">{withdrawSavedMsg}</span>
                  )}
                </div>
              </form>
            </section>
          </div>
        )}

        {/* 2B. DEDICATED WITHDRAW SETTINGS PAGE */}
        {activeTab === 'withdraw_settings' && (
          <section className="admin-card rounded-2xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-orange-500/15 border border-orange-500/35 flex items-center justify-center text-orange-400">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="admin-heading text-lg font-bold text-white">
                    Withdraw Settings
                  </h2>
                  <p className="text-xs text-zinc-400">
                    Edit Required Ads to Unlock Withdraw, Minimum/Maximum USDT limits, and Withdraw Fee %. Updates bot live.
                  </p>
                </div>
              </div>
              {withdrawSavedMsg && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-xs font-bold text-emerald-300">
                  <CheckCircle2 className="w-4 h-4" />
                  {withdrawSavedMsg}
                </span>
              )}
            </div>

            <form onSubmit={handleSaveWithdraw} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="admin-wd-required-ads"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Required Ads to Unlock Withdraw
                  </label>
                  <input
                    id="admin-wd-required-ads"
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={withdrawRequiredAds}
                    onChange={(e) => {
                      setWithdrawRequiredAds(e.target.value);
                      setWithdrawSavedMsg(null);
                    }}
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Default: 10. Users watching fewer ads today see LOCKED on the Bot Withdraw page.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="admin-wd-min-amount"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Minimum Withdraw Amount (USDT)
                  </label>
                  <input
                    id="admin-wd-min-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={minWithdrawAmount}
                    onChange={(e) => {
                      setMinWithdrawAmount(e.target.value);
                      setWithdrawSavedMsg(null);
                    }}
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Default: 1.00 USDT. Lower amounts are blocked with &quot;Minimum Withdraw is $X USDT&quot;.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="admin-wd-max-amount"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Maximum Withdraw Amount (USDT) — Optional
                  </label>
                  <input
                    id="admin-wd-max-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    value={maxWithdrawAmount}
                    onChange={(e) => {
                      setMaxWithdrawAmount(e.target.value);
                      setWithdrawSavedMsg(null);
                    }}
                    placeholder="100 (0 = Unlimited)"
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Default: 100 USDT. Higher amounts are blocked with &quot;Maximum Withdraw is $X USDT&quot;. Set 0 or blank for unlimited.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="admin-wd-fee-percent"
                    className="block text-xs font-semibold text-zinc-300 mb-1.5"
                  >
                    Withdraw Fee %
                  </label>
                  <input
                    id="admin-wd-fee-percent"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    required
                    value={withdrawFeePercent}
                    onChange={(e) => {
                      setWithdrawFeePercent(e.target.value);
                      setWithdrawSavedMsg(null);
                    }}
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                  />
                  <p className="mt-1 text-[11px] text-zinc-500">
                    Default: 0%. Automatically applied to withdrawal payouts.
                  </p>
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={savingSection === 'withdraw'}
                  className="admin-btn-primary px-6 py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center gap-2"
                >
                  {savingSection === 'withdraw' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  <span>Save Withdraw Settings</span>
                </button>

                {withdrawSavedMsg && (
                  <span className="text-sm font-bold text-emerald-400">{withdrawSavedMsg}</span>
                )}
              </div>
            </form>
          </section>
        )}

        {/* 3. TASK MANAGEMENT TAB */}
        {activeTab === 'tasks' && (
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
            <div className="admin-card rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="admin-heading text-lg font-bold text-white">
                  {editingTaskId ? 'Edit Task' : 'Add New Task'}
                </h2>
                {editingTaskId && (
                  <button
                    type="button"
                    onClick={resetTaskForm}
                    className="text-xs font-semibold text-orange-300 hover:text-white flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" />
                    Cancel
                  </button>
                )}
              </div>

              <form onSubmit={(e) => void handleSaveTask(e)} className="space-y-3">
                <div>
                  <label
                    htmlFor="admin-task-title"
                    className="block text-xs font-semibold text-zinc-400 mb-1"
                  >
                    Task Title
                  </label>
                  <input
                    id="admin-task-title"
                    type="text"
                    required
                    value={taskTitle}
                    onChange={(e) => {
                      setTaskTitle(e.target.value);
                      setTaskSavedMsg(null);
                    }}
                    placeholder="e.g., Join Official Channel"
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="admin-task-type"
                      className="block text-xs font-semibold text-zinc-400 mb-1"
                    >
                      Task Type
                    </label>
                    <select
                      id="admin-task-type"
                      value={taskType}
                      onChange={(e) => {
                        setTaskType(e.target.value as TaskType);
                        setTaskSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl text-sm"
                    >
                      {TASK_TYPES.map((tType) => (
                        <option key={tType} value={tType}>
                          {tType}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="admin-task-reward"
                      className="block text-xs font-semibold text-zinc-400 mb-1"
                    >
                      Reward (USDT)
                    </label>
                    <input
                      id="admin-task-reward"
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={taskReward}
                      onChange={(e) => {
                        setTaskReward(e.target.value);
                        setTaskSavedMsg(null);
                      }}
                      className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="admin-task-url"
                    className="block text-xs font-semibold text-zinc-400 mb-1"
                  >
                    Target Link URL
                  </label>
                  <input
                    id="admin-task-url"
                    type="url"
                    required
                    value={taskUrl}
                    onChange={(e) => {
                      setTaskUrl(e.target.value);
                      setTaskSavedMsg(null);
                    }}
                    placeholder="https://t.me/..."
                    className="admin-input w-full px-3.5 py-2.5 rounded-xl font-mono text-xs"
                  />
                </div>

                <label className="admin-subpanel flex items-center justify-between rounded-xl px-3.5 py-2.5 cursor-pointer">
                  <span className="text-xs font-semibold text-zinc-300">Task Status (On/Off)</span>
                  <input
                    type="checkbox"
                    checked={taskActive}
                    onChange={(e) => {
                      setTaskActive(e.target.checked);
                      setTaskSavedMsg(null);
                    }}
                    className="h-4 w-4 accent-orange-500"
                  />
                </label>

                <button
                  type="submit"
                  disabled={savingTask}
                  className="admin-btn-primary w-full py-3 rounded-xl disabled:opacity-50 font-bold text-sm flex items-center justify-center gap-2"
                >
                  {savingTask ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  <span>{editingTaskId ? 'Update Task' : 'Add New Task'}</span>
                </button>

                {taskSavedMsg && (
                  <div className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 px-3 py-2 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{taskSavedMsg}</span>
                  </div>
                )}
              </form>
            </div>

            <div className="lg:col-span-2 space-y-3">
              <div className="flex items-center justify-between px-1">
                <h2 className="admin-heading text-lg font-bold text-white">
                  All Tasks ({tasks.length})
                </h2>
                <span className="text-xs text-zinc-400">
                  Changes sync immediately to User Task Center
                </span>
              </div>

              {tasks.length === 0 ? (
                <div className="admin-card rounded-2xl p-8 text-center text-sm text-zinc-500">
                  No tasks configured yet. Add one using the form.
                </div>
              ) : (
                <div className="space-y-3">
                  {tasks.map((task) => {
                    const isOn = task.active !== false;
                    const displayType = normalizeTaskType(task.taskType, task.badge);
                    return (
                      <div
                        key={task.id}
                        className="admin-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="admin-heading text-base font-bold text-white truncate">
                              {task.title}
                            </p>
                            <span className="px-2 py-0.5 rounded-md bg-orange-500/15 border border-orange-500/30 text-orange-300 text-[10px] font-bold">
                              {displayType}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                isOn
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {isOn ? 'ON' : 'OFF'}
                            </span>
                          </div>
                          <p className="font-mono text-xs font-bold text-orange-300">
                            +{task.rewardUsdt.toFixed(2)} USDT
                          </p>
                          {task.url && (
                            <p className="font-mono text-[11px] text-zinc-500 truncate">
                              {task.url}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleToggleTask(task)}
                            className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-all ${
                              isOn
                                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
                                : 'bg-zinc-900 border-zinc-700 text-zinc-400 hover:text-white'
                            }`}
                          >
                            <Power className="w-3.5 h-3.5" />
                            <span>{isOn ? 'ON' : 'OFF'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditTaskClick(task)}
                            className="admin-btn-ghost px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTask(task.id)}
                            className="admin-btn-danger px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* 4. USER MANAGEMENT TAB */}
        {activeTab === 'users' && (
          <section className="space-y-4">
            <div className="admin-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-orange-400/75 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearchQuery}
                  onChange={(e) => setUserSearchQuery(e.target.value)}
                  placeholder="Search by Name, @username, or Telegram ID..."
                  className="admin-input w-full pl-10 pr-4 py-2.5 rounded-xl text-sm"
                />
              </div>
              <div className="text-xs font-semibold text-zinc-400">
                Real Telegram Users: <span className="text-orange-300 font-bold">{filteredUsers.length}</span> of{' '}
                {users.length}
              </div>
            </div>

            {filteredUsers.length === 0 ? (
              <div className="admin-card rounded-2xl p-10 text-center text-sm text-zinc-400">
                {users.length === 0
                  ? 'No real Telegram users yet. Users appear here automatically once they press /start in the bot.'
                  : 'No real users match your search query.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredUsers.map((user) => {
                  const isBusy = busyUserId === user.userId;
                  const amtInput = balanceInputs[user.userId] ?? '1.00';
                  const displayName = getRealDisplayName(user);
                  const cleanUsername = user.username ? `@${user.username.replace(/^@+/, '')}` : null;
                  const tasksCount = user.tasksCompletedCount ?? user.completedTaskIds?.length ?? 0;
                  const avatarSrc =
                    user.userAvatar && !brokenAvatars[user.userId] ? user.userAvatar : '';

                  return (
                    <div
                      key={user.userId}
                      onClick={() => {
                        setSelectedUserIdForDetails(user.userId);
                        setUserDetailsTab('all');
                      }}
                      className={`admin-card rounded-2xl p-4 space-y-3.5 cursor-pointer ${
                        user.isBlocked
                          ? '!border-red-500/45 !shadow-[0_0_20px_rgba(239,68,68,0.14)]'
                          : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {avatarSrc ? (
                            <img
                              src={avatarSrc}
                              alt={displayName}
                              onError={() =>
                                setBrokenAvatars((prev) => ({ ...prev, [user.userId]: true }))
                              }
                              className="w-12 h-12 rounded-full object-cover border border-orange-500/45 bg-[#06080C] shadow-[0_0_14px_rgba(249,115,22,0.25)] shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-full bg-orange-500/15 border border-orange-500/40 text-orange-300 admin-heading text-sm font-extrabold flex items-center justify-center shrink-0">
                              {getInitials(displayName)}
                            </div>
                          )}

                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="admin-heading text-base font-bold text-white truncate">
                                {displayName}
                              </p>
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                                  user.isBlocked
                                    ? 'bg-red-500/20 border-red-500/40 text-red-300'
                                    : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                                }`}
                              >
                                {user.isBlocked ? 'Blocked' : 'Active'}
                              </span>
                            </div>
                            <p className="text-xs font-semibold text-zinc-300 truncate mt-0.5">
                              {cleanUsername ? (
                                <span className="text-orange-300">{cleanUsername}</span>
                              ) : (
                                <span className="text-zinc-500">No Username</span>
                              )}
                              <span className="text-zinc-600 mx-1.5">&middot;</span>
                              <span className="font-mono text-zinc-400">ID: {user.userId}</span>
                            </p>
                          </div>
                        </div>

                        <div
                          className="flex items-center gap-1.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedUserIdForDetails(user.userId);
                              setUserDetailsTab('all');
                            }}
                            className="admin-btn-ghost px-2.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Details</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleBlockUser(user)}
                            className={`px-2.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1 ${
                              user.isBlocked ? 'admin-btn-success' : 'admin-btn-danger'
                            }`}
                          >
                            {user.isBlocked ? (
                              <>
                                <UserCheck className="w-3.5 h-3.5" />
                                <span>Unblock</span>
                              </>
                            ) : (
                              <>
                                <Ban className="w-3.5 h-3.5" />
                                <span>Block</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px] text-zinc-400">
                        <div className="admin-subpanel flex items-center gap-1.5 rounded-lg px-2.5 py-1.5">
                          <Calendar className="w-3.5 h-3.5 text-orange-400/70 shrink-0" />
                          <span className="truncate">Joined: {formatDateTime(user.joinedAt)}</span>
                        </div>
                        <div className="admin-subpanel flex items-center gap-1.5 rounded-lg px-2.5 py-1.5">
                          <Clock className="w-3.5 h-3.5 text-orange-400/70 shrink-0" />
                          <span className="truncate">Active: {formatDateTime(user.lastActiveAt)}</span>
                        </div>
                      </div>

                      <div className="admin-subpanel grid grid-cols-3 gap-2 rounded-xl p-3 text-xs">
                        <div>
                          <p className="text-[10px] text-zinc-500">Balance</p>
                          <p className="font-mono font-bold text-orange-300 tabular-nums admin-glow-balance">
                            {user.totalBalance.toFixed(2)} USDT
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-500">Total Income</p>
                          <p className="font-mono font-bold text-emerald-300 tabular-nums admin-glow-emerald">
                            {user.totalIncome.toFixed(2)} USDT
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-zinc-500">Total Withdrawn</p>
                          <p className="font-mono font-bold text-zinc-200 tabular-nums">
                            {user.totalWithdraw.toFixed(2)} USDT
                          </p>
                        </div>
                      </div>

                      <div className="admin-subpanel grid grid-cols-2 gap-2 rounded-xl px-3 py-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-zinc-400">Ads Watched</span>
                          <span className="font-mono font-bold text-white tabular-nums">
                            {user.dailyAdsCompleted} today / {user.adsWatchedTotal} total
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-zinc-400">Tasks Done</span>
                          <span className="font-mono font-bold text-orange-300 tabular-nums">
                            {tasksCount}
                          </span>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="relative flex-1">
                          <Coins className="w-3.5 h-3.5 text-orange-400/70 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={amtInput}
                            onChange={(e) =>
                              setBalanceInputs((prev) => ({
                                ...prev,
                                [user.userId]: e.target.value,
                              }))
                            }
                            aria-label={`Balance adjustment amount for ${user.userId}`}
                            className="admin-input w-full pl-8 pr-3 py-2 rounded-xl font-mono text-xs font-bold"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAdjustBalance(user.userId, 'add')}
                          className="admin-btn-success px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap"
                        >
                          + Add Balance
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAdjustBalance(user.userId, 'cut')}
                          className="admin-btn-danger px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap"
                        >
                          - Cut Balance
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 5. WITHDRAW MANAGEMENT TAB */}
        {activeTab === 'withdrawals' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h2 className="admin-heading text-lg font-bold text-white">
                  Withdrawal Requests ({filteredWithdrawals.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('withdraw_settings')}
                  className="admin-btn-ghost px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Withdraw Settings</span>
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {(['all', 'Pending', 'Completed', 'Rejected'] as const).map((statusKey) => (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() => setWdFilter(statusKey)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold capitalize transition-all ${
                      wdFilter === statusKey
                        ? 'admin-btn-primary'
                        : 'admin-btn-ghost'
                    }`}
                  >
                    {statusKey}
                  </button>
                ))}
              </div>
            </div>

            {filteredWithdrawals.length === 0 ? (
              <div className="admin-card rounded-2xl p-10 text-center text-sm text-zinc-500">
                No withdrawal requests found for this filter.
              </div>
            ) : (
              <div className="space-y-3">
                {filteredWithdrawals.map((wd) => {
                  const isBusy = busyWdId === wd.id;
                  return (
                    <div
                      key={wd.id}
                      className="admin-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-base font-extrabold text-orange-300 tabular-nums admin-glow-balance">
                            {wd.amountUsdt.toFixed(2)} USDT
                          </span>
                          {wd.feePercent && wd.feePercent > 0 && wd.netAmountUsdt !== undefined && (
                            <span className="font-mono text-[11px] font-semibold text-zinc-400">
                              (Net {wd.netAmountUsdt.toFixed(2)} &middot; {wd.feePercent}% fee)
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                              wd.status === 'Pending'
                                ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                                : wd.status === 'Completed'
                                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                                  : 'bg-red-500/20 border-red-500/40 text-red-300'
                            }`}
                          >
                            {wd.status}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-white">
                          {wd.userName}{' '}
                          <span className="font-mono text-zinc-400">(ID: {wd.userId})</span>
                        </p>
                        <p className="font-mono text-[11px] text-zinc-400">
                          BEP20: {wd.address} &middot; {wd.date}
                        </p>
                      </div>

                      {wd.status === 'Pending' ? (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDecideWithdrawal(wd, 'approve')}
                            className="admin-btn-success px-4 py-2.5 rounded-xl disabled:opacity-50 text-xs font-bold flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDecideWithdrawal(wd, 'reject')}
                            className="admin-btn-danger px-4 py-2.5 rounded-xl disabled:opacity-50 text-xs font-bold flex items-center gap-1.5"
                          >
                            <XCircle className="w-4 h-4" />
                            <span>Reject</span>
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs font-mono text-zinc-500 shrink-0">
                          Processed ({wd.status})
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
        </main>
      </div>

      {selectedUserForDetails && selectedUserDetailsSummary && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Telegram User Details"
          onClick={() => setSelectedUserIdForDetails(null)}
        >
          <div
            className="admin-card w-full max-w-2xl rounded-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header: Avatar, User Name, Telegram ID, Status */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {selectedUserForDetails.userAvatar &&
                !brokenAvatars[selectedUserForDetails.userId] ? (
                  <img
                    src={selectedUserForDetails.userAvatar}
                    alt={getRealDisplayName(selectedUserForDetails)}
                    onError={() =>
                      setBrokenAvatars((prev) => ({
                        ...prev,
                        [selectedUserForDetails.userId]: true,
                      }))
                    }
                    className="w-14 h-14 rounded-full object-cover border border-orange-500/45 bg-[#06080C] shrink-0"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-full bg-orange-500/15 border border-orange-500/40 text-orange-300 admin-heading text-base font-extrabold flex items-center justify-center shrink-0">
                    {getInitials(getRealDisplayName(selectedUserForDetails))}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="admin-heading text-lg font-extrabold text-white truncate">
                      {getRealDisplayName(selectedUserForDetails)}
                    </h3>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                        selectedUserForDetails.isBlocked
                          ? 'bg-red-500/20 border-red-500/40 text-red-300'
                          : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                      }`}
                    >
                      {selectedUserForDetails.isBlocked ? 'Blocked' : 'Active'}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 font-mono mt-0.5">
                    {selectedUserForDetails.username
                      ? `@${selectedUserForDetails.username.replace(/^@+/, '')}`
                      : 'No Username'}{' '}
                    &middot; Telegram ID: {selectedUserForDetails.userId}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedUserIdForDetails(null)}
                className="admin-btn-ghost p-2 rounded-xl"
                aria-label="Close details"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 1. User Identity, Balance & Joined Date */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="admin-subpanel rounded-xl p-3">
                <p className="text-[10px] text-zinc-500">User Name</p>
                <p className="font-semibold text-white mt-0.5 truncate">
                  {getRealDisplayName(selectedUserForDetails)}
                </p>
              </div>
              <div className="admin-subpanel rounded-xl p-3">
                <p className="text-[10px] text-zinc-500">Telegram ID</p>
                <p className="font-mono font-semibold text-orange-300 mt-0.5 truncate">
                  {selectedUserForDetails.userId}
                </p>
              </div>
              <div className="admin-subpanel rounded-xl p-3">
                <p className="text-[10px] text-zinc-500">Current Balance</p>
                <p className="font-mono font-bold text-orange-300 admin-glow-balance mt-0.5">
                  {selectedUserForDetails.totalBalance.toFixed(4)} USDT
                </p>
              </div>
              <div className="admin-subpanel rounded-xl p-3">
                <p className="text-[10px] text-zinc-500">Joined Date</p>
                <p className="font-semibold text-zinc-200 mt-0.5">
                  {formatDateTime(selectedUserForDetails.joinedAt)}
                </p>
              </div>
            </div>

            {/* 6. Earnings Breakdown + 5. Total Ads Watched + KPI Totals */}
            <div className="admin-subpanel rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-wider text-orange-400">
                  Earnings Breakdown &amp; Activity Totals
                </p>
                <span className="font-mono text-xs font-bold text-white">
                  Total Income: {selectedUserForDetails.totalIncome.toFixed(4)} USDT
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-[#0D1017] border border-orange-500/25 p-2.5">
                  <p className="text-[10px] text-zinc-400">Tasks Earnings</p>
                  <p className="font-mono font-bold text-orange-300 mt-0.5 tabular-nums">
                    {selectedUserDetailsSummary.tasksEarnings.toFixed(4)} USDT
                  </p>
                </div>
                <div className="rounded-lg bg-[#0D1017] border border-orange-500/25 p-2.5">
                  <p className="text-[10px] text-zinc-400">Referral Earnings</p>
                  <p className="font-mono font-bold text-emerald-300 mt-0.5 tabular-nums">
                    {selectedUserDetailsSummary.referralEarnings.toFixed(4)} USDT
                  </p>
                </div>
                <div className="rounded-lg bg-[#0D1017] border border-orange-500/25 p-2.5">
                  <p className="text-[10px] text-zinc-400">Ads Earnings</p>
                  <p className="font-mono font-bold text-white mt-0.5 tabular-nums">
                    {selectedUserDetailsSummary.adsEarnings.toFixed(4)} USDT
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs pt-1">
                <div className="rounded-lg bg-[#0D1017] border border-zinc-800/80 p-2.5">
                  <p className="text-[10px] text-zinc-500">Total Tasks Completed</p>
                  <p className="font-mono font-bold text-orange-300 mt-0.5">
                    {selectedUserDetailsSummary.totalTasksCompleted}
                  </p>
                </div>
                <div className="rounded-lg bg-[#0D1017] border border-zinc-800/80 p-2.5">
                  <p className="text-[10px] text-zinc-500">Total Referrals</p>
                  <p className="font-mono font-bold text-white mt-0.5">
                    {selectedUserDetailsSummary.totalReferralsCount}
                  </p>
                </div>
                <div className="rounded-lg bg-[#0D1017] border border-zinc-800/80 p-2.5">
                  <p className="text-[10px] text-zinc-500">Total Withdraws</p>
                  <p className="font-mono font-bold text-white mt-0.5">
                    {selectedUserDetailsSummary.totalWithdrawCount} ({selectedUserDetailsSummary.totalWithdrawAmount.toFixed(2)} USDT)
                  </p>
                </div>
                <div className="rounded-lg bg-[#0D1017] border border-zinc-800/80 p-2.5">
                  <p className="text-[10px] text-zinc-500">Total Ads Watched</p>
                  <p className="font-mono font-bold text-white mt-0.5">
                    {selectedUserForDetails.adsWatchedTotal}{' '}
                    <span className="text-[10px] text-zinc-400">
                      ({selectedUserForDetails.dailyAdsCompleted}/{selectedUserForDetails.dailyAdsTotal} today)
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* Profile Section Tabs */}
            <div className="flex flex-wrap items-center gap-1.5 border-b border-orange-500/20 pb-2">
              {(
                [
                  { id: 'all', label: 'All Sections' },
                  {
                    id: 'tasks',
                    label: `Tasks (${selectedUserDetailsSummary.totalTasksCompleted})`,
                  },
                  {
                    id: 'referrals',
                    label: `Referrals (${selectedUserDetailsSummary.totalReferralsCount})`,
                  },
                  {
                    id: 'withdrawals',
                    label: `Withdraws (${selectedUserDetailsSummary.totalWithdrawCount})`,
                  },
                ] as const
              ).map((tabItem) => (
                <button
                  key={tabItem.id}
                  type="button"
                  onClick={() => setUserDetailsTab(tabItem.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    userDetailsTab === tabItem.id ? 'admin-btn-primary' : 'admin-btn-ghost'
                  }`}
                >
                  {tabItem.label}
                </button>
              ))}
            </div>

            {/* Section: Account Meta (Visible in All Sections) */}
            {userDetailsTab === 'all' && (
              <div className="admin-subpanel rounded-xl p-3 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                  <span>
                    Last Active:{' '}
                    <strong className="text-zinc-200">
                      {formatDateTime(selectedUserForDetails.lastActiveAt)}
                    </strong>
                  </span>
                  {selectedUserForDetails.referredBy && (
                    <span className="font-mono text-zinc-300">
                      Referred By: {selectedUserForDetails.referredBy}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                      selectedUserForDetails.joinedWaincomesite
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    Channel 1: {selectedUserForDetails.joinedWaincomesite ? 'Joined' : 'Not Joined'}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                      selectedUserForDetails.joinedPremiumApps
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-zinc-900 text-zinc-400'
                    }`}
                  >
                    Channel 2: {selectedUserForDetails.joinedPremiumApps ? 'Joined' : 'Not Joined'}
                  </span>
                </div>
              </div>
            )}

            {/* 2. Tasks Completed Section */}
            {(userDetailsTab === 'all' || userDetailsTab === 'tasks') && (
              <div className="admin-subpanel rounded-xl p-3 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Total Tasks Completed: {selectedUserDetailsSummary.totalTasksCompleted}
                  </p>
                  <span className="font-mono text-[11px] font-bold text-orange-300">
                    +{selectedUserDetailsSummary.tasksEarnings.toFixed(4)} USDT
                  </span>
                </div>
                {selectedUserDetailsSummary.completedTasksList.length === 0 ? (
                  <p className="text-zinc-500">No tasks completed yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {selectedUserDetailsSummary.completedTasksList.map((taskItem) => (
                      <div
                        key={taskItem.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#0D1017] border border-zinc-800/70 px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-white truncate">
                              {taskItem.title}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-orange-500/15 text-orange-300 text-[10px] font-bold">
                              {taskItem.taskType}
                            </span>
                            {taskItem.count > 1 && (
                              <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 font-mono text-[10px] font-bold">
                                x{taskItem.count}
                              </span>
                            )}
                          </div>
                          {taskItem.lastCompletedAt && (
                            <p className="text-[10px] text-zinc-500 mt-0.5">
                              Last completed: {formatDateTime(new Date(taskItem.lastCompletedAt).toISOString())}
                            </p>
                          )}
                        </div>
                        <span className="font-mono font-bold text-emerald-400 shrink-0">
                          +{taskItem.earnedUsdt.toFixed(2)} USDT
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 3. Referrals Section */}
            {(userDetailsTab === 'all' || userDetailsTab === 'referrals') && (
              <div className="admin-subpanel rounded-xl p-3 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Total Referrals: {selectedUserDetailsSummary.totalReferralsCount}
                  </p>
                  <span className="font-mono text-[11px] font-bold text-emerald-300">
                    +{selectedUserDetailsSummary.referralEarnings.toFixed(4)} USDT
                  </span>
                </div>
                {selectedUserDetailsSummary.referredUsersList.length === 0 ? (
                  <p className="text-zinc-500">No referred users yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {selectedUserDetailsSummary.referredUsersList.map((refUser) => (
                      <div
                        key={refUser.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#0D1017] border border-zinc-800/70 px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <p className="font-semibold text-white truncate">
                            {refUser.name}{' '}
                            {refUser.username && (
                              <span className="text-orange-300 font-normal">
                                (@{refUser.username.replace(/^@+/, '')})
                              </span>
                            )}
                          </p>
                          <p className="font-mono text-[10px] text-zinc-400">
                            ID: {refUser.id}
                            {refUser.joinedAt ? ` · Joined ${formatDateTime(refUser.joinedAt)}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-[11px] font-bold text-emerald-400">
                            +{refUser.rewardUsdt.toFixed(2)} USDT
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              refUser.status === 'Active'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {refUser.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 4. Withdrawals Section */}
            {(userDetailsTab === 'all' || userDetailsTab === 'withdrawals') && (
              <div className="admin-subpanel rounded-xl p-3 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Total Withdraws: {selectedUserDetailsSummary.totalWithdrawCount}
                  </p>
                  <span className="font-mono text-[11px] font-bold text-white">
                    Total Amount: {selectedUserDetailsSummary.totalWithdrawAmount.toFixed(4)} USDT
                  </span>
                </div>
                {selectedUserDetailsSummary.userWithdrawsList.length === 0 ? (
                  <p className="text-zinc-500">No withdrawal requests yet.</p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {selectedUserDetailsSummary.userWithdrawsList.map((w) => (
                      <div
                        key={w.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-[#0D1017] border border-zinc-800/70 px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-white truncate">
                            {w.amountUsdt.toFixed(2)} USDT &middot; {w.address}
                          </p>
                          <p className="text-[10px] text-zinc-500">{w.date}</p>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                            w.status === 'Pending'
                              ? 'bg-amber-500/20 text-amber-300'
                              : w.status === 'Completed'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-red-500/20 text-red-300'
                          }`}
                        >
                          {w.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
