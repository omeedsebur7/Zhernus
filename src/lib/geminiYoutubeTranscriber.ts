import type { RawCue } from '../types';
import {
  getActiveGeminiModelId,
  resolveFallbackGeminiModelOn404,
} from './geminiModelResolver';
import { DEFAULT_GEMINI_MODEL } from './storage';

interface GeminiTimedSegmentResponse {
  videoEndedInThisSegment: boolean;
  detectedLanguage?: string;
  cues: Array<{
    start: string;
    end: string;
    text: string;
  }>;
}

const WINDOW_SECONDS = 360; // 6-minute clips for razor-sharp multimodal timestamp fidelity
const MAX_WINDOWS_UNKNOWN_DURATION = 20; // Up to 2 hours even when initial duration is unknown
const PARALLEL_KNOWN_WINDOWS = 2;

const YOUTUBE_STT_SYSTEM_PROMPT = `You are a high-precision audiovisual subtitle transcriber.
Listen carefully to the spoken dialogue or sung lyrics AND read any on-screen lyric/subtitle text in the video.

STRICT TRANSCRIPTION RULES:
1. Transcribe every spoken sentence or sung lyric line in its ORIGINAL language exactly as spoken/sung.
2. Provide accurate timestamps in "MM:SS.d" or "HH:MM:SS.d" format (e.g. "00:12.4", "03:45.0") matching the original video timeline.
3. Keep each subtitle cue concise and readable: maximum 80 characters and maximum 6 seconds per cue. Split long sentences or verses into natural short subtitle lines with sequential non-overlapping timestamps.
4. Do NOT include non-speech filler tags like [Music] or [Applause] — only transcribe actual spoken words or sung lyrics.
5. Set "videoEndedInThisSegment" to true if the video finishes before the requested segment end time.`;

const YOUTUBE_STT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    videoEndedInThisSegment: { type: 'BOOLEAN' },
    detectedLanguage: { type: 'STRING' },
    cues: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          start: { type: 'STRING' },
          end: { type: 'STRING' },
          text: { type: 'STRING' },
        },
        required: ['start', 'end', 'text'],
      },
    },
  },
  required: ['videoEndedInThisSegment', 'cues'],
};

/**
 * Unstoppable First-Party YouTube Transcription via Google Gemini Multimodal API.
 * Passes `https://www.youtube.com/watch?v=<ID>` directly in `fileData.fileUri` (`mimeType: "video/*"`).
 * Because Google's Gemini backend accesses YouTube over Google's internal network:
 * - Zero YouTube datacenter IP blocks or bot checks
 * - Works on captionless videos, music/lyric videos, Arabic/Kurdish/Turkish/Persian/English videos
 * - Zero audio download bandwidth on the user's mobile device
 */
