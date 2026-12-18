import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ActiveVideoSource,
  FallbackVideoStream,
  PipelineProgress,
  SubtitleCue,
  SubtitleStyle,
} from '../types';
import { renderKurdishBidiText } from '../lib/bidi';
import { formatDuration } from '../lib/storage';
import {
  loadYouTubeIframeApi,
  YT_QUALITY_LABELS,
  type YTPlayerInstance,
} from '../lib/youtubeIframeApi';
import { BrandMark } from './BrandLogo';
import {
  IconExitFullscreen,
  IconFullscreen,
  IconPause,
  IconPlay,
  IconRefresh,
  IconSliders,
  IconSubtitles,
  IconVideoFile,
  IconVolume,
  IconVolumeMute,
} from './Icons';

export interface VideoPlayerHandle {
  seekTo: (seconds: number) => void;
  scrollIntoView: () => void;
}

interface VideoPlayerSectionProps {
  source: ActiveVideoSource | null;
  cues: SubtitleCue[];
  progress: PipelineProgress;
  syncOffsetSec: number;
  dualLanguage: boolean;
  subtitleStyle: SubtitleStyle;
  onUpdateSubtitleStyle: (next: SubtitleStyle) => void;
  onTimeUpdate: (currentTime: number) => void;
  onCancelPipeline: () => void;
  onRetryOrRefresh: (forceRefresh: boolean) => void;
  onAttachLocalCopyForBlockedYouTube: (file: File) => void;
  onOpenSettings: () => void;
}

const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const QUICK_COLORS = ['#FFFFFF', '#FACC15', '#38BDF8', '#4ADE80'];

function findActiveCueBinary(cues: SubtitleCue[], effectiveTime: number): SubtitleCue | null {
  if (cues.length === 0) return null;
  let low = 0;
  let high = cues.length - 1;

  while (low <= high) {
    const mid = (low + high) >>> 1;
    const cue = cues[mid];
    if (effectiveTime < cue.start) {
      high = mid - 1;
    } else if (effectiveTime > cue.end) {
      low = mid + 1;
    } else {
      return cue;
    }
  }
  return null;
}

