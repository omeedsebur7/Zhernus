import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveVideoSource,
  AppSettings,
  HistoryRecord,
  PipelineProgress,
  SubtitleCue,
  SubtitleStyle,
  TranslationJob,
} from './types';
import {
  deleteSubtitleHistoryItem,
  getCachedSubtitles,
  listSubtitleHistory,
  updateCachedCueLine,
} from './lib/db';
import { normalizeSoraniSubtitleText } from './lib/soraniPostProcessor';
import {
  getLocalFileFingerprint,
  getYouTubeCacheKey,
  loadSettings,
  saveSettings,
  saveSubtitleStyle,
} from './lib/storage';
import {
  runLocalFileSubtitlePipeline,
  runYouTubeSubtitlePipeline,
} from './lib/subtitlePipeline';
import { TopHeader } from './components/TopHeader';
import { SourceSelector } from './components/SourceSelector';
import {
  VideoPlayerSection,
  type VideoPlayerHandle,
} from './components/VideoPlayerSection';
import {
  BelowPlayerControls,
  type LibraryHubTab,
} from './components/BelowPlayerControls';
import { SettingsModal } from './components/SettingsModal';

const IDLE_PROGRESS: PipelineProgress = {
  stage: 'idle',
  percent: 0,
  stageLabel: '',
};