export async function transcribeYouTubeDirectlyWithGemini(params: {
  videoId: string;
  knownDurationSec?: number;
  geminiApiKey: string;
  geminiModelId: string;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
}): Promise<{ cues: RawCue[]; detectedLanguage: string }> {
  const {
    videoId,
    knownDurationSec = 0,
    geminiApiKey,
    geminiModelId,
    onProgress,
    signal,
  } = params;

  const cleanKey = geminiApiKey.trim();
  if (!cleanKey) {
    throw new Error('کلیلی Gemini API داخڵ نەکراوە. تکایە لە ڕێکخستنەکان دایبنێ.');
  }

  const modelId = geminiModelId.trim() || DEFAULT_GEMINI_MODEL;
  const canonicalYtUrl = `https://www.youtube.com/watch?v=${videoId}`;

  onProgress?.(5, 'پەیوەندیکردنی ڕاستەوخۆ بە یوتیوب لە ڕێگەی Google Gemini...');

  const collectedPieces: Array<{ start: number; end: number; originalText: string }> = [];
  let detectedLanguage = 'auto';

  if (knownDurationSec > 0) {
    // Known video duration -> build exact 6-minute windows and run 2 in parallel
    const windows: Array<{ startSec: number; endSec: number; idx: number }> = [];
    for (let s = 0; s < knownDurationSec; s += WINDOW_SECONDS) {
      windows.push({
        startSec: s,
        endSec: Math.min(Math.ceil(knownDurationSec) + 2, s + WINDOW_SECONDS),
        idx: windows.length,
      });
    }

    const windowOutputs: Array<Array<{ start: number; end: number; originalText: string }>> =
      new Array(windows.length);
    let doneCount = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < windows.length) {
        throwIfAborted(signal);
        const w = windows[cursor++];
        const res = await transcribeSingleYouTubeWindow({
          canonicalYtUrl,
          startSec: w.startSec,
          endSec: w.endSec,
          apiKey: cleanKey,
          modelId,
          signal,
        });

        if (res.detectedLanguage && detectedLanguage === 'auto') {
          detectedLanguage = res.detectedLanguage;
        }
        windowOutputs[w.idx] = res.cues;
        doneCount++;
        const pct = Math.round((doneCount / windows.length) * 100);
        onProgress?.(
          pct,
          `دەرهێنانی ڕاستەوخۆی دەق و کات لە یوتیوب — بەشی ${doneCount} لە ${windows.length}`
        );
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(PARALLEL_KNOWN_WINDOWS, windows.length) }, () => worker())
    );

    for (const group of windowOutputs) {
      if (group) collectedPieces.push(...group);
    }
  } else {
    // Duration unknown -> step through 6-minute windows until videoEndedInThisSegment or past-end 400
    for (let winIdx = 0; winIdx < MAX_WINDOWS_UNKNOWN_DURATION; winIdx++) {
      throwIfAborted(signal);
      const startSec = winIdx * WINDOW_SECONDS;
      const endSec = startSec + WINDOW_SECONDS;

      onProgress?.(
        Math.min(92, 15 + winIdx * 22),
        winIdx === 0
          ? 'شیکردنەوەی ڕاستەوخۆی دەنگ و دیمەنی ڤیدیۆی یوتیوب...'
          : `شیکردنەوەی بەشی ${winIdx + 1} (${formatClock(startSec)} - ${formatClock(endSec)})...`
      );

      try {
        const res = await transcribeSingleYouTubeWindow({
          canonicalYtUrl,
          startSec,
          endSec,
          apiKey: cleanKey,
          modelId,
          signal,
        });

        if (res.detectedLanguage && detectedLanguage === 'auto') {
          detectedLanguage = res.detectedLanguage;
        }

        collectedPieces.push(...res.cues);

        // Stop if Gemini confirmed video ended in this segment, or no cues in non-zero segment
        const maxCueEnd =
          res.cues.length > 0 ? Math.max(...res.cues.map((c) => c.end)) : 0;

        if (
          res.videoEndedInThisSegment ||
          (winIdx > 0 && res.cues.length === 0) ||
          (res.cues.length > 0 && maxCueEnd < endSec - 55)
        ) {
          break;
        }
      } catch (err) {
        if (err instanceof PastVideoEndError && winIdx > 0) {
          // Cleanly reached end of video!
          break;
        }
        throw err;
      }
    }
  }

  const normalized = finalizeAndSplitRawCues(collectedPieces);
  onProgress?.(100, `دەرهێنانی دەق تەواو بوو (${normalized.length} دێڕ).`);

  return {
    cues: normalized,
    detectedLanguage,
  };
}

class PastVideoEndError extends Error {}

