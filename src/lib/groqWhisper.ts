import type { RawCue } from '../types';
import type { AudioWavChunk } from './audioExtractor';

interface WhisperWord {
  word: string;
  start: number;
  end: number;
}

interface WhisperSegment {
  id?: number;
  start: number;
  end: number;
  text: string;
  no_speech_prob?: number;
  words?: WhisperWord[];
}

interface WhisperVerboseResponse {
  language?: string;
  duration?: number;
  text?: string;
  segments?: WhisperSegment[];
  words?: WhisperWord[];
}

const GROQ_STT_ENDPOINT = 'https://api.groq.com/openai/v1/audio/transcriptions';
const WHISPER_MODEL = 'whisper-large-v3-turbo';
const PARALLEL_CHUNKS = 2; // 2-3 chunks in parallel with rate-limit backoff
const MAX_CUE_CHARS = 80;
const MAX_CUE_SECONDS = 6.0;

export async function transcribeAudioChunksWithGroq(
  chunks: AudioWavChunk[],
  groqApiKey: string,
  onProgress?: (percent: number, detail: string) => void,
  signal?: AbortSignal
): Promise<{ cues: RawCue[]; detectedLanguage: string }> {
  const cleanKey = groqApiKey.trim();
  if (!cleanKey) {
    throw new Error('کلیلی Groq API داخڵ نەکراوە. تکایە لە بەشی ڕێکخستنەکان دایبنێ.');
  }

  const results: Array<{
    chunk: AudioWavChunk;
    response: WhisperVerboseResponse;
  }> = new Array(chunks.length);

  let completedCount = 0;
  let nextIndex = 0;

  onProgress?.(2, `ناردنی دەنگ بۆ Groq Whisper (${chunks.length} بەش)...`);

  async function worker(): Promise<void> {
    while (nextIndex < chunks.length) {
      throwIfAborted(signal);
      const currentIdx = nextIndex++;
      const chunk = chunks[currentIdx];

      const response = await transcribeSingleChunkWithRetry(chunk, cleanKey, signal);
      results[currentIdx] = { chunk, response };

      completedCount++;
      const pct = Math.round((completedCount / chunks.length) * 100);
      onProgress?.(
        pct,
        `دەرهێنانی دەق و کاتەکان (Whisper) — بەشی ${completedCount} لە ${chunks.length}`
      );
    }
  }

  const workerCount = Math.min(PARALLEL_CHUNKS, chunks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const detectedLanguage = results.find((r) => r?.response?.language)?.response.language || 'auto';
  const assembledCues = reassembleAndSplitWhisperResults(results);

  return {
    cues: assembledCues,
    detectedLanguage,
  };
}

async function transcribeSingleChunkWithRetry(
  chunk: AudioWavChunk,
  apiKey: string,
  signal?: AbortSignal
): Promise<WhisperVerboseResponse> {
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    const formData = new FormData();
    const wavFile = new File([chunk.blob], `chunk_${chunk.index}.wav`, {
      type: 'audio/wav',
    });
    formData.append('file', wavFile);
    formData.append('model', WHISPER_MODEL);
    formData.append('response_format', 'verbose_json');
    formData.append('timestamp_granularities[]', 'segment');
    formData.append('timestamp_granularities[]', 'word');
    formData.append('temperature', '0');

    let res: Response;
    try {
      res = await fetch(GROQ_STT_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData,
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (attempt === maxAttempts) {
        throw new Error('پەیوەندیکردن بە سێرڤەری Groq سەرکەوتوو نەبوو. هێڵی ئینتەرنێتەکەت بپشکنە.');
      }
      await sleepWithAbort(1200 * Math.pow(2, attempt - 1), signal);
      continue;
    }

    if (res.ok) {
      return (await res.json()) as WhisperVerboseResponse;
    }

    if (res.status === 401 || res.status === 403) {
      throw new Error('کلیلی Groq API نادروستە یان بەسەرچووە. لە ڕێکخستنەکان تاقی بکەرەوە.');
    }

    if (res.status === 429 || res.status >= 500) {
      if (attempt === maxAttempts) {
        const errBody = await safeReadError(res);
        throw new Error(`سنووری داواکاری Groq API تێپەڕی (${res.status}): ${errBody}`);
      }
      const retryAfterHeader = res.headers.get('retry-after');
      const retryAfterMs = retryAfterHeader
        ? Math.min(30_000, Math.ceil(parseFloat(retryAfterHeader) * 1000))
        : 2000 * Math.pow(2, attempt - 1) + Math.random() * 500;
      await sleepWithAbort(Number.isFinite(retryAfterMs) ? retryAfterMs : 3000, signal);
      continue;
    }

    const errText = await safeReadError(res);
    throw new Error(`هەڵەی Groq Whisper (${res.status}): ${errText}`);
  }

  throw new Error('دەرهێنانی دەق بە Groq Whisper سەرکەوتوو نەبوو.');
}

function reassembleAndSplitWhisperResults(
  results: Array<{ chunk: AudioWavChunk; response: WhisperVerboseResponse }>
): RawCue[] {
  const rawPieces: Array<{ start: number; end: number; originalText: string }> = [];

  for (const { chunk, response } of results) {
    const offset = chunk.startOffsetSec;
    const segments = Array.isArray(response.segments) ? response.segments : [];
    const topWords = Array.isArray(response.words)
      ? response.words.map((w) => ({
          word: String(w.word || '').trim(),
          start: w.start + offset,
          end: w.end + offset,
        }))
      : [];

    if (segments.length === 0 && topWords.length > 0) {
      const grouped = splitWordsIntoBalancedCues(topWords);
      rawPieces.push(...grouped);
      continue;
    }

    for (const seg of segments) {
      const text = String(seg.text || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (typeof seg.no_speech_prob === 'number' && seg.no_speech_prob > 0.88 && text.length < 12) {
        continue;
      }

      const segStart = seg.start + offset;
      const segEnd = Math.max(segStart + 0.25, seg.end + offset);
      const segDur = segEnd - segStart;

      if (text.length <= MAX_CUE_CHARS && segDur <= MAX_CUE_SECONDS) {
        rawPieces.push({ start: segStart, end: segEnd, originalText: text });
        continue;
      }

      // Segment exceeds 80 chars or 6 seconds -> split using exact word timestamps!
      const segWords: WhisperWord[] = Array.isArray(seg.words) && seg.words.length > 0
        ? seg.words.map((w) => ({
            word: String(w.word || '').trim(),
            start: w.start + offset,
            end: w.end + offset,
          }))
        : topWords.filter(
            (w) => w.word && w.start >= segStart - 0.18 && w.end <= segEnd + 0.25
          );

      if (segWords.length >= 2) {
        const splitFromWords = splitWordsIntoBalancedCues(segWords);
        if (splitFromWords.length > 0) {
          rawPieces.push(...splitFromWords);
          continue;
        }
      }

      // Proportional fallback if word array wasn't populated for this segment
      rawPieces.push(...splitSegmentProportional(segStart, segEnd, text));
    }
  }

  // Sort & enforce strict non-overlapping sequential boundaries
  rawPieces.sort((a, b) => a.start - b.start);
  for (let i = 0; i < rawPieces.length - 1; i++) {
    if (rawPieces[i].end > rawPieces[i + 1].start) {
      rawPieces[i].end = Math.max(rawPieces[i].start + 0.15, rawPieces[i + 1].start - 0.01);
    }
  }

  return rawPieces.map((c, idx) => ({
    id: idx + 1,
    start: Math.round(c.start * 1000) / 1000,
    end: Math.round(Math.max(c.start + 0.2, c.end) * 1000) / 1000,
    originalText: c.originalText,
  }));
}

function splitWordsIntoBalancedCues(
  words: WhisperWord[]
): Array<{ start: number; end: number; originalText: string }> {
  const validWords = words.filter((w) => w.word.length > 0);
  if (validWords.length === 0) return [];

  const cues: Array<{ start: number; end: number; originalText: string }> = [];
  let bucket: WhisperWord[] = [];
  let charLen = 0;

  const flush = () => {
    if (bucket.length === 0) return;
    const start = bucket[0].start;
    const last = bucket[bucket.length - 1];
    const end = Math.max(start + 0.3, Math.min(last.end + 0.15, start + MAX_CUE_SECONDS));
    const text = bucket.map((w) => w.word).join(' ').replace(/\s+/g, ' ').trim();
    if (text) {
      cues.push({ start, end, originalText: text });
    }
    bucket = [];
    charLen = 0;
  };

  for (let i = 0; i < validWords.length; i++) {
    const w = validWords[i];
    const prev = bucket.length > 0 ? bucket[bucket.length - 1] : null;
    const projectedChars = charLen + (charLen > 0 ? 1 : 0) + w.word.length;
    const projectedDur = bucket.length > 0 ? w.end - bucket[0].start : 0;
    const silenceGap = prev ? w.start - prev.end : 0;

    if (
      bucket.length > 0 &&
      (projectedChars > MAX_CUE_CHARS || projectedDur > MAX_CUE_SECONDS - 0.15 || silenceGap > 0.75)
    ) {
      flush();
    }

    bucket.push(w);
    charLen += (charLen > 0 ? 1 : 0) + w.word.length;

    const currentDur = w.end - bucket[0].start;
    const endsSentence = /[.?!؟۔…]$/.test(w.word);
    const endsClause = /[,;:،؛]$/.test(w.word);

    if (
      (endsSentence && (charLen >= 24 || currentDur >= 1.8)) ||
      (endsClause && (charLen >= 46 || currentDur >= 3.4))
    ) {
      flush();
    }
  }

  flush();
  return cues;
}

function splitSegmentProportional(
  start: number,
  end: number,
  text: string
): Array<{ start: number; end: number; originalText: string }> {
  const duration = Math.max(0.4, end - start);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    return [{ start, end: Math.min(end, start + MAX_CUE_SECONDS), originalText: text }];
  }

  const partsCount = Math.max(
    Math.ceil(text.length / MAX_CUE_CHARS),
    Math.ceil(duration / MAX_CUE_SECONDS),
    2
  );
  const targetLen = Math.ceil(text.length / partsCount);
  const textParts: string[] = [];
  let current: string[] = [];
  let len = 0;

  for (let i = 0; i < words.length; i++) {
    current.push(words[i]);
    len += (len > 0 ? 1 : 0) + words[i].length;
    const isPunct = /[.?!,;:،؛؟]$/.test(words[i]);
    if (
      i < words.length - 1 &&
      textParts.length < partsCount - 1 &&
      (len >= targetLen || (isPunct && len >= targetLen * 0.65))
    ) {
      textParts.push(current.join(' '));
      current = [];
      len = 0;
    }
  }
  if (current.length > 0) textParts.push(current.join(' '));

  const totalChars = textParts.reduce((s, p) => s + p.length, 0) || 1;
  let cursor = start;

  return textParts.map((part, idx) => {
    const partDur = idx === textParts.length - 1 ? end - cursor : duration * (part.length / totalChars);
    const s = cursor;
    const e = Math.min(end, s + Math.max(0.25, partDur));
    cursor = e;
    return { start: s, end: e, originalText: part };
  });
}

async function safeReadError(res: Response): Promise<string> {
  try {
    const json = await res.json();
    return json?.error?.message || JSON.stringify(json).slice(0, 140);
  } catch {
    return (await res.text().catch(() => '')).slice(0, 140) || 'Unknown error';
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