const MAX_CONCURRENT_TRANSLATION_JOBS = 2;

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [activeSource, setActiveSource] = useState<ActiveVideoSource | null>(null);
  const [completedCuesMap, setCompletedCuesMap] = useState<Map<string, SubtitleCue[]>>(
    () => new Map()
  );
  const [cachedStatusKey, setCachedStatusKey] = useState<string | null>(null);

  const [activeJobs, setActiveJobs] = useState<TranslationJob[]>([]);
  const [activeHubTab, setActiveHubTab] = useState<LibraryHubTab>('translated');
  const [historyItems, setHistoryItems] = useState<HistoryRecord[]>([]);

  const [currentTime, setCurrentTime] = useState(0);
  const [syncOffsetSec, setSyncOffsetSec] = useState(0);
  const [dualLanguage, setDualLanguage] = useState(false);

  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const hubSectionRef = useRef<HTMLDivElement>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const activeSourceKeyRef = useRef<string | null>(null);

  // Per-job AbortControllers and lightweight OS File pointers (zero RAM bloat)
  const jobControllersRef = useRef<Map<string, AbortController>>(new Map());
  const sessionLocalFilesRef = useRef<Map<string, File>>(new Map());
  const runningCountRef = useRef<number>(0);
  const pendingQueueRef = useRef<Array<() => void>>([]);
  const settingsRef = useRef<AppSettings>(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    activeSourceKeyRef.current = activeSource?.cacheKey || null;
  }, [activeSource?.cacheKey]);

  const revokeCurrentObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokeCurrentObjectUrl();
      jobControllersRef.current.forEach((ctrl) => ctrl.abort());
      jobControllersRef.current.clear();
    };
  }, [revokeCurrentObjectUrl]);

  const refreshHistory = useCallback(async () => {
    const items = await listSubtitleHistory();
    setHistoryItems(items);
  }, []);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  const pumpJobQueue = useCallback(() => {
    while (
      runningCountRef.current < MAX_CONCURRENT_TRANSLATION_JOBS &&
      pendingQueueRef.current.length > 0
    ) {
      const nextStart = pendingQueueRef.current.shift();
      if (nextStart) {
        runningCountRef.current++;
        nextStart();
      }
    }
  }, []);

  const mountSourceInPlayer = useCallback(
    (nextSource: Omit<ActiveVideoSource, 'localObjectUrl'>, localFile?: File) => {
      revokeCurrentObjectUrl();
      let objectUrl: string | undefined;
      const resolvedFile =
        localFile || sessionLocalFilesRef.current.get(nextSource.cacheKey);
      if (resolvedFile) {
        objectUrl = URL.createObjectURL(resolvedFile);
        activeObjectUrlRef.current = objectUrl;
      }
      setSyncOffsetSec(0);
      setActiveSource({
        ...nextSource,
        localObjectUrl: objectUrl,
      });
    },
    [revokeCurrentObjectUrl]
  );

  const handleSaveSettings = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const handleUpdateSubtitleStyle = (nextStyle: SubtitleStyle) => {
    setSettings((prev) => ({ ...prev, subtitleStyle: nextStyle }));
    saveSubtitleStyle(nextStyle);
  };

  // Enqueue or focus a YouTube Video translation job
  const enqueueYouTubeVideo = useCallback(
    async (videoId: string, rawUrl: string, forceRefresh = false) => {
      const cacheKey = getYouTubeCacheKey(videoId);

      // 1. Check if already translating right now
      const existingJob = activeJobs.find(
        (j) => j.cacheKey === cacheKey && j.progress.stage !== 'error'
      );
      if (existingJob && !forceRefresh) {
        mountSourceInPlayer({
          cacheKey,
          type: 'youtube',
          title: existingJob.title,
          youtubeId: videoId,
          youtubeUrl: rawUrl,
        });
        setActiveHubTab('activities');
        return;
      }

      // 2. Check IndexedDB instant cache ($0 cost) unless forceRefresh
      if (!forceRefresh) {
        const cached = await getCachedSubtitles(cacheKey);
        if (cached && cached.cues.length > 0) {
          setCompletedCuesMap((prev) => {
            const next = new Map(prev);
            next.set(cacheKey, cached.cues);
            return next;
          });
          setCachedStatusKey(cacheKey);
          mountSourceInPlayer({
            cacheKey,
            type: 'youtube',
            title: cached.title,
            youtubeId: videoId,
            youtubeUrl: rawUrl,
          });
          setActiveHubTab('translated');
          return;
        }
      }

      // Cancel any previous errored/stale controller for this cacheKey
      jobControllersRef.current.get(cacheKey)?.abort();

      const initialTitle = `YouTube (${videoId})`;
      const newJob: TranslationJob = {
        cacheKey,
        sourceType: 'youtube',
        title: initialTitle,
        youtubeId: videoId,
        youtubeUrl: rawUrl,
        progress: {
          stage: 'queued',
          percent: 2,
          stageLabel: 'لە ڕیزی وەرگێڕاندایە...',
        },
        partialCues: [],
        startedAt: Date.now(),
      };

      setActiveJobs((prev) => [
        newJob,
        ...prev.filter((j) => j.cacheKey !== cacheKey),
      ]);
      setActiveHubTab('activities');

      // Focus in player if player is empty, already showing this video, or no active video playing
      if (!activeSourceKeyRef.current || activeSourceKeyRef.current === cacheKey || forceRefresh) {
        setCachedStatusKey(null);
        mountSourceInPlayer({
          cacheKey,
          type: 'youtube',
          title: initialTitle,
          youtubeId: videoId,
          youtubeUrl: rawUrl,
        });
      }

      const controller = new AbortController();
      jobControllersRef.current.set(cacheKey, controller);

      const executeTask = async () => {
        if (controller.signal.aborted) {
          runningCountRef.current = Math.max(0, runningCountRef.current - 1);
          pumpJobQueue();
          return;
        }

        try {
          const { record } = await runYouTubeSubtitlePipeline({
            videoId,
            youtubeUrl: rawUrl,
            settings: settingsRef.current,
            forceRefresh: true,
            signal: controller.signal,
            onTitleResolved: (resolvedTitle) => {
              setActiveJobs((prev) =>
                prev.map((j) =>
                  j.cacheKey === cacheKey ? { ...j, title: resolvedTitle } : j
                )
              );
              setActiveSource((prev) =>
                prev && prev.cacheKey === cacheKey ? { ...prev, title: resolvedTitle } : prev
              );
            },
            onProgress: (p) => {
              setActiveJobs((prev) =>
                prev.map((j) => (j.cacheKey === cacheKey ? { ...j, progress: p } : j))
              );
            },
            onPartialCues: (partialCues, resolvedTitle) => {
              setActiveJobs((prev) =>
                prev.map((j) =>
                  j.cacheKey === cacheKey
                    ? {
                        ...j,
                        partialCues,
                        title: resolvedTitle || j.title,
                      }
                    : j
                )
              );
            },
          });

          jobControllersRef.current.delete(cacheKey);
          setCompletedCuesMap((prev) => {
            const next = new Map(prev);
            next.set(cacheKey, record.cues);
            return next;
          });
          setActiveSource((prev) =>
            prev && prev.cacheKey === cacheKey ? { ...prev, title: record.title } : prev
          );

          // Remove finished job from چالاکییەکان and refresh ڤیدیۆ وەرگێڕدراوەکان!
          setActiveJobs((prev) => {
            const remaining = prev.filter((j) => j.cacheKey !== cacheKey);
            if (remaining.length === 0) {
              setActiveHubTab('translated');
            }
            return remaining;
          });
          await refreshHistory();
        } catch (err) {
          jobControllersRef.current.delete(cacheKey);
          if (err instanceof DOMException && err.name === 'AbortError') {
            setActiveJobs((prev) => prev.filter((j) => j.cacheKey !== cacheKey));
          } else {
            const errMsg = err instanceof Error ? err.message : 'هەڵەیەکی نەزانراو ڕوویدا.';
            setActiveJobs((prev) =>
              prev.map((j) =>
                j.cacheKey === cacheKey
                  ? {
                      ...j,
                      progress: {
                        stage: 'error',
                        percent: 0,
                        stageLabel: 'پڕۆسەی وەرگێڕان وەستا',
                        error: errMsg,
                      },
                    }
                  : j
              )
            );
          }
        } finally {
          runningCountRef.current = Math.max(0, runningCountRef.current - 1);
          pumpJobQueue();
        }
      };

      pendingQueueRef.current.push(executeTask);
      pumpJobQueue();
    },
    [activeJobs, mountSourceInPlayer, pumpJobQueue, refreshHistory]
  );

  // Enqueue or focus a Local Video File translation job
  const enqueueLocalFile = useCallback(
    async (file: File, forceRefresh = false) => {
      const fileMeta = {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
      };
      const cacheKey = getLocalFileFingerprint(fileMeta);
      const cleanTitle = file.name.replace(/\.[^/.]+$/, '') || file.name;

      sessionLocalFilesRef.current.set(cacheKey, file);

      const existingJob = activeJobs.find(
        (j) => j.cacheKey === cacheKey && j.progress.stage !== 'error'
      );
      if (existingJob && !forceRefresh) {
        mountSourceInPlayer(
          {
            cacheKey,
            type: 'local',
            title: cleanTitle,
            fileMeta,
          },
          file
        );
        setActiveHubTab('activities');
        return;
      }

      if (!forceRefresh) {
        const cached = await getCachedSubtitles(cacheKey);
        if (cached && cached.cues.length > 0) {
          setCompletedCuesMap((prev) => {
            const next = new Map(prev);
            next.set(cacheKey, cached.cues);
            return next;
          });
          setCachedStatusKey(cacheKey);
          mountSourceInPlayer(
            {
              cacheKey,
              type: 'local',
              title: cached.title,
              fileMeta,
            },
            file
          );
          setActiveHubTab('translated');
          return;
        }
      }

      jobControllersRef.current.get(cacheKey)?.abort();

      const newJob: TranslationJob = {
        cacheKey,
        sourceType: 'local',
        title: cleanTitle,
        fileMeta,
        progress: {
          stage: 'queued',
          percent: 2,
          stageLabel: 'لە ڕیزی وەرگێڕاندایە...',
        },
        partialCues: [],
        startedAt: Date.now(),
      };

      setActiveJobs((prev) => [
        newJob,
        ...prev.filter((j) => j.cacheKey !== cacheKey),
      ]);
      setActiveHubTab('activities');

      if (!activeSourceKeyRef.current || activeSourceKeyRef.current === cacheKey || forceRefresh) {
        setCachedStatusKey(null);
        mountSourceInPlayer(
          {
            cacheKey,
            type: 'local',
            title: cleanTitle,
            fileMeta,
          },
          file
        );
      }

      const controller = new AbortController();
      jobControllersRef.current.set(cacheKey, controller);

      const executeTask = async () => {
        if (controller.signal.aborted) {
          runningCountRef.current = Math.max(0, runningCountRef.current - 1);
          pumpJobQueue();
          return;
        }

        try {
          const { record } = await runLocalFileSubtitlePipeline({
            file,
            settings: settingsRef.current,
            forceRefresh: true,
            signal: controller.signal,
            onProgress: (p) => {
              setActiveJobs((prev) =>
                prev.map((j) => (j.cacheKey === cacheKey ? { ...j, progress: p } : j))
              );
            },
            onPartialCues: (partialCues) => {
              setActiveJobs((prev) =>
                prev.map((j) => (j.cacheKey === cacheKey ? { ...j, partialCues } : j))
              );
            },
          });

          jobControllersRef.current.delete(cacheKey);
          setCompletedCuesMap((prev) => {
            const next = new Map(prev);
            next.set(cacheKey, record.cues);
            return next;
          });

          setActiveJobs((prev) => {
            const remaining = prev.filter((j) => j.cacheKey !== cacheKey);
            if (remaining.length === 0) {
              setActiveHubTab('translated');
            }
            return remaining;
          });
          await refreshHistory();
        } catch (err) {
          jobControllersRef.current.delete(cacheKey);
          if (err instanceof DOMException && err.name === 'AbortError') {
            setActiveJobs((prev) => prev.filter((j) => j.cacheKey !== cacheKey));
          } else {
            const errMsg = err instanceof Error ? err.message : 'هەڵەیەکی نەزانراو ڕوویدا.';
            setActiveJobs((prev) =>
              prev.map((j) =>
                j.cacheKey === cacheKey
                  ? {
                      ...j,
                      progress: {
                        stage: 'error',
                        percent: 0,
                        stageLabel: 'پڕۆسەی وەرگێڕان وەستا',
                        error: errMsg,
                      },
                    }
                  : j
              )
            );
          }
        } finally {
          runningCountRef.current = Math.max(0, runningCountRef.current - 1);
          pumpJobQueue();
        }
      };

      pendingQueueRef.current.push(executeTask);
      pumpJobQueue();
    },
    [activeJobs, mountSourceInPlayer, pumpJobQueue, refreshHistory]
  );

  const cancelJobByKey = useCallback((cacheKey: string) => {
    const ctrl = jobControllersRef.current.get(cacheKey);
    if (ctrl) {
      ctrl.abort();
      jobControllersRef.current.delete(cacheKey);
    }
    setActiveJobs((prev) => prev.filter((j) => j.cacheKey !== cacheKey));
  }, []);

  const retryJob = useCallback(
    (job: TranslationJob) => {
      if (job.sourceType === 'youtube' && job.youtubeId) {
        enqueueYouTubeVideo(
          job.youtubeId,
          job.youtubeUrl || `https://www.youtube.com/watch?v=${job.youtubeId}`,
          true
        );
      } else if (job.sourceType === 'local') {
        const file = sessionLocalFilesRef.current.get(job.cacheKey);
        if (file) {
          enqueueLocalFile(file, true);
        }
      }
    },
    [enqueueLocalFile, enqueueYouTubeVideo]
  );

  const focusActiveJobInPlayer = useCallback(
    (job: TranslationJob) => {
      setCachedStatusKey(null);
      mountSourceInPlayer({
        cacheKey: job.cacheKey,
        type: job.sourceType,
        title: job.title,
        youtubeId: job.youtubeId,
        youtubeUrl: job.youtubeUrl,
        fileMeta: job.fileMeta,
      });
      playerRef.current?.scrollIntoView();
    },
    [mountSourceInPlayer]
  );

  const handleAttachLocalCopyForBlockedYouTube = useCallback(
    (file: File) => {
      revokeCurrentObjectUrl();
      const objectUrl = URL.createObjectURL(file);
      activeObjectUrlRef.current = objectUrl;
      if (activeSource?.cacheKey) {
        sessionLocalFilesRef.current.set(activeSource.cacheKey, file);
      }
      setActiveSource((prev) => (prev ? { ...prev, localObjectUrl: objectUrl } : prev));
    },
    [activeSource?.cacheKey, revokeCurrentObjectUrl]
  );

  const handleRetryOrRefreshActive = useCallback(
    (forceRefresh: boolean) => {
      if (!activeSource) return;
      if (activeSource.type === 'youtube' && activeSource.youtubeId) {
        enqueueYouTubeVideo(
          activeSource.youtubeId,
          activeSource.youtubeUrl || `https://www.youtube.com/watch?v=${activeSource.youtubeId}`,
          forceRefresh
        );
      } else if (activeSource.type === 'local') {
        const file = sessionLocalFilesRef.current.get(activeSource.cacheKey);
        if (file) {
          enqueueLocalFile(file, forceRefresh);
        }
      }
    },
    [activeSource, enqueueLocalFile, enqueueYouTubeVideo]
  );

  const handleLoadHistoryItem = useCallback(
    (item: HistoryRecord, localFile?: File) => {
      if (localFile) {
        sessionLocalFilesRef.current.set(item.id, localFile);
      }
      setCompletedCuesMap((prev) => {
        const next = new Map(prev);
        next.set(item.id, item.cues);
        return next;
      });
      setCachedStatusKey(item.id);

      if (item.sourceType === 'youtube' && item.youtubeId) {
        mountSourceInPlayer({
          cacheKey: item.id,
          type: 'youtube',
          title: item.title,
          youtubeId: item.youtubeId,
          youtubeUrl: item.youtubeUrl || `https://www.youtube.com/watch?v=${item.youtubeId}`,
        });
      } else {
        mountSourceInPlayer(
          {
            cacheKey: item.id,
            type: 'local',
            title: item.title,
            fileMeta: item.fileMeta,
          },
          localFile
        );
      }
      playerRef.current?.scrollIntoView();
    },
    [mountSourceInPlayer]
  );

  const handleEditCue = useCallback(
    async (cueId: number, newText: string) => {
      const key = activeSource?.cacheKey;
      if (!key) return;

      const normalizedText = normalizeSoraniSubtitleText(newText);
      if (!normalizedText) return;

      setCompletedCuesMap((prev) => {
        const existing = prev.get(key);
        if (!existing) return prev;
        const next = new Map(prev);
        next.set(
          key,
          existing.map((c) => (c.id === cueId ? { ...c, translatedText: normalizedText } : c))
        );
        return next;
      });

      await updateCachedCueLine(key, cueId, normalizedText);
      await refreshHistory();
    },
    [activeSource?.cacheKey, refreshHistory]
  );

  const handleDeleteHistoryItem = useCallback(
    async (id: string) => {
      await deleteSubtitleHistoryItem(id);
      setCompletedCuesMap((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      await refreshHistory();
    },
    [refreshHistory]
  );

  // Derive live cues & progress for whichever video is currently displayed in the player
  const activeJobForPlayer = useMemo(
    () =>
      activeSource
        ? activeJobs.find((j) => j.cacheKey === activeSource.cacheKey) || null
        : null,
    [activeJobs, activeSource]
  );

  const displayedCues = useMemo(() => {
    if (!activeSource) return [];
    if (activeJobForPlayer && activeJobForPlayer.partialCues.length > 0) {
      return activeJobForPlayer.partialCues;
    }
    const fromCompleted = completedCuesMap.get(activeSource.cacheKey);
    if (fromCompleted) return fromCompleted;

    const fromHistory = historyItems.find((h) => h.id === activeSource.cacheKey);
    return fromHistory ? fromHistory.cues : [];
  }, [activeJobForPlayer, activeSource, completedCuesMap, historyItems]);

  const displayedProgress: PipelineProgress = useMemo(() => {
    if (!activeSource) return IDLE_PROGRESS;
    if (activeJobForPlayer) return activeJobForPlayer.progress;
    if (displayedCues.length > 0) {
      const isFromCache = cachedStatusKey === activeSource.cacheKey;
      return {
        stage: 'completed',
        percent: 100,
        stageLabel: isFromCache
          ? 'ژێرنووس ئامادەیە (لە لیستی وەرگێڕدراوەکان — ٠ تێچوو)'
          : `وەرگێڕان بە سەرکەوتوویی تەواو بوو (${displayedCues.length} دێڕ)`,
        fromCache: isFromCache,
      };
    }
    return IDLE_PROGRESS;
  }, [activeJobForPlayer, activeSource, cachedStatusKey, displayedCues.length]);

  const runningJobsCount = useMemo(
    () =>
      activeJobs.filter(
        (j) => j.progress.stage !== 'error' && j.progress.stage !== 'completed'
      ).length,
    [activeJobs]
  );

  const hasKeysConfigured = Boolean(settings.geminiApiKey.trim());

  return (
    <div className="flex min-h-[100dvh] flex-col bg-cinema-950 text-slate-100">
      {/* 1. Top Header */}
      <TopHeader
        hasKeysConfigured={hasKeysConfigured}
        runningJobsCount={runningJobsCount}
        onOpenSettings={() => setSettingsOpen(true)}
        onJumpToActivities={() => {
          setActiveHubTab('activities');
          hubSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }}
      />

      {/* Main Content Container (Additive safe-area padding on left, right, and bottom!) */}
      <main
        className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 pt-4"
        style={{
          paddingLeft: 'calc(var(--side-base-pad, 14px) + env(safe-area-inset-left, 0px))',
          paddingRight: 'calc(var(--side-base-pad, 14px) + env(safe-area-inset-right, 0px))',
          paddingBottom:
            'calc(var(--footer-base-pad, 16px) + env(safe-area-inset-bottom, 0px) + 16px)',
        }}
      >
        {/* 2. Source Selector */}
        <SourceSelector
          onSelectYouTube={(videoId, rawUrl) => enqueueYouTubeVideo(videoId, rawUrl, false)}
          onSelectLocalFile={(file) => enqueueLocalFile(file, false)}
        />

        {/* 3. Main Video Player & Multi-Stage Progress Bar */}
        <VideoPlayerSection
          ref={playerRef}
          source={activeSource}
          cues={displayedCues}
          progress={displayedProgress}
          syncOffsetSec={syncOffsetSec}
          dualLanguage={dualLanguage}
          subtitleStyle={settings.subtitleStyle}
          onUpdateSubtitleStyle={handleUpdateSubtitleStyle}
          onTimeUpdate={setCurrentTime}
          onCancelPipeline={() => {
            if (activeSource?.cacheKey) {
              cancelJobByKey(activeSource.cacheKey);
            }
          }}
          onRetryOrRefresh={handleRetryOrRefreshActive}
          onAttachLocalCopyForBlockedYouTube={handleAttachLocalCopyForBlockedYouTube}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        {/* 4. Below-Player Controls + Dedicated چالاکییەکان & ڤیدیۆ وەرگێڕدراوەکان Hub */}
        <BelowPlayerControls
          hubSectionRef={hubSectionRef}
          activeHubTab={activeHubTab}
          onChangeHubTab={setActiveHubTab}
          videoTitle={activeSource?.title || 'zhernus'}
          activeCacheKey={activeSource?.cacheKey || null}
          cues={displayedCues}
          currentTime={currentTime}
          syncOffsetSec={syncOffsetSec}
          dualLanguage={dualLanguage}
          activeJobs={activeJobs}
          historyItems={historyItems}
          hasSessionLocalFile={(key) => sessionLocalFilesRef.current.has(key)}
          onAdjustSyncOffset={(delta) =>
            setSyncOffsetSec((prev) => Math.round((prev + delta) * 10) / 10)
          }
          onResetSyncOffset={() => setSyncOffsetSec(0)}
          onToggleDualLanguage={() => setDualLanguage((v) => !v)}
          onSeekTo={(sec) => playerRef.current?.seekTo(sec)}
          onEditCue={handleEditCue}
          onFocusActiveJob={focusActiveJobInPlayer}
          onCancelJob={cancelJobByKey}
          onRetryJob={retryJob}
          onDismissFailedJob={cancelJobByKey}
          onLoadHistoryItem={handleLoadHistoryItem}
          onDeleteHistoryItem={handleDeleteHistoryItem}
        />
      </main>

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        settings={settings}
        onSave={handleSaveSettings}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
};
export default App;