async function transcribeSingleYouTubeWindow(params: {
  canonicalYtUrl: string;
  startSec: number;
  endSec: number;
  apiKey: string;
  modelId: string;
  signal?: AbortSignal;
}): Promise<{
  videoEndedInThisSegment: boolean;
  detectedLanguage?: string;
  cues: Array<{ start: number; end: number; originalText: string }>;
}> {
  const { canonicalYtUrl, startSec, endSec, apiKey, modelId, signal } = params;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    const activeModel = getActiveGeminiModelId(modelId, apiKey);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      activeModel
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const promptText = `Transcribe all spoken dialogue or sung lyrics in this YouTube video segment from ${formatClock(
      startSec
    )} to ${formatClock(
      endSec
    )}. Return chronological cues with exact "MM:SS.d" (or "HH:MM:SS.d") start and end timestamps matching the full video timeline.`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: YOUTUBE_STT_SYSTEM_PROMPT }],
        },
        contents: [
          {
            role: 'user',
            parts: [
              {
                fileData: {
                  mimeType: 'video/*',
                  fileUri: canonicalYtUrl,
                },
                videoMetadata: {
                  startOffset: `${Math.floor(startSec)}s`,
                  endOffset: `${Math.ceil(endSec)}s`,
                },
              },
              {
                text: promptText,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: YOUTUBE_STT_SCHEMA,
        },
      }),
    });

    if (!res.ok) {
      const errMsg = await readErrorText(res);

      // When startOffset exceeds actual video duration, Gemini returns 400 INVALID_ARGUMENT
      if (res.status === 400 && startSec > 0 && /offset|duration|INVALID_ARGUMENT/i.test(errMsg)) {
        throw new PastVideoEndError(errMsg);
      }
      if (res.status === 404) {
        const autoFallbackModel = await resolveFallbackGeminiModelOn404(modelId, apiKey);
        if (autoFallbackModel && autoFallbackModel !== activeModel) {
          return transcribeSingleYouTubeWindow({
            ...params,
            modelId: autoFallbackModel,
          });
        }
        throw new Error(
          `مۆدێلی "${activeModel}" لە Gemini نەدۆزرایەوە (404). تکایە لە ڕێکخستنەکان ناوی مۆدێلەکە بپشکنە.`
        );
      }
      if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(errMsg)) {
        throw new Error('کلیلی Gemini API نادروستە.');
      }
      if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        await sleepWithAbort(1800 * Math.pow(2, attempt - 1), signal);
        continue;
      }
      throw new Error(`هەڵەی شیکردنەوەی ڤیدیۆ لە Gemini (${res.status}): ${errMsg}`);
    }

    const data = await res.json();
    const rawJson: string | undefined = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawJson) {
      if (attempt < maxAttempts) {
        await sleepWithAbort(1200, signal);
        continue;
      }
      throw new Error('وەڵامی بەتاڵ لە شیکردنەوەی ڤیدیۆی یوتیوب گەڕایەوە.');
    }

    const parsed = JSON.parse(rawJson) as GeminiTimedSegmentResponse;
    const rawList = Array.isArray(parsed?.cues) ? parsed.cues : [];

    const parsedCues: Array<{ start: number; end: number; originalText: string }> = [];
    for (const item of rawList) {
      const text = String(item.text || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const s = parseClockToSeconds(item.start);
      const e = parseClockToSeconds(item.end);
      if (Number.isNaN(s)) continue;
      const validEnd = !Number.isNaN(e) && e > s ? e : s + 2.8;
      parsedCues.push({ start: s, end: validEnd, originalText: text });
    }

    // Self-verifying offset normalization:
    // If startSec > 0 and model returned clip-relative timestamps (0..WINDOW_SECONDS) instead of absolute timeline, shift by startSec
    if (startSec >= WINDOW_SECONDS && parsedCues.length > 0) {
      const maxEnd = Math.max(...parsedCues.map((c) => c.end));
      const minStart = Math.min(...parsedCues.map((c) => c.start));
      const windowSpan = endSec - startSec;
      if (minStart < 45 && maxEnd <= windowSpan + 10) {
        for (const c of parsedCues) {
          c.start += startSec;
          c.end += startSec;
        }
      }
    }

    return {
      videoEndedInThisSegment: Boolean(parsed.videoEndedInThisSegment),
      detectedLanguage: parsed.detectedLanguage,
      cues: parsedCues,
    };
  }

  throw new Error('نەتوانرا دەقی ڤیدیۆی یوتیوب دەربهێنرێت.');
}

