import React from 'react';
import { IconSettings, IconSubtitles } from './Icons';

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
      className="sticky top-0 z-30 border-b border-slate-800/80 bg-cinema-950/90 backdrop-blur-md"
      style={{
        paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
        paddingBottom: '0.75rem',
        paddingLeft: 'max(1rem, env(safe-area-inset-left))',
        paddingRight: 'max(1rem, env(safe-area-inset-right))',
      }}
    >
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-cinema-950 shadow-lg shadow-brand-500/20">
            <IconSubtitles className="h-5 w-5" />
          </div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-lg font-extrabold tracking-tight text-white sm:text-xl">
              ژێرنووس
            </h1>
            <span
              dir="ltr"
              style={{ unicodeBidi: 'isolate', display: 'inline-block' }}
              className="rounded-md bg-cinema-800 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-brand-400"
            >
              Zhernus
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {runningJobsCount > 0 && (
            <button
              type="button"
              onClick={onJumpToActivities}
              className="inline-flex items-center gap-2 rounded-xl border border-brand-500/40 bg-brand-500/15 px-3 py-1.5 text-xs font-bold text-brand-400 transition hover:bg-brand-500/25"
              title="بینینی ڤیدیۆکانی سەر وەرگێڕان"
            >
              <span className="h-2 w-2 animate-ping rounded-full bg-brand-400" />
              <span>{runningJobsCount} لە وەرگێڕاندایە</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            className="relative inline-flex items-center gap-2 rounded-xl border border-slate-700/80 bg-cinema-850 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-brand-500/50 hover:bg-cinema-800 hover:text-white active:scale-[0.98]"
            aria-label="ڕێکخستنەکان"
          >
            <IconSettings className="h-4 w-4 text-brand-400" />
            <span>ڕێکخستنەکان</span>
            {!hasKeysConfigured && (
              <span
                className="flex h-2.5 w-2.5"
                title="کلیلەکانی API داخڵ نەکراون"
              >
                <span className="absolute -top-1 -left-1 inline-flex h-3 w-3 animate-ping rounded-full bg-brand-400 opacity-75" />
                <span className="relative -top-1 -left-1 inline-flex h-3 w-3 rounded-full bg-brand-500" />
              </span>
            )}
          </button>
        </div>
      </div>
    </header>
  );
};
