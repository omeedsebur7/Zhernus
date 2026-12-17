import type {
  AppSettings,
  FallbackAudioStream,
  HistoryRecord,
  LocalFileMeta,
  PipelineProgress,
  RawCue,
  SubtitleCue,
} from '../types';
import { extractAudioChunksTo16kMonoWav } from './audioExtractor';
import { getCachedSubtitles, saveCachedSubtitles } from './db';
import { translateCuesToKurdishSorani } from './geminiTranslator';
import { transcribeYouTubeDirectlyWithGemini } from './geminiYoutubeTranscriber';
import { transcribeAudioChunksWithGroq } from './groqWhisper';
import { getLocalFileFingerprint, getYouTubeCacheKey } from './storage';

export interface PipelineResult {
  record: HistoryRecord;
  fromCache: boolean;
}

/**
 * Fetches exact YouTube video title directly via YouTube's official CORS-enabled oEmbed API
 * so titles are ALWAYS human-readable even before full pipeline completes.
 */
export async function fetchYouTubeOembedTitleClient(videoId: string): Promise<string> {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return '';
    const data = await res.json();
    return typeof data?.title === 'string' ? data.title.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Unstoppable 3-Layer YouTube Subtitle Pipeline:
 * 0. IndexedDB instant cache check ($0 cost)
 * 1. Stage 1A: Fast (<1s) YouTube Captions via /api/yt-captions
 *    Stage 1B (Zero-Restriction Primary Fallback): Direct Google Gemini First-Party YouTube Multimodal Engine
 *             (Immune to YouTube datacenter IP blocks, bot checks, PO tokens, and captionless music/lyric videos!)
 *    Stage 1C (Secondary Fallback for unlisted streams): /api/yt-fallback audio stream -> Web Audio 16kHz WAV -> Groq Whisper
 * 2. Stage 2: Timestamp-Locked Gemini Central Kurdish (Sorani) translation
 * 3. Save to IndexedDB History
 */
export async function runYouTubeSubtitlePipeline(params: {
  videoId: string;
  youtubeUrl: string;
  settings: AppSettings;
  forceRefresh?: boolean;
  onProgress: (p: PipelineProgress) => void;
  onPartialCues?: (cues: SubtitleCue[], title?: string) => void;
  onTitleResolved?: (title: string) => void;
  signal?: AbortSignal;
}): Promise<PipelineResult> {
  const {
    videoId,
    youtubeUrl,
    settings,
    forceRefresh,
    onProgress,
    onPartialCues,
    onTitleResolved,
    signal,
  } = params;
  const cacheId = getYouTubeCacheKey(videoId);

  if (!forceRefresh) {
    onProgress({
      stage: 'cache-check',
      percent: 4,
      stageLabel: 'پشکنینی بیرگەی ناوخۆیی...',
    });

    const cached = await getCachedSubtitles(cacheId);
    if (cached && cached.cues.length > 0) {
      onTitleResolved?.(cached.title);
      onProgress({
        stage: 'completed',
        percent: 100,
        stageLabel: 'ژێرنووس دەستبەجێ لە بیرگەی ناوخۆیی بارکرا (٠ تێچوو)',
        fromCache: true,
      });
      return { record: cached, fromCache: true };
    }
  }

  if (!settings.geminiApiKey.trim()) {
    throw new Error('تکایە سەرەتا کلیلی Gemini API لە دوگمەی ڕێکخستنەکان (⚙️) داخڵ بکە.');
  }

  // Kick off client-side oEmbed title lookup immediately in parallel
  const clientTitlePromise = fetchYouTubeOembedTitleClient(videoId).then((t) => {
    if (t) onTitleResolved?.(t);
    return t;
  });

  onProgress({
    stage: 'yt-captions',
    percent: 8,
    stageLabel: 'قۆناغی ١: پشکنینی ژێرنووسی یوتیوب...',
  });

  let rawCues: RawCue[] = [];
  let title = (await clientTitlePromise) || `YouTube (${videoId})`;
  let durationSec = 0;
  let sourceLanguage = 'auto';

  // Stage 1A: Fast Caption Check via Cloudflare Pages Function
  try {
    const capRes = await fetch(`/api/yt-captions?v=${encodeURIComponent(videoId)}`, { signal });
    const contentType = capRes.headers.get('content-type') || '';
    if (capRes.ok && contentType.includes('application/json')) {
      const capData = await capRes.json();
      if (capData?.title && !capData.title.startsWith('YouTube (')) {
        title = capData.title;
        onTitleResolved?.(title);
      }
      if (capData?.durationSec) {
        durationSec = Number(capData.durationSec);
      }
      if (capData?.ok && capData?.hasCaptions && Array.isArray(capData.cues) && capData.cues.length > 0) {
        rawCues = capData.cues;
        sourceLanguage = capData.language || 'auto';
        onProgress({
          stage: 'yt-captions',
          percent: 42,
          stageLabel: 'ژێرنووسی یوتیوب بە خێرایی وەرگیرا و ڕێکخرا',
          detail: `${rawCues.length} دێڕ ئامادەیە بۆ وەرگێڕان`,
        });
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    // Non-fatal: seamlessly continue to Stage 1B (Gemini First-Party YouTube Multimodal)
  }

  // Stage 1B: Direct Google Gemini First-Party YouTube Video Transcription (Zero YouTube Restrictions!)
  if (rawCues.length === 0) {
    try {
      const directResult = await transcribeYouTubeDirectlyWithGemini({
        videoId,
        knownDurationSec: durationSec,
        geminiApiKey: settings.geminiApiKey,
        geminiModelId: settings.geminiModelId,
        signal,
        onProgress: (pct, detail) => {
          onProgress({
            stage: 'whisper-stt',
            percent: Math.round(12 + pct * 0.40), // 12% -> 52%
            stageLabel: 'قۆناغی ١: دەرهێنانی ڕاستەوخۆی دەق و کات لە یوتیوب (بێ سنووردارکردن)...',
            detail,
          });
        },
      });

      rawCues = directResult.cues;
      sourceLanguage = directResult.detectedLanguage;
    } catch (geminiYtErr) {
      if (signal?.aborted) throw geminiYtErr;

      // Stage 1C: Secondary fallback via audio stream proxy + Groq Whisper (e.g., for unlisted videos if Groq key is set)
      if (!settings.groqApiKey.trim()) {
        throw geminiYtErr;
      }

      onProgress({
        stage: 'yt-audio-fetch',
        percent: 16,
        stageLabel: 'قۆناغی ١: هەوڵدانی ڕێگەی جێگرەوەی دەنگ لەگەڵ Groq Whisper...',
      });

      const fbRes = await fetch(`/api/yt-fallback?v=${encodeURIComponent(videoId)}&mode=audio`, {
        signal,
      });
      const fbData = await fbRes.json().catch(() => null);
      const audioStreams: FallbackAudioStream[] = Array.isArray(fbData?.audioStreams)
        ? fbData.audioStreams
        : [];

      if (!fbRes.ok || !fbData?.ok || audioStreams.length === 0) {
        throw geminiYtErr;
      }

      if (fbData.title && !fbData.title.startsWith('YouTube (')) {
        title = fbData.title;
        onTitleResolved?.(title);
      }
      if (fbData.durationSec) durationSec = Number(fbData.durationSec);

      const streamTarget = audioStreams[0].proxiedUrl || audioStreams[0].url;
      const audioFetchRes = await fetch(streamTarget, { signal });
      if (!audioFetchRes.ok) {
        throw geminiYtErr;
      }

      const audioArrayBuffer = await audioFetchRes.arrayBuffer();
      const { chunks, totalDurationSec } = await extractAudioChunksTo16kMonoWav(
        audioArrayBuffer,
        (pct, detail) => {
          onProgress({
            stage: 'audio-extract',
            percent: Math.round(20 + pct * 0.14),
            stageLabel: 'قۆناغی ١: جیاکردنەوەی دەنگ (16kHz WAV)...',
            detail,
          });
        },
        signal
      );
      if (!durationSec) durationSec = totalDurationSec;

      const whisperOut = await transcribeAudioChunksWithGroq(
        chunks,
        settings.groqApiKey,
        (pct, detail) => {
          onProgress({
            stage: 'whisper-stt',
            percent: Math.round(34 + pct * 0.20),
            stageLabel: 'قۆناغی ١: ناسینەوەی دەنگ و کاتەکان (Groq Whisper)...',
            detail,
          });
        },
        signal
      );

      rawCues = whisperOut.cues;
      sourceLanguage = whisperOut.detectedLanguage;
    }
  }

  if (rawCues.length === 0) {
    throw new Error('هیچ دەق، گۆرانی یان قسەکردنێک لەم ڤیدیۆیەدا نەدۆزرایەوە.');
  }

  // Stage 2: Timestamp-Locked Kurdish Sorani Translation via Gemini
  const translateStartPct = 52;
  const translatedCues = await translateCuesToKurdishSorani(
    rawCues,
    settings.geminiApiKey,
    settings.geminiModelId,
    (pct, detail, partialCues) => {
      onProgress({
        stage: 'gemini-translate',
        percent: Math.min(99, Math.round(translateStartPct + pct * ((100 - translateStartPct) / 100))),
        stageLabel: 'قۆناغی ٢: وەرگێڕانی ورد بۆ کوردیی سۆرانی...',
        detail,
      });
      if (partialCues) {
        onPartialCues?.(partialCues, title);
      }
    },
    signal
  );

  const lastCueEnd = translatedCues[translatedCues.length - 1]?.end || 0;
  const now = Date.now();
  const record: HistoryRecord = {
    id: cacheId,
    sourceType: 'youtube',
    title,
    youtubeId: videoId,
    youtubeUrl,
    cues: translatedCues,
    sourceLanguage,
    modelUsed: settings.geminiModelId,
    createdAt: now,
    updatedAt: now,
    cueCount: translatedCues.length,
    durationSec: durationSec || lastCueEnd,
  };

  await saveCachedSubtitles(record);

  onProgress({
    stage: 'completed',
    percent: 100,
    stageLabel: `وەرگێڕان بە سەرکەوتوویی تەواو بوو (${translatedCues.length} دێڕ)`,
  });

  return { record, fromCache: false };
}

/**
 * Full 2-Stage Subtitle Pipeline for Local Video Files
 */
export async function runLocalFileSubtitlePipeline(params: {
  file: File;
  settings: AppSettings;
  forceRefresh?: boolean;
  onProgress: (p: PipelineProgress) => void;
  onPartialCues?: (cues: SubtitleCue[]) => void;
  signal?: AbortSignal;
}): Promise<PipelineResult> {
  const { file, settings, forceRefresh, onProgress, onPartialCues, signal } = params;

  const fileMeta: LocalFileMeta = {
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
  };
  const cacheId = getLocalFileFingerprint(fileMeta);

  if (!forceRefresh) {
    onProgress({
      stage: 'cache-check',
      percent: 4,
      stageLabel: 'پشکنینی بیرگەی ناوخۆیی...',
    });

    const cached = await getCachedSubtitles(cacheId);
    if (cached && cached.cues.length > 0) {
      onProgress({
        stage: 'completed',
        percent: 100,
        stageLabel: 'ژێرنووس دەستبەجێ لە بیرگەی ناوخۆیی بارکرا (٠ تێچوو)',
        fromCache: true,
      });
      return { record: cached, fromCache: true };
    }
  }

  if (!settings.groqApiKey.trim() || !settings.geminiApiKey.trim()) {
    throw new Error(
      'بۆ وەرگێڕانی فایلی ڤیدیۆی ناو ئامێر، پێویستە هەردوو کلیلی Groq API و Gemini API لە ڕێکخستنەکان (⚙️) داخڵ بکەیت.'
    );
  }

  const { chunks, totalDurationSec } = await extractAudioChunksTo16kMonoWav(
    file,
    (pct, detail) => {
      onProgress({
        stage: 'audio-extract',
        percent: Math.max(5, Math.round(pct * 0.25)),
        stageLabel: 'قۆناغی ١: دەرهێنانی دەنگ لەناو وێبگەڕ (16kHz Mono WAV)...',
        detail,
      });
    },
    signal
  );

  const { cues: rawCues, detectedLanguage } = await transcribeAudioChunksWithGroq(
    chunks,
    settings.groqApiKey,
    (pct, detail) => {
      onProgress({
        stage: 'whisper-stt',
        percent: Math.round(25 + pct * 0.30),
        stageLabel: 'قۆناغی ١: ناسینەوەی قسەکردن و کاتی ورد (Groq Whisper)...',
        detail,
      });
    },
    signal
  );

  if (rawCues.length === 0) {
    throw new Error('هیچ دەق یان قسەکردنێک لە دەنگی ئەم ڤیدیۆیەدا نەدۆزرایەوە.');
  }

  const translatedCues = await translateCuesToKurdishSorani(
    rawCues,
    settings.geminiApiKey,
    settings.geminiModelId,
    (pct, detail, partialCues) => {
      onProgress({
        stage: 'gemini-translate',
        percent: Math.min(99, Math.round(55 + pct * 0.45)),
        stageLabel: 'قۆناغی ٢: وەرگێڕانی ورد بۆ کوردیی سۆرانی...',
        detail,
      });
      if (partialCues) {
        onPartialCues?.(partialCues);
      }
    },
    signal
  );

  const now = Date.now();
  const cleanTitle = file.name.replace(/\.[^/.]+$/, '') || file.name;
  const record: HistoryRecord = {
    id: cacheId,
    sourceType: 'local',
    title: cleanTitle,
    fileMeta,
    cues: translatedCues,
    sourceLanguage: detectedLanguage,
    modelUsed: settings.geminiModelId,
    createdAt: now,
    updatedAt: now,
    cueCount: translatedCues.length,
    durationSec: totalDurationSec,
  };

  await saveCachedSubtitles(record);

  onProgress({
    stage: 'completed',
    percent: 100,
    stageLabel: `وەرگێڕان بە سەرکەوتوویی تەواو بوو (${translatedCues.length} دێڕ)`,
  });

  return { record, fromCache: false };
}
