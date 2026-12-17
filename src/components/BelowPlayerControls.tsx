import React, { useMemo, useRef, useState } from 'react';
import type { HistoryRecord, SubtitleCue, TranslationJob } from '../types';
import { renderKurdishBidiText } from '../lib/bidi';
import { formatDuration } from '../lib/storage';
import {
  buildSrtContent,
  buildVttContent,
  downloadSubtitleFile,
} from '../lib/subtitleExport';
import {
  IconCheck,
  IconChevronDown,
  IconClose,
  IconDownload,
  IconEdit,
  IconPlay,
  IconRefresh,
  IconTrash,
  IconVideoFile,
  IconYoutube,
} from './Icons';

export type LibraryHubTab = 'activities' | 'translated';

interface BelowPlayerControlsProps {
  hubSectionRef?: React.RefObject<HTMLDivElement>;
  activeHubTab: LibraryHubTab;
  onChangeHubTab: (tab: LibraryHubTab) => void;
  videoTitle: string;
  activeCacheKey: string | null;
  cues: SubtitleCue[];
  currentTime: number;
  syncOffsetSec: number;
  dualLanguage: boolean;
  activeJobs: TranslationJob[];
  historyItems: HistoryRecord[];
  hasSessionLocalFile: (cacheKey: string) => boolean;
  onAdjustSyncOffset: (deltaSec: number) => void;
  onResetSyncOffset: () => void;
  onToggleDualLanguage: () => void;
  onSeekTo: (seconds: number) => void;
  onEditCue: (cueId: number, newText: string) => void;
  onFocusActiveJob: (job: TranslationJob) => void;
  onCancelJob: (cacheKey: string) => void;
  onRetryJob: (job: TranslationJob) => void;
  onDismissFailedJob: (cacheKey: string) => void;
  onLoadHistoryItem: (item: HistoryRecord, localFile?: File) => void;
  onDeleteHistoryItem: (id: string) => void;
}