export const VideoPlayerSection = forwardRef<VideoPlayerHandle, VideoPlayerSectionProps>(
  (
    {
      source,
      cues,
      progress,
      syncOffsetSec,
      dualLanguage,
      subtitleStyle,
      onUpdateSubtitleStyle,
      onTimeUpdate,
      onCancelPipeline,
      onRetryOrRefresh,
      onAttachLocalCopyForBlockedYouTube,
      onOpenSettings,
    },
    ref
  ) => {
    const sectionWrapperRef = useRef<HTMLElement | null>(null);
    const playerContainerRef = useRef<HTMLDivElement | null>(null);
    const htmlVideoRef = useRef<HTMLVideoElement | null>(null);
    const ytMountHostRef = useRef<HTMLDivElement | null>(null);
    const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
    const scrubberRef = useRef<HTMLDivElement | null>(null);
    const attachFileInputRef = useRef<HTMLInputElement | null>(null);
    const hideControlsTimerRef = useRef<number | null>(null);
    const lastTapRef = useRef<{ time: number; side: 'left' | 'right' | 'center' }>({
      time: 0,
      side: 'center',
    });

    const [engineMode, setEngineMode] = useState<
      'none' | 'youtube' | 'fallback-loading' | 'fallback-html5' | 'blocked-all' | 'local'
    >('none');

    const [fallbackStreams, setFallbackStreams] = useState<FallbackVideoStream[]>([]);
    const [selectedFallbackIdx, setSelectedFallbackIdx] = useState(0);
    const [useDirectStreamUrl, setUseDirectStreamUrl] = useState(false);

    const [isPlaying, setIsPlaying] = useState(false);
    const [ytHasStarted, setYtHasStarted] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [bufferedFraction, setBufferedFraction] = useState(0);
    const [volume, setVolume] = useState(100);
    const [isMuted, setIsMuted] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [controlsVisible, setControlsVisible] = useState(true);

    const [openMenu, setOpenMenu] = useState<'none' | 'speed' | 'quality' | 'sub-style'>('none');
    const [ytQualities, setYtQualities] = useState<string[]>([]);
    const [currentYtQuality, setCurrentYtQuality] = useState<string>('auto');
    const [localResolutionBadge, setLocalResolutionBadge] = useState<string>('');
    const [hoverPreview, setHoverPreview] = useState<{ xPercent: number; time: number } | null>(
      null
    );
    const [seekIndicator, setSeekIndicator] = useState<{
      side: 'left' | 'right';
      label: string;
      key: number;
    } | null>(null);

    const showControlsTemporarily = useCallback(() => {
      setControlsVisible(true);
      if (hideControlsTimerRef.current) {
        window.clearTimeout(hideControlsTimerRef.current);
      }
      hideControlsTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
        setOpenMenu('none');
      }, 3200);
    }, []);

    // Trigger Cloudflare Pages fallback when YouTube IFrame emits Error 101 / 150
    const triggerBlockedYouTubeFallback = useCallback(async (videoId: string) => {
      setEngineMode('fallback-loading');
      setFallbackStreams([]);
      setSelectedFallbackIdx(0);
      setUseDirectStreamUrl(false);

      try {
        const res = await fetch(`/api/yt-fallback?v=${encodeURIComponent(videoId)}&mode=video`);
        const data = await res.json().catch(() => null);
        const streams: FallbackVideoStream[] = Array.isArray(data?.videoStreams)
          ? [...data.videoStreams]
          : [];

        if (typeof data?.hlsUrl === 'string' && data.hlsUrl.startsWith('https://')) {
          streams.push({
            quality: 'Auto (HLS)',
            height: 720,
            mimeType: 'application/vnd.apple.mpegurl',
            url: data.hlsUrl,
            proxiedUrl: data.hlsUrl,
          });
        }

        if (res.ok && data?.ok && streams.length > 0) {
          const idx720 = streams.findIndex((s) => s.height === 720 && !s.quality.includes('HLS'));
          setFallbackStreams(streams);
          setSelectedFallbackIdx(idx720 >= 0 ? idx720 : 0);
          setEngineMode('fallback-html5');
        } else {
          setEngineMode('blocked-all');
        }
      } catch {
        setEngineMode('blocked-all');
      }
    }, []);

    useEffect(() => {
      setIsPlaying(false);
      setYtHasStarted(false);
      setCurrentTime(0);
      setDuration(0);
      setBufferedFraction(0);
      setOpenMenu('none');
      setLocalResolutionBadge('');
      setYtQualities([]);
      setCurrentYtQuality('auto');

      if (!source) {
        setEngineMode('none');
        return;
      }

      if (source.localObjectUrl) {
        setEngineMode('local');
        return;
      }

      if (source.type === 'youtube' && source.youtubeId) {
        setEngineMode('youtube');
      } else {
        setEngineMode('none');
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source?.cacheKey, source?.localObjectUrl, source?.type, source?.youtubeId]);

    useEffect(() => {
      if (engineMode !== 'youtube' || !source?.youtubeId || !ytMountHostRef.current) {
        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {
            // Ignore destroy errors
          }
          ytPlayerRef.current = null;
        }
        return;
      }

      let cancelled = false;
      const videoId = source.youtubeId;
      const hostEl = ytMountHostRef.current;
      hostEl.innerHTML = '';
      const targetDiv = document.createElement('div');
      hostEl.appendChild(targetDiv);

      loadYouTubeIframeApi()
        .then((YT) => {
          if (cancelled) return;
          const player = new YT.Player(targetDiv, {
            videoId,
            width: '100%',
            height: '100%',
            playerVars: {
              autoplay: 0,
              controls: 0,
              disablekb: 1,
              fs: 0,
              iv_load_policy: 3,
              modestbranding: 1,
              playsinline: 1,
              rel: 0,
              cc_load_policy: 0,
              origin: window.location.origin,
            },
            events: {
              onReady: (ev) => {
                if (cancelled) return;
                ytPlayerRef.current = ev.target;
                const dur = ev.target.getDuration();
                if (dur > 0) setDuration(dur);
                ev.target.setVolume(volume);
                if (isMuted) ev.target.mute();
                ev.target.setPlaybackRate(playbackRate);
              },
              onStateChange: (ev) => {
                if (cancelled) return;
                const state = ev.data;
                if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) {
                  setYtHasStarted(true);
                }
                if (state === YT.PlayerState.PLAYING) {
                  setIsPlaying(true);
                  const dur = ev.target.getDuration();
                  if (dur > 0) setDuration(dur);
                  const levels = ev.target.getAvailableQualityLevels?.() || [];
                  if (levels.length > 0) setYtQualities(levels);
                  setCurrentYtQuality(ev.target.getPlaybackQuality?.() || 'auto');
                  showControlsTemporarily();
                } else if (state === YT.PlayerState.PAUSED || state === YT.PlayerState.ENDED) {
                  setIsPlaying(false);
                  setControlsVisible(true);
                }
              },
              onPlaybackQualityChange: (ev) => {
                if (!cancelled && ev.data) {
                  setCurrentYtQuality(ev.data);
                }
              },
              onError: (ev) => {
                if (cancelled) return;
                if (ev.data === 101 || ev.data === 150 || ev.data === 153) {
                  triggerBlockedYouTubeFallback(videoId);
                }
              },
            },
          });
          ytPlayerRef.current = player;
        })
        .catch(() => {
          if (!cancelled && source.youtubeId) {
            triggerBlockedYouTubeFallback(source.youtubeId);
          }
        });

      return () => {
        cancelled = true;
        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {
            // Ignore destroy errors
          }
          ytPlayerRef.current = null;
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [engineMode, source?.youtubeId, triggerBlockedYouTubeFallback]);

    useEffect(() => {
      if (engineMode !== 'youtube') return;

      const timer = window.setInterval(() => {
        const player = ytPlayerRef.current;
        if (!player || typeof player.getCurrentTime !== 'function') return;
        const t = player.getCurrentTime() || 0;
        const d = player.getDuration() || 0;
        const frac = player.getVideoLoadedFraction?.() || 0;

        setCurrentTime(t);
        if (d > 0) setDuration(d);
        setBufferedFraction(frac);
        onTimeUpdate(t);
      }, 60);

      return () => window.clearInterval(timer);
    }, [engineMode, onTimeUpdate]);

    const seekTo = useCallback(
      (targetSeconds: number) => {
        const maxDur = duration > 0 ? duration : Number.MAX_SAFE_INTEGER;
        const clamped = Math.max(0, Math.min(maxDur, targetSeconds));
        setCurrentTime(clamped);
        onTimeUpdate(clamped);

        if (engineMode === 'youtube' && ytPlayerRef.current) {
          ytPlayerRef.current.seekTo(clamped, true);
        } else if (htmlVideoRef.current) {
          htmlVideoRef.current.currentTime = clamped;
        }
      },
      [duration, engineMode, onTimeUpdate]
    );

    const scrollIntoView = useCallback(() => {
      sectionWrapperRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        seekTo,
        scrollIntoView,
      }),
      [scrollIntoView, seekTo]
    );

    const togglePlayPause = useCallback(() => {
      if (engineMode === 'youtube' && ytPlayerRef.current) {
        if (isPlaying) {
          ytPlayerRef.current.pauseVideo();
        } else {
          ytPlayerRef.current.playVideo();
        }
      } else if (htmlVideoRef.current) {
        if (htmlVideoRef.current.paused) {
          htmlVideoRef.current.play().catch(() => {});
        } else {
          htmlVideoRef.current.pause();
        }
      }
      showControlsTemporarily();
    }, [engineMode, isPlaying, showControlsTemporarily]);

    const applyVolume = useCallback(
      (nextVol: number, nextMuted?: boolean) => {
        const clamped = Math.max(0, Math.min(100, nextVol));
        const muted = nextMuted !== undefined ? nextMuted : clamped === 0;
        setVolume(clamped);
        setIsMuted(muted);

        if (engineMode === 'youtube' && ytPlayerRef.current) {
          ytPlayerRef.current.setVolume(clamped);
          if (muted) ytPlayerRef.current.mute();
          else ytPlayerRef.current.unMute();
        } else if (htmlVideoRef.current) {
          htmlVideoRef.current.volume = clamped / 100;
          htmlVideoRef.current.muted = muted;
        }
      },
      [engineMode]
    );

    const toggleMute = useCallback(() => {
      if (isMuted) {
        applyVolume(volume > 0 ? volume : 80, false);
      } else {
        applyVolume(volume, true);
      }
    }, [applyVolume, isMuted, volume]);

    const changePlaybackSpeed = useCallback(
      (rate: number) => {
        setPlaybackRate(rate);
        if (engineMode === 'youtube' && ytPlayerRef.current) {
          ytPlayerRef.current.setPlaybackRate(rate);
        } else if (htmlVideoRef.current) {
          htmlVideoRef.current.playbackRate = rate;
        }
        setOpenMenu('none');
      },
      [engineMode]
    );

    const toggleFullscreen = useCallback(async () => {
      const container = playerContainerRef.current;
      if (!container) return;

      if (!isFullscreen) {
        setIsFullscreen(true);
        if (typeof container.requestFullscreen === 'function') {
          try {
            await container.requestFullscreen();
          } catch {
            // iOS Safari uses CSS fixed inset-0 h-[100dvh] container keeping Kurdish RTL overlay visible!
          }
        }
      } else {
        setIsFullscreen(false);
        if (document.fullscreenElement) {
          try {
            await document.exitFullscreen();
          } catch {
            // Ignore
          }
        }
      }
    }, [isFullscreen]);

    useEffect(() => {
      const onFsChange = () => {
        if (!document.fullscreenElement && isFullscreen) {
          setIsFullscreen(false);
        }
      };
      document.addEventListener('fullscreenchange', onFsChange);
      return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, [isFullscreen]);

    useEffect(() => {
      if (isFullscreen) {
        document.body.style.overflow = 'hidden';
      } else {
        document.body.style.overflow = '';
      }
      return () => {
        document.body.style.overflow = '';
      };
    }, [isFullscreen]);

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (!source) return;
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }

        if (e.key === 'Escape' && isFullscreen) {
          setIsFullscreen(false);
          return;
        }

        switch (e.key) {
          case ' ':
          case 'k':
          case 'K':
            e.preventDefault();
            togglePlayPause();
            break;
          case 'ArrowLeft':
            e.preventDefault();
            seekTo(currentTime - 5);
            showControlsTemporarily();
            break;
          case 'ArrowRight':
            e.preventDefault();
            seekTo(currentTime + 5);
            showControlsTemporarily();
            break;
          case 'ArrowUp':
            e.preventDefault();
            applyVolume(volume + 5, false);
            showControlsTemporarily();
            break;
          case 'ArrowDown':
            e.preventDefault();
            applyVolume(volume - 5);
            showControlsTemporarily();
            break;
          case 'f':
          case 'F':
            e.preventDefault();
            toggleFullscreen();
            break;
          case 'm':
          case 'M':
            e.preventDefault();
            toggleMute();
            break;
        }
      };

      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [
      applyVolume,
      currentTime,
      isFullscreen,
      seekTo,
      showControlsTemporarily,
      source,
      toggleFullscreen,
      toggleMute,
      togglePlayPause,
      volume,
    ]);

    const handleSurfacePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      const side: 'left' | 'right' | 'center' =
        relX < 0.35 ? 'left' : relX > 0.65 ? 'right' : 'center';

      const now = Date.now();
      const delta = now - lastTapRef.current.time;

      if (e.pointerType === 'touch') {
        if (
          delta < 310 &&
          (side === 'left' || side === 'right') &&
          lastTapRef.current.side === side
        ) {
          const offset = side === 'left' ? -10 : 10;
          seekTo(currentTime + offset);
          setSeekIndicator({
            side,
            label: side === 'left' ? '١٠- چرکە' : '١٠+ چرکە',
            key: now,
          });
          lastTapRef.current = { time: 0, side: 'center' };
          return;
        }

        lastTapRef.current = { time: now, side };
        if (controlsVisible && openMenu === 'none') {
          setControlsVisible(false);
        } else {
          showControlsTemporarily();
        }
        return;
      }

      if (openMenu !== 'none') {
        setOpenMenu('none');
        return;
      }
      togglePlayPause();
    };

    const calcScrubberTime = (clientX: number): { time: number; pct: number } | null => {
      if (!scrubberRef.current || duration <= 0) return null;
      const rect = scrubberRef.current.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return { time: pct * duration, pct: pct * 100 };
    };

    const handleScrubberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      const info = calcScrubberTime(e.clientX);
      if (!info) return;
      seekTo(info.time);
      e.currentTarget.setPointerCapture(e.pointerId);
    };

    const handleScrubberPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const info = calcScrubberTime(e.clientX);
      if (!info) return;
      setHoverPreview({ xPercent: info.pct, time: info.time });
      if (e.buttons === 1) {
        seekTo(info.time);
      }
    };

    const handleSelectFallbackQuality = (idx: number) => {
      const savedTime = htmlVideoRef.current?.currentTime || currentTime;
      const wasPlaying = isPlaying;
      setSelectedFallbackIdx(idx);
      setUseDirectStreamUrl(false);
      setOpenMenu('none');

      window.setTimeout(() => {
        if (htmlVideoRef.current) {
          htmlVideoRef.current.currentTime = savedTime;
          htmlVideoRef.current.playbackRate = playbackRate;
          if (wasPlaying) {
            htmlVideoRef.current.play().catch(() => {});
          }
        }
      }, 60);
    };

    const activeCue = useMemo(() => {
      if (!subtitlesEnabled || cues.length === 0) return null;
      const effectiveTime = currentTime - syncOffsetSec;
      return findActiveCueBinary(cues, effectiveTime);
    }, [cues, currentTime, subtitlesEnabled, syncOffsetSec]);

    const currentHtml5Src = useMemo(() => {
      if (engineMode === 'local') {
        return source?.localObjectUrl || '';
      }
      if (engineMode === 'fallback-html5' && fallbackStreams[selectedFallbackIdx]) {
        const s = fallbackStreams[selectedFallbackIdx];
        return useDirectStreamUrl ? s.url : s.proxiedUrl;
      }
      return '';
    }, [
      engineMode,
      fallbackStreams,
      selectedFallbackIdx,
      source?.localObjectUrl,
      useDirectStreamUrl,
    ]);

    const playedPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
    const bufferedPercent = Math.min(100, bufferedFraction * 100);

    const effectiveBottomPercent = controlsVisible
      ? Math.max(subtitleStyle.bottomMargin, isFullscreen ? 15 : 17)
      : subtitleStyle.bottomMargin;

    const isPipelineRunning =
      progress.stage !== 'idle' &&
      progress.stage !== 'completed' &&
      progress.stage !== 'error';

    const allowDirectYtFirstTap = engineMode === 'youtube' && !ytHasStarted;

    return (
      <section ref={sectionWrapperRef} className="space-y-3">
        {/* Multi-Stage Progress Bar for Currently Viewed Video */}
        {progress.stage !== 'idle' && (
          <div
            className={`rounded-2xl border px-4 py-3 shadow-md transition ${
              progress.stage === 'error'
                ? 'border-rose-500/40 bg-rose-950/30'
                : progress.stage === 'completed'
                ? 'border-emerald-500/30 bg-cinema-900/95'
                : 'border-brand-500/30 bg-cinema-900/95'
            }`}
          >
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isPipelineRunning && (
                  <span className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-brand-400" />
                )}
                <span
                  className={`text-xs font-bold sm:text-sm ${
                    progress.stage === 'error'
                      ? 'text-rose-300'
                      : progress.stage === 'completed'
                      ? 'text-emerald-300'
                      : 'text-slate-100'
                  }`}
                >
                  {progress.stageLabel}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {progress.stage !== 'error' && (
                  <span
                    dir="ltr"
                    className="rounded-md bg-cinema-950 px-2 py-0.5 font-mono text-xs font-bold text-brand-400"
                  >
                    {progress.percent}%
                  </span>
                )}

                {isPipelineRunning && (
                  <button
                    type="button"
                    onClick={onCancelPipeline}
                    className="rounded-lg border border-slate-700 bg-cinema-800 px-2.5 py-1 text-xs font-semibold text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
                  >
                    ڕاگرتن
                  </button>
                )}

                {progress.stage === 'completed' && source && (
                  <button
                    type="button"
                    onClick={() => onRetryOrRefresh(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-cinema-800 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-brand-500/50 hover:text-white"
                    title="وەرگێڕانەوە لە سەرەتاوە"
                  >
                    <IconRefresh className="h-3.5 w-3.5 text-brand-400" />
                    <span>وەرگێڕانەوە</span>
                  </button>
                )}

                {progress.stage === 'error' && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="rounded-lg border border-slate-700 bg-cinema-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-cinema-700"
                    >
                      ڕێکخستنەکان
                    </button>
                    <button
                      type="button"
                      onClick={() => onRetryOrRefresh(false)}
                      className="rounded-lg bg-brand-500 px-3 py-1 text-xs font-bold text-cinema-950 hover:bg-brand-400"
                    >
                      هەوڵدانەوە
                    </button>
                  </div>
                )}
              </div>
            </div>

            {progress.stage !== 'error' && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-cinema-950">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    progress.stage === 'completed'
                      ? 'bg-emerald-500'
                      : 'bg-gradient-to-l from-brand-400 to-brand-600'
                  }`}
                  style={{ width: `${Math.max(2, Math.min(100, progress.percent))}%` }}
                />
              </div>
            )}

            {progress.detail && (
              <p className="mt-1.5 text-xs text-slate-400">{progress.detail}</p>
            )}
            {progress.error && (
              <p className="mt-1 text-xs font-medium text-rose-300">{progress.error}</p>
            )}
          </div>
        )}

        {/* Unified Custom Video Player Container (dynamic 100dvh + safe-area aware) */}
        <div
          ref={playerContainerRef}
          onMouseMove={() => {
            if (source) showControlsTemporarily();
          }}
          className={
            isFullscreen
              ? 'fixed inset-0 z-50 flex h-[100dvh] w-full select-none items-center justify-center overflow-hidden bg-black'
              : 'relative aspect-video w-full select-none overflow-hidden rounded-2xl border border-slate-800/90 bg-black shadow-2xl'
          }
        >
          {/* Fullscreen Top Safe-Area Header (prevents top buttons from colliding with Notch / Dynamic Island / Status Bar) */}
          {isFullscreen && source && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
                paddingLeft: 'calc(16px + env(safe-area-inset-left, 0px))',
                paddingRight: 'calc(16px + env(safe-area-inset-right, 0px))',
                paddingBottom: '12px',
              }}
              className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/40 to-transparent transition-opacity duration-200 ${
                controlsVisible || !isPlaying
                  ? 'opacity-100'
                  : 'pointer-events-none opacity-0'
              }`}
            >
              <p className="truncate text-xs font-bold text-slate-100 sm:text-sm">
                {source.title}
              </p>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-black/60 px-3 py-1.5 text-xs font-bold text-white backdrop-blur transition hover:bg-white/20"
                aria-label="چوونەدەرەوە لە پڕشاشە"
              >
                <IconExitFullscreen className="h-4 w-4 text-brand-400" />
                <span>بچووککردنەوە</span>
              </button>
            </div>
          )}

          {/* Empty State with New Redesigned BrandMark */}
          {!source && (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
              <BrandMark className="h-14 w-14 drop-shadow-[0_6px_18px_rgba(245,158,11,0.25)]" />
              <p className="text-sm font-semibold text-slate-300">
                لینکی ڤیدیۆیەکی یوتیوب دابنێ یان ڤیدیۆیەکی ناو ئامێرەکەت هەڵبژێرە
              </p>
            </div>
          )}

          {/* Cached Local History Subtitle Loaded Without Mounted File Yet */}
          {source && engineMode === 'none' && (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
              <input
                ref={attachFileInputRef}
                type="file"
                accept="video/*,audio/*,.mp4,.mkv,.webm,.mov,.m4v"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onAttachLocalCopyForBlockedYouTube(file);
                  }
                  e.target.value = '';
                }}
              />
              <p className="max-w-md text-sm font-semibold text-slate-200">
                ژێرنووسی «{source.title}» ئامادەیە! بۆ سەیرکردنی ڤیدیۆکە، فایلە ئەسڵییەکەی ناو ئامێرەکەت هەڵبژێرەرەوە:
              </p>
              <button
                type="button"
                onClick={() => attachFileInputRef.current?.click()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-xs font-extrabold text-cinema-950 transition hover:bg-brand-400 sm:text-sm"
              >
                <IconVideoFile className="h-4 w-4" />
                <span>هەڵبژاردنی فایلی ڤیدیۆکە</span>
              </button>
            </div>
          )}

          {/* YouTube IFrame Mount Layer */}
          {source && engineMode === 'youtube' && (
            <div
              ref={ytMountHostRef}
              className={`h-full w-full ${
                allowDirectYtFirstTap ? 'pointer-events-auto' : 'pointer-events-none'
              }`}
            />
          )}

          {/* Native HTML5 <video> */}
          {source && (engineMode === 'local' || engineMode === 'fallback-html5') && (
            <video
              ref={htmlVideoRef}
              src={currentHtml5Src}
              playsInline
              preload="metadata"
              className="h-full w-full object-contain"
              onPlay={() => {
                setIsPlaying(true);
                showControlsTemporarily();
              }}
              onPause={() => {
                setIsPlaying(false);
                setControlsVisible(true);
              }}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (Number.isFinite(v.duration) && v.duration > 0) {
                  setDuration(v.duration);
                }
                if (engineMode === 'local' && v.videoHeight > 0) {
                  setLocalResolutionBadge(`${v.videoHeight}p`);
                }
                v.volume = volume / 100;
                v.muted = isMuted;
                v.playbackRate = playbackRate;
              }}
              onTimeUpdate={(e) => {
                const v = e.currentTarget;
                setCurrentTime(v.currentTime);
                onTimeUpdate(v.currentTime);
                if (v.buffered.length > 0 && v.duration > 0) {
                  setBufferedFraction(v.buffered.end(v.buffered.length - 1) / v.duration);
                }
              }}
              onError={() => {
                if (engineMode === 'fallback-html5') {
                  if (!useDirectStreamUrl) {
                    setUseDirectStreamUrl(true);
                  } else if (selectedFallbackIdx + 1 < fallbackStreams.length) {
                    setUseDirectStreamUrl(false);
                    setSelectedFallbackIdx((i) => i + 1);
                  } else {
                    setEngineMode('blocked-all');
                  }
                }
              }}
            />
          )}

          {/* Loading Fallback Stream Overlay */}
          {source && engineMode === 'fallback-loading' && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-cinema-950/95 p-6 text-center">
              <div className="h-9 w-9 animate-spin rounded-full border-2 border-brand-400 border-t-transparent" />
              <p className="max-w-md text-sm font-semibold text-slate-200">
                خاوەنی ئەم ڤیدیۆیە لێدانی لە دەرەوەی یوتیوب ناچالاک کردووە (101/150) — خەریکی کردنەوەی ڕێگەی جێگرەوەین...
              </p>
            </div>
          )}

          {/* Clean Kurdish Notice if YouTube Blocks All Proxy Video Streams */}
          {source && engineMode === 'blocked-all' && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3.5 bg-cinema-950/95 p-5 text-center">
              <input
                ref={attachFileInputRef}
                type="file"
                accept="video/*,.mp4,.mkv,.webm,.mov"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onAttachLocalCopyForBlockedYouTube(file);
                  }
                  e.target.value = '';
                }}
              />
              <div className="max-w-md space-y-2">
                <h3 className="text-base font-bold text-brand-400">
                  یوتیوب لێدانی ڕاستەوخۆی ئەم ڤیدیۆیەی لە ماڵپەڕی دەرەکی ڕاگرتووە
                </h3>
                <p className="text-xs leading-relaxed text-slate-300 sm:text-sm">
                  ژێرنووسە کوردییەکەت بەبێ هیچ سنووردارکردنێک ئامادە دەبێت! دەتوانیت کۆپییەکی داگیراوی ڤیدیۆکە هاوپێچ بکەیت و بە هەمان ژێرنووسی هاوکاتکراو سەیری بکەیت.
                </p>
              </div>
              <button
                type="button"
                onClick={() => attachFileInputRef.current?.click()}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-xs font-extrabold text-cinema-950 shadow-lg transition hover:bg-brand-400 active:scale-[0.98] sm:text-sm"
              >
                <IconVideoFile className="h-4 w-4" />
                <span>هاوپێچکردنی کۆپیی داگیراوی ڤیدیۆکە</span>
              </button>
            </div>
          )}

          {/* Gesture & Click Layer */}
          {source &&
            (engineMode === 'local' ||
              engineMode === 'fallback-html5' ||
              (engineMode === 'youtube' && ytHasStarted)) && (
              <div
                onPointerUp={handleSurfacePointerUp}
                className="absolute inset-0 z-10 cursor-pointer"
              />
            )}

          {/* Double-Tap Seek Visual Ripple Feedback (Safe-Area Inset Aware in Landscape) */}
          {seekIndicator && (
            <div
              key={seekIndicator.key}
              onAnimationEnd={() => setSeekIndicator(null)}
              style={
                seekIndicator.side === 'left'
                  ? {
                      left: 'calc(2rem + env(safe-area-inset-left, 0px))',
                      animationIterationCount: 1,
                      animationDuration: '550ms',
                    }
                  : {
                      right: 'calc(2rem + env(safe-area-inset-right, 0px))',
                      animationIterationCount: 1,
                      animationDuration: '550ms',
                    }
              }
              className="pointer-events-none absolute top-1/2 z-20 -translate-y-1/2 animate-ping rounded-full bg-black/70 px-4 py-2 text-xs font-bold text-white backdrop-blur"
            >
              {seekIndicator.label}
            </div>
          )}

          {/* Perfectly Centered Play Button when Paused */}
          {source &&
            !isPlaying &&
            (engineMode === 'local' ||
              engineMode === 'fallback-html5' ||
              (engineMode === 'youtube' && ytHasStarted)) && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                <button
                  type="button"
                  onClick={togglePlayPause}
                  aria-label="لێدان"
                  className="pointer-events-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-500/95 text-cinema-950 shadow-xl shadow-black/50 transition hover:scale-105 hover:bg-brand-400"
                >
                  <IconPlay className="h-7 w-7" />
                </button>
              </div>
            )}

          {/* Custom Kurdish RTL & Mixed-Language BiDi Subtitle Overlay */}
          {source && activeCue && (activeCue.translatedText || activeCue.originalText) && (
            <div
              dir="rtl"
              style={{
                unicodeBidi: 'isolate',
                bottom: isFullscreen
                  ? `calc(${effectiveBottomPercent}% + env(safe-area-inset-bottom, 0px))`
                  : `${effectiveBottomPercent}%`,
                paddingLeft: isFullscreen
                  ? 'calc(16px + env(safe-area-inset-left, 0px))'
                  : '16px',
                paddingRight: isFullscreen
                  ? 'calc(16px + env(safe-area-inset-right, 0px))'
                  : '16px',
              }}
              className="pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center transition-all duration-150"
            >
              <div
                dir="rtl"
                style={{
                  unicodeBidi: 'isolate',
                  color: subtitleStyle.textColor,
                  backgroundColor: `rgba(7, 10, 18, ${subtitleStyle.bgOpacity / 100})`,
                  fontSize: isFullscreen
                    ? `${subtitleStyle.fontSize}px`
                    : `clamp(14px, ${Math.round(subtitleStyle.fontSize * 0.72)}px + 0.9vw, ${
                        subtitleStyle.fontSize
                      }px)`,
                  textShadow:
                    subtitleStyle.bgOpacity < 35
                      ? '0 2px 6px rgba(0,0,0,0.95), 0 0 2px rgba(0,0,0,1)'
                      : 'none',
                }}
                className="max-w-[92%] rounded-xl px-3.5 py-1.5 text-center font-semibold shadow-lg sm:max-w-[82%]"
              >
                {activeCue.translatedText ? (
                  renderKurdishBidiText(activeCue.translatedText)
                ) : (
                  <span className="text-slate-300 opacity-85">{activeCue.originalText}</span>
                )}

                {dualLanguage && activeCue.translatedText && activeCue.originalText && (
                  <div
                    dir="auto"
                    style={{ unicodeBidi: 'isolate' }}
                    className="mt-1 border-t border-white/15 pt-1 text-[0.76em] font-normal text-slate-200/90"
                  >
                    {activeCue.originalText}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick Popover Menus (Safe-Area & Landscape Height Constrained) */}
          {source && openMenu !== 'none' && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                bottom: isFullscreen
                  ? 'calc(4.25rem + env(safe-area-inset-bottom, 0px))'
                  : '3.6rem',
                left: isFullscreen
                  ? 'calc(16px + env(safe-area-inset-left, 0px))'
                  : '12px',
                maxHeight: isFullscreen
                  ? 'calc(100dvh - 6rem - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))'
                  : '75%',
              }}
              className="absolute z-30 w-64 max-w-[85vw] overflow-y-auto overscroll-contain rounded-xl border border-slate-700/90 bg-cinema-900/95 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
            >
              {openMenu === 'speed' && (
                <div className="space-y-1">
                  <div className="mb-1.5 font-bold text-brand-400">خێرایی لێدان</div>
                  <div className="grid grid-cols-4 gap-1">
                    {PLAYBACK_SPEEDS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        dir="ltr"
                        onClick={() => changePlaybackSpeed(spd)}
                        className={`rounded-lg py-1.5 font-semibold transition ${
                          playbackRate === spd
                            ? 'bg-brand-500 text-cinema-950'
                            : 'bg-cinema-800 text-slate-200 hover:bg-cinema-700'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {openMenu === 'quality' && (
                <div className="space-y-1">
                  <div className="mb-1.5 font-bold text-brand-400">کوالێتی ڤیدیۆ</div>
                  {engineMode === 'local' && (
                    <div className="rounded-lg bg-cinema-800 px-3 py-2 font-semibold text-emerald-300">
                      کوالێتی ئەسڵی {localResolutionBadge ? `(${localResolutionBadge})` : ''}
                    </div>
                  )}

                  {engineMode === 'fallback-html5' &&
                    fallbackStreams.map((stream, idx) => (
                      <button
                        key={`${stream.quality}-${idx}`}
                        type="button"
                        onClick={() => handleSelectFallbackQuality(idx)}
                        className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 font-semibold ${
                          idx === selectedFallbackIdx
                            ? 'bg-brand-500 text-cinema-950'
                            : 'hover:bg-cinema-800'
                        }`}
                      >
                        <span dir="ltr">{stream.quality}</span>
                        {idx === selectedFallbackIdx && <span>✓</span>}
                      </button>
                    ))}

                  {engineMode === 'youtube' && (
                    <div className="max-h-44 space-y-1 overflow-y-auto">
                      {(ytQualities.length > 0
                        ? ytQualities
                        : ['auto', 'hd1080', 'hd720', 'large', 'medium']
                      ).map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => {
                            ytPlayerRef.current?.setPlaybackQuality?.(q);
                            setCurrentYtQuality(q);
                            setOpenMenu('none');
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 font-semibold ${
                            currentYtQuality === q
                              ? 'bg-brand-500 text-cinema-950'
                              : 'hover:bg-cinema-800'
                          }`}
                        >
                          <span dir="ltr">{YT_QUALITY_LABELS[q] || q}</span>
                          {currentYtQuality === q && <span>✓</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {openMenu === 'sub-style' && (
                <div className="space-y-2.5">
                  <div className="font-bold text-brand-400">ڕێکخستنی خێرای ژێرنووس</div>
                  <div>
                    <div className="mb-0.5 flex justify-between">
                      <span>قەبارە</span>
                      <span dir="ltr">{subtitleStyle.fontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={14}
                      max={42}
                      value={subtitleStyle.fontSize}
                      onChange={(e) =>
                        onUpdateSubtitleStyle({
                          ...subtitleStyle,
                          fontSize: Number(e.target.value),
                        })
                      }
                      className="w-full accent-brand-500"
                    />
                  </div>
                  <div>
                    <div className="mb-0.5 flex justify-between">
                      <span>پاشبنەما</span>
                      <span dir="ltr">{subtitleStyle.bgOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={subtitleStyle.bgOpacity}
                      onChange={(e) =>
                        onUpdateSubtitleStyle({
                          ...subtitleStyle,
                          bgOpacity: Number(e.target.value),
                        })
                      }
                      className="w-full accent-brand-500"
                    />
                  </div>
                  <div>
                    <div className="mb-0.5 flex justify-between">
                      <span>بەرزی</span>
                      <span dir="ltr">{subtitleStyle.bottomMargin}%</span>
                    </div>
                    <input
                      type="range"
                      min={4}
                      max={35}
                      value={subtitleStyle.bottomMargin}
                      onChange={(e) =>
                        onUpdateSubtitleStyle({
                          ...subtitleStyle,
                          bottomMargin: Number(e.target.value),
                        })
                      }
                      className="w-full accent-brand-500"
                    />
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <span>ڕەنگ</span>
                    <div className="flex gap-1.5">
                      {QUICK_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() =>
                            onUpdateSubtitleStyle({ ...subtitleStyle, textColor: hex })
                          }
                          className={`h-5 w-5 rounded-full border ${
                            subtitleStyle.textColor.toUpperCase() === hex
                              ? 'scale-110 border-brand-400'
                              : 'border-slate-600'
                          }`}
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Bottom YouTube-Grade Control Bar (Additive Safe-Area Padding in Fullscreen!) */}
          {source &&
            (engineMode === 'local' ||
              engineMode === 'fallback-html5' ||
              (engineMode === 'youtube' && ytHasStarted)) && (
              <div
                onClick={(e) => e.stopPropagation()}
                style={{
                  paddingBottom: isFullscreen
                    ? 'calc(12px + env(safe-area-inset-bottom, 0px))'
                    : '10px',
                  paddingLeft: isFullscreen
                    ? 'calc(16px + env(safe-area-inset-left, 0px))'
                    : '12px',
                  paddingRight: isFullscreen
                    ? 'calc(16px + env(safe-area-inset-right, 0px))'
                    : '12px',
                }}
                className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent pt-6 transition-opacity duration-200 ${
                  controlsVisible || !isPlaying
                    ? 'opacity-100'
                    : 'pointer-events-none opacity-0'
                }`}
              >
                <div
                  ref={scrubberRef}
                  dir="ltr"
                  onPointerDown={handleScrubberPointerDown}
                  onPointerMove={handleScrubberPointerMove}
                  onPointerLeave={() => setHoverPreview(null)}
                  className="group relative mb-2 flex h-4 cursor-pointer touch-none items-center"
                >
                  {hoverPreview && duration > 0 && (
                    <div
                      style={{
                        left: `${Math.max(5, Math.min(95, hoverPreview.xPercent))}%`,
                      }}
                      className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md bg-cinema-900/95 px-2 py-0.5 font-mono text-[11px] font-bold text-white shadow"
                    >
                      {formatDuration(hoverPreview.time)}
                    </div>
                  )}

                  <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/20 transition-all group-hover:h-2">
                    <div
                      className="absolute inset-y-0 left-0 bg-white/35"
                      style={{ width: `${bufferedPercent}%` }}
                    />
                    <div
                      className="absolute inset-y-0 left-0 bg-brand-500"
                      style={{ width: `${playedPercent}%` }}
                    />
                  </div>
                  <div
                    style={{ left: `${playedPercent}%` }}
                    className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-brand-400 shadow transition-transform group-hover:scale-125"
                  />
                </div>

                <div dir="ltr" className="flex items-center justify-between gap-1 text-white">
                  <div className="flex items-center gap-1.5 sm:gap-2.5">
                    <button
                      type="button"
                      onClick={togglePlayPause}
                      className="rounded-lg p-1.5 transition hover:bg-white/15"
                      aria-label={isPlaying ? 'وەستان' : 'لێدان'}
                    >
                      {isPlaying ? (
                        <IconPause className="h-5 w-5" />
                      ) : (
                        <IconPlay className="h-5 w-5" />
                      )}
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={toggleMute}
                        className="rounded-lg p-1.5 transition hover:bg-white/15"
                        aria-label="دەنگ"
                      >
                        {isMuted || volume === 0 ? (
                          <IconVolumeMute className="h-5 w-5 text-rose-400" />
                        ) : (
                          <IconVolume className="h-5 w-5" />
                        )}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={isMuted ? 0 : volume}
                        onChange={(e) => applyVolume(Number(e.target.value), false)}
                        className="hidden w-16 accent-brand-500 sm:block"
                        aria-label="ئاستی دەنگ"
                      />
                    </div>

                    <span className="font-mono text-[11px] font-medium text-slate-200 sm:text-xs">
                      {formatDuration(currentTime)} / {formatDuration(duration)}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 sm:gap-1.5">
                    {engineMode === 'local' ? (
                      <span
                        dir="rtl"
                        style={{ unicodeBidi: 'isolate' }}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300 sm:text-[11px]"
                        title="Original Quality"
                      >
                        <span>کوالێتی ئەسڵی</span>
                        {localResolutionBadge && (
                          <span
                            dir="ltr"
                            style={{ unicodeBidi: 'isolate', display: 'inline-block' }}
                          >
                            ({localResolutionBadge})
                          </span>
                        )}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenMenu((m) => (m === 'quality' ? 'none' : 'quality'))
                        }
                        className="rounded-lg px-2 py-1 text-[11px] font-bold text-slate-200 transition hover:bg-white/15 sm:text-xs"
                        title="کوالێتی"
                      >
                        {engineMode === 'fallback-html5'
                          ? fallbackStreams[selectedFallbackIdx]?.quality || 'HD'
                          : currentYtQuality === 'auto' || currentYtQuality === 'default'
                          ? 'Auto'
                          : YT_QUALITY_LABELS[currentYtQuality]?.split(' ')[0] || 'HD'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setOpenMenu((m) => (m === 'speed' ? 'none' : 'speed'))}
                      className="rounded-lg px-2 py-1 font-mono text-[11px] font-bold text-slate-200 transition hover:bg-white/15 sm:text-xs"
                      title="خێرایی"
                    >
                      {playbackRate}x
                    </button>

                    <button
                      type="button"
                      onClick={() => setSubtitlesEnabled((v) => !v)}
                      className={`rounded-lg p-1.5 transition hover:bg-white/15 ${
                        subtitlesEnabled ? 'text-brand-400' : 'text-slate-400 opacity-60'
                      }`}
                      title="پیشاندان / شاردنەوەی ژێرنووس"
                    >
                      <IconSubtitles className="h-5 w-5" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setOpenMenu((m) => (m === 'sub-style' ? 'none' : 'sub-style'))
                      }
                      className={`rounded-lg p-1.5 transition hover:bg-white/15 ${
                        openMenu === 'sub-style' ? 'text-brand-400' : 'text-slate-200'
                      }`}
                      title="ڕێکخستنی ژێرنووس"
                    >
                      <IconSliders className="h-4 w-4" />
                    </button>

                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      className="rounded-lg p-1.5 transition hover:bg-white/15"
                      title="پڕشاشە"
                    >
                      {isFullscreen ? (
                        <IconExitFullscreen className="h-5 w-5" />
                      ) : (
                        <IconFullscreen className="h-5 w-5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}
        </div>
      </section>
    );
  }
);

VideoPlayerSection.displayName = 'VideoPlayerSection';
