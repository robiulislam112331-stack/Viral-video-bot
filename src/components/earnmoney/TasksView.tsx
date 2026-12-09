import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Flame,
  Loader2,
  PlayCircle,
  PlusCircle,
  ShieldCheck,
} from 'lucide-react';
import {
  formatCooldownRemaining,
  getTaskRemainingCooldownMs,
  isTaskCompletedForUser,
  normalizeTaskType,
} from '../../data/defaultEarnMoneyState';
import type {
  AdFlowStatus,
  BonusTaskItem,
  EarnMoneyConfig,
  EarnMoneyState,
  ModalType,
} from '../../types/earnMoney';
import {
  formatAdCooldownTimer,
  formatRewardDisplay,
  NO_AD_AVAILABLE_MESSAGE,
} from '../../utils/adVerification';

interface TasksViewProps {
  state: EarnMoneyState;
  config: EarnMoneyConfig;
  adFlowStatus: AdFlowStatus;
  adWatchRemaining: number;
  adCooldownRemaining: number;
  adReadySlotId: number | null;
  onStartAd: (slotId?: number) => void;
  onClaimAd: () => void;
  onOpenModal: (modal: ModalType) => void;
  onCompleteBonusTask: (task: BonusTaskItem) => void;
}

export const TasksView: React.FC<TasksViewProps> = ({
  state,
  config,
  adFlowStatus,
  adWatchRemaining,
  adCooldownRemaining,
  adReadySlotId,
  onStartAd,
  onClaimAd,
  onOpenModal,
  onCompleteBonusTask,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 10000);
    return () => window.clearInterval(id);
  }, []);

  const visibleTasks = state.bonusTasks.filter((t) => {
    if (t.active === false) return false;
    const taskType = normalizeTaskType(t.taskType, t.badge);
    if (taskType === 'Permanent') return true;
    return !isTaskCompletedForUser(t, state, nowMs);
  });

  const availableTasksCount = visibleTasks.filter(
    (t) => !isTaskCompletedForUser(t, state, nowMs)
  ).length;
  const dailyTotal = Math.max(
    1,
    Number(config.dailyAdsLimitPerUser) || Number(state.dailyAdsTotal) || 1
  );
  const completedCount = Math.min(dailyTotal, state.dailyAdsCompleted || 0);
  const nextSlot = Math.min(dailyTotal, completedCount + 1);
  const limitReached = completedCount >= dailyTotal;
  const dailyCeiling = Number((dailyTotal * (Number(config.perAdViewReward) || 0)).toFixed(4));
  const progressPct = Math.min(100, Math.round((completedCount / dailyTotal) * 100));
  const adsSlotEmpty = !config.premiumAdsEnabled || config.premiumAdsBudget <= 0;
  const inCooldown = adFlowStatus === 'cooldown' || adCooldownRemaining > 0;

  return (
    <div className="space-y-5">
      {/* Premium Ads Card */}
      <section className="mf-card-3d p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="mf-icon-circle flex h-11 w-11 items-center justify-center">
              <PlayCircle className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-extrabold text-[#111827]">
                  Premium Ads
                </h2>
                {adsSlotEmpty ? (
                  <span className="inline-flex items-center rounded-full bg-red-500/10 px-2 py-0.5 text-[10px] font-extrabold text-red-600">
                    EMPTY
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-500/15 px-2 py-0.5 text-[10px] font-extrabold text-orange-600">
                    <Flame className="h-3 w-3" />
                    HOT
                  </span>
                )}
              </div>
              <p className="text-xs font-medium text-slate-500">
                {adsSlotEmpty
                  ? 'Premium Ads Slot Empty'
                  : `Daily Limit: ${completedCount}/${dailyTotal} (Max $${dailyCeiling.toFixed(4)})`}
              </p>
            </div>
          </div>
          <span className="font-mono text-sm font-bold text-[#00944A] tabular-nums whitespace-nowrap">
            +{formatRewardDisplay(config.perAdViewReward)} USDT
          </span>
        </div>

        <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#00A854] to-[#00944A] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {adsSlotEmpty ? (
            <button
              type="button"
              disabled
              className="mf-btn-green-3d flex min-h-[46px] items-center justify-center px-4 py-2.5 text-sm font-extrabold sm:col-span-2 disabled:opacity-50"
            >
              Premium Ads Slot Empty
            </button>
          ) : limitReached ? (
            <button
              type="button"
              disabled
              className="mf-btn-green-3d flex min-h-[46px] items-center justify-center px-4 py-2.5 text-sm font-extrabold sm:col-span-2 disabled:opacity-50"
            >
              All Slots Completed
            </button>
          ) : adFlowStatus === 'ready_to_claim' ? (
            <button
              type="button"
              onClick={onClaimAd}
              className="mf-btn-green-3d flex min-h-[46px] items-center justify-center gap-2 px-4 py-2.5 text-sm font-extrabold sm:col-span-2"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                Claim +{formatRewardDisplay(config.perAdViewReward)} USDT
                {adReadySlotId ? ` (#${adReadySlotId})` : ''}
              </span>
            </button>
          ) : adFlowStatus === 'claiming' ? (
            <button
              type="button"
              disabled
              className="mf-btn-green-3d flex min-h-[46px] items-center justify-center gap-2 px-4 py-2.5 text-sm font-extrabold sm:col-span-2 disabled:opacity-70"
            >
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Claiming Reward...</span>
            </button>
          ) : adFlowStatus === 'watching' ? (
            <button
              type="button"
              disabled
              aria-disabled="true"
              className="flex min-h-[46px] cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-slate-100 px-4 py-2.5 text-xs font-extrabold text-slate-400 sm:col-span-2 tabular-nums"
            >
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              <span>Claim +{formatRewardDisplay(config.perAdViewReward)} USDT</span>
            </button>
          ) : inCooldown ? (
            <button
              type="button"
              disabled
              className="flex min-h-[46px] cursor-not-allowed items-center justify-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-extrabold text-amber-800 sm:col-span-2 tabular-nums"
            >
              <Clock className="h-4 w-4 shrink-0" />
              <span>Wait {formatAdCooldownTimer(adCooldownRemaining)}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onStartAd(nextSlot)}
              className="mf-btn-green-3d flex min-h-[46px] items-center justify-center px-4 py-2.5 text-sm font-extrabold sm:col-span-2"
            >
              Start {nextSlot}
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenModal('slots_list')}
            className="mf-btn-outline-3d flex min-h-[46px] items-center justify-center px-4 py-2.5 text-xs font-extrabold whitespace-nowrap"
          >
            View All Slots
          </button>
        </div>

        {adFlowStatus === 'watching' && (
          <p className="mt-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-center text-xs font-extrabold text-[#00944A] tabular-nums">
            Watching Ad... {adWatchRemaining}
          </p>
        )}

        {inCooldown && (
          <p className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-center text-xs font-bold text-amber-800">
            {NO_AD_AVAILABLE_MESSAGE} ({formatAdCooldownTimer(adCooldownRemaining)})
          </p>
        )}
      </section>

      {/* BONUS TASKS Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="font-display text-sm font-extrabold uppercase tracking-wide text-[#111827]">
            BONUS TASKS
          </h2>
          <span className="text-xs font-bold text-[#00944A] tabular-nums">
            {availableTasksCount} Available
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          {visibleTasks.map((task) => {
            const isDone = isTaskCompletedForUser(task, state, nowMs);
            const remainingMs = isDone
              ? getTaskRemainingCooldownMs(task, state, nowMs)
              : 0;
            const countdownLabel =
              isDone && remainingMs > 0
                ? `COMPLETED - Next in ${formatCooldownRemaining(remainingMs)}`
                : null;

            return (
              <article
                key={task.id}
                className="mf-card-3d flex items-center justify-between gap-3 p-4"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="mf-icon-circle flex h-11 w-11 shrink-0 items-center justify-center">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate font-display text-sm font-extrabold text-[#111827]">
                      {task.title}
                    </h3>
                    <p className="mt-0.5 font-mono text-xs font-bold text-[#00944A] tabular-nums">
                      +{task.rewardUsdt.toFixed(2)} USDT
                    </p>
                    {countdownLabel && (
                      <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 tabular-nums">
                        <Clock className="h-3 w-3 shrink-0" />
                        <span>{countdownLabel}</span>
                      </p>
                    )}
                  </div>
                </div>

                {isDone ? (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    title={countdownLabel || 'Completed'}
                    className="inline-flex min-h-[42px] shrink-0 cursor-not-allowed items-center gap-1.5 rounded-[20px] border border-slate-200 bg-slate-100 px-3.5 py-2 text-xs font-extrabold text-slate-400"
                  >
                    <span>{countdownLabel ? 'Claim' : 'Completed ✅'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onCompleteBonusTask(task)}
                    className="mf-btn-outline-3d min-h-[42px] shrink-0 px-4 py-2 text-xs font-extrabold"
                  >
                    VERIFY
                  </button>
                )}
              </article>
            );
          })}

          {/* Add Your Task Card: Dashed border 3D style */}
          <button
            type="button"
            onClick={() => onOpenModal('add_task')}
            className="mf-btn-3d flex min-h-[82px] items-center justify-center gap-3 !border-2 !border-dashed !border-[#00944A]/45 p-4 text-center"
          >
            <span className="mf-icon-circle flex h-10 w-10 items-center justify-center">
              <PlusCircle className="h-5 w-5" />
            </span>
            <div className="text-left">
              <p className="font-display text-sm font-extrabold text-[#111827]">
                Add Your Task
              </p>
              <p className="text-xs font-medium text-slate-500">
                Promote your Telegram channel or app for USDT rewards
              </p>
            </div>
          </button>
        </div>
      </section>
    </div>
  );
};