export const BelowPlayerControls: React.FC<BelowPlayerControlsProps> = ({
  hubSectionRef,
  activeHubTab,
  onChangeHubTab,
  videoTitle,
  activeCacheKey,
  cues,
  currentTime,
  syncOffsetSec,
  dualLanguage,
  activeJobs,
  historyItems,
  hasSessionLocalFile,
  onAdjustSyncOffset,
  onResetSyncOffset,
  onToggleDualLanguage,
  onSeekTo,
  onEditCue,
  onFocusActiveJob,
  onCancelJob,
  onRetryJob,
  onDismissFailedJob,
  onLoadHistoryItem,
  onDeleteHistoryItem,
}) => {
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [editingCueId, setEditingCueId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingHistoryRecord, setPendingHistoryRecord] = useState<HistoryRecord | null>(null);
  const reattachInputRef = useRef<HTMLInputElement | null>(null);

  const hasSubtitles = cues.length > 0;
  const effectiveTime = currentTime - syncOffsetSec;

  const activeCueId = useMemo(() => {
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (effectiveTime >= c.start && effectiveTime <= c.end) {
        return c.id;
      }
    }
    return null;
  }, [cues, effectiveTime]);

  const filteredHistoryItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return historyItems;
    return historyItems.filter((item) => item.title.toLowerCase().includes(q));
  }, [historyItems, searchQuery]);

  const runningJobsCount = useMemo(
    () =>
      activeJobs.filter(
        (j) => j.progress.stage !== 'error' && j.progress.stage !== 'completed'
      ).length,
    [activeJobs]
  );

  const handleExport = (format: 'srt' | 'vtt') => {
    if (!hasSubtitles) return;
    const content =
      format === 'srt'
        ? buildSrtContent(cues, syncOffsetSec, dualLanguage)
        : buildVttContent(cues, syncOffsetSec, dualLanguage);
    downloadSubtitleFile(content, videoTitle || 'zhernus', format);
  };

  const handleExportHistoryRecordSrt = (e: React.MouseEvent, item: HistoryRecord) => {
    e.stopPropagation();
    const content = buildSrtContent(item.cues, 0, false);
    downloadSubtitleFile(content, item.title || 'zhernus', 'srt');
  };

  const startEditing = (cue: SubtitleCue) => {
    setEditingCueId(cue.id);
    setEditDraft(cue.translatedText || cue.originalText);
  };

  const saveEdit = (cueId: number) => {
    const cleaned = editDraft.trim();
    if (cleaned) {
      onEditCue(cueId, cleaned);
    }
    setEditingCueId(null);
    setEditDraft('');
  };

  const formattedOffset =
    syncOffsetSec === 0
      ? '0.0s'
      : syncOffsetSec > 0
      ? `+${syncOffsetSec.toFixed(1)}s`
      : `${syncOffsetSec.toFixed(1)}s`;

  return (
    <section
      className="space-y-4"
      style={{
        paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
      }}
    >
      {/* Primary Action Bar: Export (.SRT / .VTT), Sync Offset (-0.5s / +0.5s), Dual-Language Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-800/80 bg-cinema-900/90 p-3 shadow-md sm:p-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!hasSubtitles}
            onClick={() => handleExport('srt')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/90 bg-cinema-850 px-3 py-2 text-xs font-bold text-slate-100 transition hover:border-brand-500/60 hover:bg-cinema-800 disabled:cursor-not-allowed disabled:opacity-40 sm:text-sm"
          >
            <IconDownload className="h-4 w-4 text-brand-400" />
            <span dir="ltr">.SRT</span>
          </button>

          <button
            type="button"
            disabled={!hasSubtitles}
            onClick={() => handleExport('vtt')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700/90 bg-cinema-850 px-3 py-2 text-xs font-bold text-slate-100 transition hover:border-brand-500/60 hover:bg-cinema-800 disabled:cursor-not-allowed disabled:opacity-40 sm:text-sm"
          >
            <IconDownload className="h-4 w-4 text-brand-400" />
            <span dir="ltr">.VTT</span>
          </button>
        </div>

        {/* Subtitle Sync Offset (-0.5s / +0.5s) */}
        <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-cinema-950 px-2 py-1">
          <span className="pl-1 text-xs font-medium text-slate-400">هاوکاتی:</span>
          <button
            type="button"
            disabled={!hasSubtitles}
            onClick={() => onAdjustSyncOffset(-0.5)}
            dir="ltr"
            className="rounded-lg bg-cinema-850 px-2 py-1 font-mono text-xs font-bold text-slate-200 transition hover:bg-cinema-800 hover:text-white disabled:opacity-40"
            title="پێشخستنی ژێرنووس بە ٠.٥ چرکە"
          >
            -0.5s
          </button>
          <button
            type="button"
            disabled={!hasSubtitles}
            onClick={onResetSyncOffset}
            dir="ltr"
            className={`min-w-[3.2rem] rounded-md px-1.5 py-1 text-center font-mono text-xs font-bold transition ${
              syncOffsetSec !== 0 ? 'bg-brand-500/20 text-brand-400' : 'text-slate-300'
            }`}
            title="کلیک بکە بۆ سفرکردنەوە"
          >
            {formattedOffset}
          </button>
          <button
            type="button"
            disabled={!hasSubtitles}
            onClick={() => onAdjustSyncOffset(0.5)}
            dir="ltr"
            className="rounded-lg bg-cinema-850 px-2 py-1 font-mono text-xs font-bold text-slate-200 transition hover:bg-cinema-800 hover:text-white disabled:opacity-40"
            title="دواخستنی ژێرنووس بە ٠.٥ چرکە"
          >
            +0.5s
          </button>
        </div>

        {/* Dual-Language Mode Toggle */}
        <button
          type="button"
          disabled={!hasSubtitles}
          onClick={onToggleDualLanguage}
          className={`rounded-xl border px-3.5 py-2 text-xs font-bold transition disabled:opacity-40 sm:text-sm ${
            dualLanguage
              ? 'border-brand-500/60 bg-brand-500/15 text-brand-400'
              : 'border-slate-700/90 bg-cinema-850 text-slate-300 hover:bg-cinema-800 hover:text-white'
          }`}
        >
          {dualLanguage ? 'جووت زمان: کوردی + ئەسڵی' : 'زمان: تەنها کوردی'}
        </button>
      </div>

      {/* Collapsible Click-to-Seek & Inline-Editable Transcript Panel */}
      <div className="overflow-hidden rounded-2xl border border-slate-800/80 bg-cinema-900/90 shadow-md">
        <button
          type="button"
          onClick={() => setTranscriptOpen((o) => !o)}
          className="flex w-full items-center justify-between px-4 py-3.5 text-right transition hover:bg-cinema-850/60"
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-bold text-white">دەقی تەواوی ژێرنووس</span>
            {hasSubtitles && (
              <span className="rounded-full bg-cinema-800 px-2.5 py-0.5 text-xs font-semibold text-brand-400">
                {cues.length} دێڕ
              </span>
            )}
          </div>
          <IconChevronDown
            className={`h-4 w-4 text-slate-400 transition-transform duration-200 ${
              transcriptOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {transcriptOpen && (
          <div className="max-h-80 divide-y divide-slate-800/70 overflow-y-auto border-t border-slate-800/80 bg-cinema-950/50">
            {!hasSubtitles ? (
              <p className="p-5 text-center text-xs text-slate-400">
                هێشتا هیچ ژێرنووسێک بۆ ڤیدیۆی سەر شاشە ئامادە نەکراوە.
              </p>
            ) : (
              cues.map((cue) => {
                const isActive = cue.id === activeCueId;
                const isEditing = editingCueId === cue.id;
                const displayStart = Math.max(0, cue.start + syncOffsetSec);

                return (
                  <div
                    key={cue.id}
                    className={`flex items-start gap-3 px-4 py-2.5 transition ${
                      isActive ? 'bg-brand-500/15' : 'hover:bg-cinema-900/90'
                    }`}
                  >
                    <button
                      type="button"
                      dir="ltr"
                      onClick={() => onSeekTo(displayStart)}
                      className={`mt-0.5 shrink-0 rounded-md px-2 py-0.5 font-mono text-xs font-semibold transition ${
                        isActive
                          ? 'bg-brand-500 text-cinema-950'
                          : 'bg-cinema-850 text-slate-300 hover:bg-cinema-800 hover:text-brand-400'
                      }`}
                    >
                      {formatDuration(displayStart)}
                    </button>

                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <div className="space-y-2">
                          <textarea
                            dir="rtl"
                            rows={2}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                saveEdit(cue.id);
                              } else if (e.key === 'Escape') {
                                setEditingCueId(null);
                              }
                            }}
                            className="w-full rounded-lg border border-brand-500 bg-cinema-950 px-3 py-1.5 text-sm text-white outline-none"
                            autoFocus
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => saveEdit(cue.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-brand-500 px-2.5 py-1 text-xs font-bold text-cinema-950 hover:bg-brand-400"
                            >
                              <IconCheck className="h-3.5 w-3.5" />
                              <span>پاشەکەوت</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingCueId(null)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-cinema-800"
                            >
                              <IconClose className="h-3.5 w-3.5" />
                              <span>لابردن</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div
                          onClick={() => onSeekTo(displayStart)}
                          className="cursor-pointer space-y-0.5"
                        >
                          <div
                            className={`text-sm font-medium ${
                              isActive ? 'text-brand-400' : 'text-slate-100'
                            }`}
                          >
                            {cue.translatedText ? (
                              renderKurdishBidiText(cue.translatedText)
                            ) : (
                              <span className="text-xs text-slate-400">
                                خەریکی وەرگێڕانە...
                              </span>
                            )}
                          </div>
                          {dualLanguage && cue.originalText && (
                            <p
                              dir="auto"
                              style={{ unicodeBidi: 'isolate' }}
                              className="text-xs text-slate-400"
                            >
                              {cue.originalText}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {!isEditing && cue.translatedText && (
                      <button
                        type="button"
                        onClick={() => startEditing(cue)}
                        className="mt-0.5 shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-cinema-800 hover:text-brand-400"
                        title="دەستکاریکردنی ئەم دێڕە"
                      >
                        <IconEdit className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Dedicated Two-Tab Hub: (1) چالاکییەکان (Active Translations) & (2) ڤیدیۆ وەرگێڕدراوەکان (Translated Videos) */}
      <div
        ref={hubSectionRef}
        className="rounded-2xl border border-slate-800/80 bg-cinema-900/90 p-3.5 shadow-md sm:p-4"
      >
        <input
          ref={reattachInputRef}
          type="file"
          accept="video/*,audio/*,.mp4,.mkv,.webm,.mov,.m4v"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && pendingHistoryRecord) {
              onLoadHistoryItem(pendingHistoryRecord, file);
            }
            setPendingHistoryRecord(null);
            e.target.value = '';
          }}
        />

        {/* Hub Tabs Header */}
        <div className="mb-3.5 grid grid-cols-2 gap-1.5 rounded-xl bg-cinema-950 p-1">
          <button
            type="button"
            onClick={() => onChangeHubTab('activities')}
            className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-extrabold transition sm:text-sm ${
              activeHubTab === 'activities'
                ? 'bg-cinema-800 text-brand-400 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {runningJobsCount > 0 && (
              <span className="h-2 w-2 animate-ping rounded-full bg-brand-400" />
            )}
            <span>چالاکییەکان</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                activeJobs.length > 0
                  ? 'bg-brand-500/20 text-brand-400'
                  : 'bg-cinema-900 text-slate-400'
              }`}
            >
              {activeJobs.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChangeHubTab('translated')}
            className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-xs font-extrabold transition sm:text-sm ${
              activeHubTab === 'translated'
                ? 'bg-cinema-800 text-brand-400 shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>ڤیدیۆ وەرگێڕدراوەکان</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                historyItems.length > 0
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-cinema-900 text-slate-400'
              }`}
            >
              {historyItems.length}
            </span>
          </button>
        </div>

        {/* TAB 1: چالاکییەکان (Videos Currently Being Translated) */}
        {activeHubTab === 'activities' && (
          <div className="space-y-2.5">
            {activeJobs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-cinema-950/50 px-4 py-7 text-center">
                <p className="text-xs font-semibold text-slate-300 sm:text-sm">
                  لە ئێستادا هیچ ڤیدیۆیەک لەژێر وەرگێڕاندا نییە
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  هەر ڤیدیۆیەک زیاد بکەیت، لێرە قۆناغ بە قۆناغ دەتوانیت چاودێریی وەرگێڕانەکەی بکەیت و هاوکات سەیری ڤیدیۆ وەرگێڕدراوەکانی تر بکەیت.
                </p>
              </div>
            ) : (
              activeJobs.map((job) => {
                const isFocused = job.cacheKey === activeCacheKey;
                const isError = job.progress.stage === 'error';

                return (
                  <div
                    key={job.cacheKey}
                    className={`rounded-xl border p-3 transition ${
                      isError
                        ? 'border-rose-500/40 bg-rose-950/20'
                        : isFocused
                        ? 'border-brand-500/50 bg-cinema-950/90'
                        : 'border-slate-800 bg-cinema-950/75 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      {/* Thumbnail / Icon */}
                      {job.sourceType === 'youtube' && job.youtubeId ? (
                        <img
                          src={`https://i.ytimg.com/vi/${job.youtubeId}/mqdefault.jpg`}
                          alt={job.title}
                          loading="lazy"
                          className="h-14 w-24 shrink-0 rounded-lg border border-slate-800 object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-20 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-cinema-850 text-brand-400">
                          <IconVideoFile className="h-6 w-6" />
                        </div>
                      )}

                      {/* Job Details */}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="truncate text-xs font-bold text-white sm:text-sm">
                            {job.title}
                          </p>
                          <div className="flex items-center gap-1.5">
                            {isFocused && (
                              <span className="rounded-md bg-brand-500/20 px-2 py-0.5 text-[10px] font-bold text-brand-400">
                                لەسەر شاشەیە
                              </span>
                            )}
                            {!isError && (
                              <span
                                dir="ltr"
                                className="rounded-md bg-cinema-850 px-2 py-0.5 font-mono text-xs font-bold text-brand-400"
                              >
                                {job.progress.percent}%
                              </span>
                            )}
                          </div>
                        </div>

                        <p
                          className={`text-xs font-medium ${
                            isError ? 'text-rose-300' : 'text-slate-300'
                          }`}
                        >
                          {job.progress.stageLabel}
                        </p>

                        {!isError && (
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-cinema-850">
                            <div
                              className="h-full rounded-full bg-gradient-to-l from-brand-400 to-brand-600 transition-all duration-300"
                              style={{
                                width: `${Math.max(3, Math.min(100, job.progress.percent))}%`,
                              }}
                            />
                          </div>
                        )}

                        {job.progress.detail && !isError && (
                          <p className="text-[11px] text-slate-400">{job.progress.detail}</p>
                        )}
                        {isError && job.progress.error && (
                          <p className="text-xs text-rose-300">{job.progress.error}</p>
                        )}

                        {/* Job Actions */}
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {!isFocused && (
                            <button
                              type="button"
                              onClick={() => onFocusActiveJob(job)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-cinema-850 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:border-brand-500/50 hover:text-white"
                            >
                              <IconPlay className="h-3.5 w-3.5 text-brand-400" />
                              <span>پیشاندان لە لێدەر</span>
                            </button>
                          )}

                          {!isError ? (
                            <button
                              type="button"
                              onClick={() => onCancelJob(job.cacheKey)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-cinema-900 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
                            >
                              <IconClose className="h-3.5 w-3.5" />
                              <span>ڕاگرتن</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => onRetryJob(job)}
                                className="inline-flex items-center gap-1 rounded-lg bg-brand-500 px-3 py-1 text-xs font-bold text-cinema-950 hover:bg-brand-400"
                              >
                                <IconRefresh className="h-3.5 w-3.5" />
                                <span>هەوڵدانەوە</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => onDismissFailedJob(job.cacheKey)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-cinema-800"
                              >
                                <span>لادان</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* TAB 2: ڤیدیۆ وەرگێڕدراوەکان (Completed Translated Videos Library) */}
        {activeHubTab === 'translated' && (
          <div className="space-y-3">
            {historyItems.length >= 3 && (
              <input
                type="text"
                dir="rtl"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="گەڕان بەدوای ناوی ڤیدیۆ وەرگێڕدراوەکان..."
                className="w-full rounded-xl border border-slate-800 bg-cinema-950 px-3.5 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none transition focus:border-brand-500 sm:text-sm"
              />
            )}

            {historyItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-cinema-950/50 px-4 py-7 text-center">
                <p className="text-xs font-semibold text-slate-300 sm:text-sm">
                  هێشتا هیچ ڤیدیۆیەکی وەرگێڕدراو پاشەکەوت نەکراوە
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  هەر ڤیدیۆیەک وەرگێڕانەکەی تەواو بێت، ڕاستەوخۆ دێتە ئەم بەشە و هەر کاتێک بتەوێت بەبێ تێچووی API دەکرێتەوە.
                </p>
              </div>
            ) : filteredHistoryItems.length === 0 ? (
              <p className="py-5 text-center text-xs text-slate-400">
                هیچ ڤیدیۆیەک بەم ناوە نەدۆزرایەوە.
              </p>
            ) : (
              <div className="max-h-[26rem] space-y-2.5 overflow-y-auto pl-0.5">
                {filteredHistoryItems.map((item) => {
                  const isCurrent = item.id === activeCacheKey;

                  const handleWatchClick = () => {
                    if (item.sourceType === 'youtube' || hasSessionLocalFile(item.id)) {
                      onLoadHistoryItem(item);
                    } else {
                      onLoadHistoryItem(item);
                      setPendingHistoryRecord(item);
                      reattachInputRef.current?.click();
                    }
                  };

                  return (
                    <div
                      key={item.id}
                      onClick={handleWatchClick}
                      className={`group flex cursor-pointer flex-col justify-between gap-3 rounded-xl border p-3 transition sm:flex-row sm:items-center ${
                        isCurrent
                          ? 'border-brand-500/55 bg-brand-500/10'
                          : 'border-slate-800 bg-cinema-950/75 hover:border-slate-700 hover:bg-cinema-950'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {/* Video Thumbnail */}
                        <div className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg border border-slate-800 bg-cinema-850">
                          {item.sourceType === 'youtube' && item.youtubeId ? (
                            <img
                              src={`https://i.ytimg.com/vi/${item.youtubeId}/mqdefault.jpg`}
                              alt={item.title}
                              loading="lazy"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-brand-400">
                              <IconVideoFile className="h-6 w-6" />
                            </div>
                          )}
                          <span
                            dir="ltr"
                            className="absolute bottom-1 left-1 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white"
                          >
                            {formatDuration(item.durationSec)}
                          </span>
                        </div>

                        {/* Metadata */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-xs font-bold text-slate-100 group-hover:text-white sm:text-sm">
                              {item.title}
                            </p>
                            {isCurrent && (
                              <span className="shrink-0 rounded-md bg-brand-500/20 px-2 py-0.5 text-[10px] font-bold text-brand-400">
                                لەسەر شاشەیە
                              </span>
                            )}
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            <span className="inline-flex items-center gap-1 text-emerald-300">
                              {item.sourceType === 'youtube' ? (
                                <IconYoutube className="h-3.5 w-3.5" />
                              ) : (
                                <IconVideoFile className="h-3.5 w-3.5" />
                              )}
                              {item.sourceType === 'youtube' ? 'یوتیوب' : 'فایلی ئامێر'}
                            </span>
                            <span>•</span>
                            <span>{item.cueCount} دێڕی کوردی</span>
                          </div>
                        </div>
                      </div>

                      {/* Actions: Watch, Direct .SRT Download, Delete */}
                      <div
                        className="flex shrink-0 items-center justify-end gap-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={handleWatchClick}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-extrabold text-cinema-950 transition hover:bg-brand-400"
                        >
                          <IconPlay className="h-3.5 w-3.5" />
                          <span>سەیرکردن</span>
                        </button>

                        <button
                          type="button"
                          onClick={(e) => handleExportHistoryRecordSrt(e, item)}
                          dir="ltr"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-cinema-850 px-2.5 py-1.5 text-xs font-bold text-slate-200 transition hover:border-brand-500/50 hover:text-white"
                          title="داگرتنی فایلی ژێرنووس (.SRT)"
                        >
                          <IconDownload className="h-3.5 w-3.5 text-brand-400" />
                          <span>.SRT</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onDeleteHistoryItem(item.id)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-400"
                          aria-label="سڕینەوە"
                          title="سڕینەوە لە لیستی وەرگێڕدراوەکان"
                        >
                          <IconTrash className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
