import React from 'react';
import { BrandLogoLockup } from './BrandLogo';
import { IconSettings } from './Icons';

interface TopHeaderProps {
  hasKeysConfigured: boolean;
  runningJobsCount: number;
  onOpenSettings: () => void;
  onJumpToActivities: () => void;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  hasKeysConfigured,
  runningJobsCount,
  onOpenSettings,
  onJumpToActivities,
}) => {
  return (
    <header
      className="sticky top-0 z-30 border-b border-slate-800/80 bg-cinema-950/95 backdrop-blur-md"
      style={{
        paddingTop: 'calc(var(--header-base-pad, 12px) + env(safe-area-inset-top, 0px))',
        paddingBottom: '12px',
        paddingLeft: 'calc(var(--side-base-pad, 14px) + env(safe-area-inset-left, 0px))',
        paddingRight: 'calc(var(--side-base-pad, 14px) + env(safe-area-inset-right, 0px))',
      }}
    >
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2">
        <BrandLogoLockup />

        <div className="flex items-center gap-2">
          {runningJobsCount > 0 && (
            <button
              type="button"
              onClick={onJumpToActivities}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-brand-500/40 bg-brand-500/15 px-3 py-1.5 text-xs font-bold text-brand-400 transition hover:bg-brand-500/25 active:scale-[0.98]"
              title="بینینی ڤیدیۆکانی سەر وەرگێڕان"
            >
              <span className="h-2 w-2 shrink-0 animate-ping rounded-full bg-brand-400" />
              <span className="whitespace-nowrap">{runningJobsCount} لە وەرگێڕاندایە</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-700/80 bg-cinema-850 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-brand-500/50 hover:bg-cinema-800 hover:text-white active:scale-[0.98]"
            aria-label="ڕێکخستنەکان"
          >
            <IconSettings className="h-4 w-4 shrink-0 text-brand-400" />
            <span>ڕێکخستنەکان</span>
            {!hasKeysConfigured && (
              <span
                className="relative flex h-2.5 w-2.5 shrink-0"
                title="کلیلەکانی API داخڵ نەکراون"
              >
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-brand-400 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-brand-500" />
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
