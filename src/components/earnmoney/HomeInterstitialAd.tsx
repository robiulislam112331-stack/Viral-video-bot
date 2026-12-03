import React, { useEffect, useState } from 'react';
import { ExternalLink, Loader2, ShieldAlert, Sparkles, X } from 'lucide-react';
import type { EarnMoneyConfig } from '../../types/earnMoney';
import { NO_AD_AVAILABLE_MESSAGE, loadAndShowVerifiedAd } from '../../utils/adVerification';
import { getMonetagDirectUrl, openExternalTelegramLink } from '../../utils/telegram';

interface HomeInterstitialAdProps {
  open: boolean;
  triggerCount: number;
  config: EarnMoneyConfig;
  onCloseToHome: () => void;
}

export const HomeInterstitialAd: React.FC<HomeInterstitialAdProps> = ({
  open,
  triggerCount,
  config,
  onCloseToHome,
}) => {
  const [phase, setPhase] = useState<'loading' | 'shown' | 'failed'>('loading');
  const [provider, setProvider] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setPhase('loading');
    setProvider('');
    setErrorMsg(null);

    void loadAndShowVerifiedAd({
      monetagLink: config.monetagLink,
      openDirectPopup: false,
      maxRetries: 1,
      isCancelled: () => cancelled,
      callbacks: {
        onAdLoaded: (p) => {
          if (cancelled) return;
          setProvider(p);
        },
        onAdImpression: (p) => {
          if (cancelled) return;
          setProvider(p);
          setPhase('shown');
        },
        onAdFailedToLoad: (msg) => {
          if (cancelled) return;
          setErrorMsg(msg || NO_AD_AVAILABLE_MESSAGE);
          setPhase('failed');
        },
      },
    });

    return () => {
      cancelled = true;
    };
  }, [open, triggerCount, config.monetagLink]);

  if (!open) return null;

  const directUrl = (config.monetagDirectLink || '').trim() || getMonetagDirectUrl(config.monetagLink);

  return (
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-[#070B09] text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Interstitial Advertisement"
    >
      {/* Top Bar: Small "Ad" Label + Close (X) Button */}
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/10 bg-black/40">
        <span className="inline-flex items-center rounded-md bg-amber-400/20 border border-amber-400/40 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-widest text-amber-300">
          Ad
        </span>

        <button
          type="button"
          onClick={onCloseToHome}
          aria-label="Close Ad and Go Home"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 border border-white/20 text-white hover:bg-white/20 active:scale-95 transition-all"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Full-screen Interstitial Ad Content */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
        <div className="w-full max-w-sm rounded-3xl border border-white/10 bg-[#0E1612] p-6 shadow-2xl space-y-5">
          {phase === 'loading' && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#00944A]/20 border border-[#00944A]/40 text-[#00C864]">
                <Loader2 className="h-8 w-8 animate-spin" />
              </div>
              <div className="space-y-1.5">
                <p className="font-display text-lg font-extrabold text-white">
                  Loading Sponsored Ad...
                </p>
                <p className="text-xs text-zinc-400">
                  Preparing full-screen interstitial before opening Home.
                </p>
              </div>
            </>
          )}

          {phase === 'shown' && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#00944A]/20 border border-[#00944A]/40 text-[#00C864]">
                <Sparkles className="h-8 w-8" />
              </div>
              <div className="space-y-1.5">
                <p className="font-display text-xl font-extrabold text-white">
                  {config.botName} Sponsored Partner
                </p>
                <p className="text-xs leading-relaxed text-zinc-300">
                  Earn daily USDT BEP20 rewards by watching verified sponsored ad slots and finishing tasks.
                </p>
                {provider && (
                  <p className="text-[11px] font-semibold text-emerald-400">
                    Verified Ad Network: {provider}
                  </p>
                )}
              </div>

              {directUrl && (
                <a
                  href={directUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    if (openExternalTelegramLink(directUrl)) {
                      e.preventDefault();
                    }
                  }}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl bg-[#00944A] px-4 py-3 text-xs font-extrabold text-white shadow-lg hover:bg-[#00a854]"
                >
                  <span>Visit Sponsored Offer</span>
                  <ExternalLink className="h-4 w-4" />
                </a>
              )}
            </>
          )}

          {phase === 'failed' && (
            <>
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-red-500/15 border border-red-500/35 text-red-400">
                <ShieldAlert className="h-8 w-8" />
              </div>
              <div className="space-y-1.5">
                <p className="font-display text-base font-extrabold text-red-300">
                  {errorMsg || NO_AD_AVAILABLE_MESSAGE}
                </p>
                <p className="text-xs text-zinc-400">
                  Tap the close (X) button above to continue to Home.
                </p>
              </div>
            </>
          )}

          <button
            type="button"
            onClick={onCloseToHome}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-bold text-zinc-200 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
            <span>Close Ad &amp; Go to Home</span>
          </button>
        </div>
      </div>
    </div>
  );
};