function parseClockToSeconds(raw: string): number {
  const str = String(raw || '')
    .trim()
    .replace(',', '.')
    .replace(/[^\d:.]/g, '');
  if (!str) return Number.NaN;

  const parts = str.split(':');
  if (parts.length === 3) {
    return (
      parseFloat(parts[0]) * 3600 +
      parseFloat(parts[1]) * 60 +
      parseFloat(parts[2])
    );
  }
  if (parts.length === 2) {
    return parseFloat(parts[0]) * 60 + parseFloat(parts[1]);
  }
  return parseFloat(parts[0]);
}

function formatClock(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(
      secs
    ).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function finalizeAndSplitRawCues(
  pieces: Array<{ start: number; end: number; originalText: string }>
): RawCue[] {
  const sorted = [...pieces]
    .filter((p) => p.originalText && Number.isFinite(p.start) && p.start >= 0)
    .sort((a, b) => a.start - b.start);

  // Deduplicate boundary overlaps between consecutive 6-minute windows
  const deduped: Array<{ start: number; end: number; originalText: string }> = [];
  for (const cue of sorted) {
    if (deduped.length > 0) {
      const prev = deduped[deduped.length - 1];
      if (
        Math.abs(cue.start - prev.start) < 1.2 &&
        cue.originalText.toLowerCase() === prev.originalText.toLowerCase()
      ) {
        continue;
      }
      if (prev.end > cue.start) {
        prev.end = Math.max(prev.start + 0.2, cue.start - 0.02);
      }
    }
    deduped.push({ ...cue });
  }

  // Split any cues exceeding 80 chars or 6 seconds proportionally
  const splitOut: Array<{ start: number; end: number; originalText: string }> = [];
  for (const c of deduped) {
    const dur = c.end - c.start;
    if (c.originalText.length <= 80 && dur <= 6.0) {
      splitOut.push(c);
      continue;
    }

    const words = c.originalText.split(/\s+/).filter(Boolean);
    if (words.length <= 1) {
      splitOut.push({ ...c, end: Math.min(c.end, c.start + 6.0) });
      continue;
    }

    const numParts = Math.max(Math.ceil(c.originalText.length / 80), Math.ceil(dur / 6.0), 2);
    const wordsPerPart = Math.ceil(words.length / numParts);
    const textChunks: string[] = [];
    for (let i = 0; i < words.length; i += wordsPerPart) {
      textChunks.push(words.slice(i, i + wordsPerPart).join(' '));
    }

    const totalChars = textChunks.reduce((acc, s) => acc + s.length, 0) || 1;
    let cursor = c.start;
    textChunks.forEach((chunk, idx) => {
      const partDur = idx === textChunks.length - 1 ? c.end - cursor : dur * (chunk.length / totalChars);
      const s = cursor;
      const e = Math.min(c.end, s + Math.max(0.3, partDur));
      cursor = e;
      splitOut.push({ start: s, end: e, originalText: chunk });
    });
  }

  return splitOut.map((c, idx) => ({
    id: idx + 1,
    start: Math.round(c.start * 1000) / 1000,
    end: Math.round(Math.max(c.start + 0.25, c.end) * 1000) / 1000,
    originalText: c.originalText.trim(),
  }));
}

async function readErrorText(res: Response): Promise<string> {
  try {
    const j = await res.json();
    return j?.error?.message || JSON.stringify(j).slice(0, 160);
  } catch {
    return (await res.text().catch(() => '')).slice(0, 160) || 'Unknown error';
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('پڕۆسەکە ڕاگیرا.', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('پڕۆسەکە ڕاگیرا.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('پڕۆسەکە ڕاگیرا.', 'AbortError');
  }
}
