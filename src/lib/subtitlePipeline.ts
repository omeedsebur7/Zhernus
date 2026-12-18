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
 * Unstoppable YouTube Subtitle Pipeline + 4-Stage Sorani Kurdish Transcreation Engine:
 * - Audio/Caption Acquisition (Fast YouTube Captions -> First-Party Gemini Video STT -> Fallback Audio Whisper)
 * - 4-Stage Sorani Transcreation:
 *   1. Context & Tone Extraction (genre, tone, register, glossary)
 *   2. Batched Transcreation with 4-line overlap (temp 0.3)
 *   3. AI Proofreader Pass (temp 0.1)
 *   4. Deterministic Pure Sorani Unicode + \u200F RLM + 1:1 Timestamp Lock Validation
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

  const clientTitlePromise = fetchYouTubeOembedTitleClient(videoId).then((t) => {
    if (t) onTitleResolved?.(t);
    return t;
  });

  onProgress({
    stage: 'yt-captions',
    percent: 6,
    stageLabel: 'وەرگرتنی دەق و کاتەکانی ڤیدیۆی یوتیوب...',
  });

  let rawCues: RawCue[] = [];
  let title = (await clientTitlePromise) || `YouTube (${videoId})`;
  let durationSec = 0;
  let sourceLanguage = 'auto';

  // Acquisition A: Fast YouTube Captions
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
      if (
        capData?.ok &&
        capData?.hasCaptions &&
        Array.isArray(capData.cues) &&
        capData.cues.length > 0
      ) {
        rawCues = capData.cues;
        sourceLanguage = capData.language || 'auto';
        onProgress({
          stage: 'yt-captions',
          percent: 34,
          stageLabel: 'ژێرنووسی ئەسڵیی یوتیوب بە خێرایی وەرگیرا',
          detail: `${rawCues.length} دێڕ ئامادەیە بۆ بزوێنەری ٤-قۆناغیی سۆرانی`,
        });
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  // Acquisition B: First-Party Google Gemini YouTube Multimodal Transcription (Zero YouTube Restrictions)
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
            percent: Math.round(10 + pct * 0.28), // 10% -> 38%
            stageLabel: 'دەرهێنانی ڕاستەوخۆی دەق و کات لە یوتیوب (بێ سنووردارکردن)...',
            detail,
          });
        },
      });

      rawCues = directResult.cues;
      sourceLanguage = directResult.detectedLanguage;
    } catch (geminiYtErr) {
      if (signal?.aborted) throw geminiYtErr;

      if (!settings.groqApiKey.trim()) {
        throw geminiYtErr;
      }

      onProgress({
        stage: 'yt-audio-fetch',
        percent: 14,
        stageLabel: 'هەوڵدانی ڕێگەی جێگرەوەی دەنگ لەگەڵ Groq Whisper...',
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
            percent: Math.round(16 + pct * 0.10),
            stageLabel: 'جیاکردنەوەی دەنگ (16kHz WAV)...',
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
            percent: Math.round(26 + pct * 0.12),
            stageLabel: 'ناسینەوەی دەنگ و کاتەکان (Groq Whisper)...',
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

  // 4-Stage Sorani Kurdish Transcreation Pipeline (38% -> 99%)
  const transcreateBasePct = 38;
  const { cues: translatedCues, contextBrief } = await translateCuesToKurdishSorani(
    rawCues,
    settings.geminiApiKey,
    settings.geminiModelId,
    (update) => {
      onProgress({
        stage: update.stage,
        percent: Math.min(
          99,
          Math.round(transcreateBasePct + update.percent * ((100 - transcreateBasePct) / 100))
        ),
        stageLabel: update.stageLabel,
        detail: update.detail,
      });
      if (update.partialCues) {
        onPartialCues?.(update.partialCues, title);
      }
    },
    signal,
    title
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
    contextBrief,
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
    stageLabel: `وەرگێڕان و وردبینیی ٤-قۆناغی تەواو بوو (${translatedCues.length} دێڕ)`,
  });

  return { record, fromCache: false };
}

/**
 * Local Video File Pipeline + 4-Stage Sorani Kurdish Transcreation Engine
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
        percent: Math.max(5, Math.round(pct * 0.20)), // 5% -> 20%
        stageLabel: 'دەرهێنانی دەنگ لەناو وێبگەڕ (16kHz Mono WAV)...',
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
        percent: Math.round(20 + pct * 0.22), // 20% -> 42%
        stageLabel: 'ناسینەوەی قسەکردن و کاتی ورد (Groq Whisper)...',
        detail,
      });
    },
    signal
  );

  if (rawCues.length === 0) {
    throw new Error('هیچ دەق یان قسەکردنێک لە دەنگی ئەم ڤیدیۆیەدا نەدۆزرایەوە.');
  }

  const cleanTitle = file.name.replace(/\.[^/.]+$/, '') || file.name;
  const transcreateBasePct = 42;

  const { cues: translatedCues, contextBrief } = await translateCuesToKurdishSorani(
    rawCues,
    settings.geminiApiKey,
    settings.geminiModelId,
    (update) => {
      onProgress({
        stage: update.stage,
        percent: Math.min(
          99,
          Math.round(transcreateBasePct + update.percent * ((100 - transcreateBasePct) / 100))
        ),
        stageLabel: update.stageLabel,
        detail: update.detail,
      });
      if (update.partialCues) {
        onPartialCues?.(update.partialCues);
      }
    },
    signal,
    cleanTitle
  );

  const now = Date.now();
  const record: HistoryRecord = {
    id: cacheId,
    sourceType: 'local',
    title: cleanTitle,
    fileMeta,
    cues: translatedCues,
    contextBrief,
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
    stageLabel: `وەرگێڕان و وردبینیی ٤-قۆناغی تەواو بوو (${translatedCues.length} دێڕ)`,
  });

  return { record, fromCache: false };
}
