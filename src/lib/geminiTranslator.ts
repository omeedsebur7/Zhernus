import type { RawCue, SubtitleCue } from '../types';
import { resolveFallbackGeminiModelOn404 } from './geminiModelResolver';
import { DEFAULT_GEMINI_MODEL } from './storage';

interface IndexedLine {
  id: number;
  text: string;
}

const BATCH_SIZE = 45;         // 40-50 lines per batch
const CONCURRENT_BATCHES = 3;  // 3-4 batches concurrently
const CONTEXT_WINDOW_LINES = 3;

const KURDISH_SORANI_SYSTEM_PROMPT = `You are an elite, native Central Kurdish (Sorani - کوردیی سۆرانی) audiovisual subtitle translator.

STRICT TRANSLATION RULES:
1. Natural Idiomatic Sorani Kurdish: Translate every subtitle line into natural, fluent, idiomatic Central Kurdish (Sorani - کوردیی سۆرانی) using standard Kurdish Unicode script (ک، گ، چ، پ، ژ، ڤ، ڕ، ڵ، ێ، ۆ، ە، هـ — NEVER use Arabic ك، ي، ة). Convey the full meaning, conversational tone, emotion, and nuance — NEVER produce robotic word-for-word literal translations.
2. Untranslated Words Rule: Preserve proper nouns, people's names, brand names, software/tech/medical terms (e.g., iPhone, API, Python, ChatGPT, YouTube, GPU, React, Linux, JavaScript, AI, RAM, SSD), URLs, and standard measurement units in their original Latin/original form without distorting, transliterating, or translating them.
3. Subtitle Pacing & Strict 1-to-1 Alignment: Keep each subtitle line concise, clear, and natural to read at speaking speed. NEVER drop meaning, NEVER merge content across different "id" objects, and NEVER skip or invent any "id".
4. Context Handling: You may receive a read-only "previous_context" array containing the last 3 lines of the preceding batch so pronouns, gender/number context, and split sentences flow seamlessly. NEVER output or return any item from "previous_context". Return ONLY a JSON array containing the exact translated objects for "items_to_translate" with matching integer "id" and Kurdish "text".`;

const RESPONSE_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      id: { type: 'INTEGER' },
      text: { type: 'STRING' },
    },
    required: ['id', 'text'],
  },
};

interface TranslationBatch {
  batchIndex: number;
  contextLines: IndexedLine[];
  targetLines: IndexedLine[];
}

/**
 * Stage 2: Timestamp-Locked Kurdish Translation via Gemini Structured Output.
 * - NEVER sends timestamps to Gemini (zero sync drift).
 * - Processes 45-line batches with 3-line read-only sliding context window, 3 batches concurrently.
 * - Programmatically validates 1-to-1 ID correspondence before merging onto locked timestamps.
 */
export async function translateCuesToKurdishSorani(
  rawCues: RawCue[],
  geminiApiKey: string,
  geminiModelId: string,
  onProgress?: (percent: number, detail: string, partialCues?: SubtitleCue[]) => void,
  signal?: AbortSignal
): Promise<SubtitleCue[]> {
  const cleanKey = geminiApiKey.trim();
  if (!cleanKey) {
    throw new Error('کلیلی Gemini API داخڵ نەکراوە. تکایە لە بەشی ڕێکخستنەکان دایبنێ.');
  }

  const modelId = geminiModelId.trim() || DEFAULT_GEMINI_MODEL;
  if (rawCues.length === 0) return [];

  // Strip ALL timestamps — only send { id, text }
  const strippedLines: IndexedLine[] = rawCues.map((c) => ({
    id: c.id,
    text: c.originalText,
  }));

  const batches: TranslationBatch[] = [];
  for (let start = 0; start < strippedLines.length; start += BATCH_SIZE) {
    const contextStart = Math.max(0, start - CONTEXT_WINDOW_LINES);
    const contextLines = strippedLines.slice(contextStart, start);
    const targetLines = strippedLines.slice(start, start + BATCH_SIZE);
    batches.push({
      batchIndex: batches.length,
      contextLines,
      targetLines,
    });
  }

  const translationMap = new Map<number, string>();
  let completedBatches = 0;
  let cursor = 0;

  onProgress?.(
    2,
    `وەرگێڕان بۆ کوردیی سۆرانی (${modelId}) — 0 لە ${batches.length} بەش...`
  );

  async function worker(): Promise<void> {
    while (cursor < batches.length) {
      throwIfAborted(signal);
      const batch = batches[cursor++];

      const batchMap = await translateBatchWithValidation(
        batch.targetLines,
        batch.contextLines,
        cleanKey,
        modelId,
        signal
      );

      batchMap.forEach((translatedText, id) => {
        translationMap.set(id, translatedText);
      });

      completedBatches++;
      const pct = Math.round((completedBatches / batches.length) * 100);

      // Build progressive merged cues snapshot so live playback works immediately
      const partialMerged: SubtitleCue[] = rawCues.map((cue) => ({
        ...cue,
        translatedText: translationMap.get(cue.id) ?? '',
      }));

      onProgress?.(
        pct,
        `وەرگێڕانی ژێرنووس (${modelId}) — بەشی ${completedBatches} لە ${batches.length}`,
        partialMerged
      );
    }
  }

  const concurrency = Math.min(CONCURRENT_BATCHES, batches.length);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  // Final strict 1-to-1 verification & timestamp merge
  return rawCues.map((cue) => {
    const translated = translationMap.get(cue.id);
    if (!translated) {
      throw new Error(`دێڕی ژمارە ${cue.id} لە وەڵامی وەرگێڕاندا نەدۆزرایەوە.`);
    }
    return {
      id: cue.id,
      start: cue.start,
      end: cue.end,
      originalText: cue.originalText,
      translatedText: translated,
    };
  });
}

async function translateBatchWithValidation(
  targetLines: IndexedLine[],
  contextLines: IndexedLine[],
  apiKey: string,
  modelId: string,
  signal?: AbortSignal
): Promise<Map<number, string>> {
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    try {
      const responseItems = await callGeminiStructuredBatch(
        targetLines,
        contextLines,
        apiKey,
        modelId,
        signal
      );

      const validated = validateStrictOneToOneIds(targetLines, responseItems);
      if (validated) {
        return validated;
      }

      // If Gemini dropped/corrupted an ID on attempt >= 2 and batch is splittable, split in half for 100% reliability
      if (attempt >= 2 && targetLines.length > 10) {
        const mid = Math.ceil(targetLines.length / 2);
        const firstHalf = targetLines.slice(0, mid);
        const secondHalf = targetLines.slice(mid);
        const secondContext = firstHalf.slice(Math.max(0, firstHalf.length - CONTEXT_WINDOW_LINES));

        const [mapA, mapB] = await Promise.all([
          translateBatchWithValidation(firstHalf, contextLines, apiKey, modelId, signal),
          translateBatchWithValidation(secondHalf, secondContext, apiKey, modelId, signal),
        ]);
        const combined = new Map<number, string>(mapA);
        mapB.forEach((v, k) => combined.set(k, v));
        return combined;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof NonRetryableGeminiError || attempt === maxAttempts) {
        throw err;
      }
      const backoffMs = 1500 * Math.pow(2, attempt - 1) + Math.random() * 600;
      await sleepWithAbort(backoffMs, signal);
      continue;
    }

    // ID mismatch retry delay
    await sleepWithAbort(900 * attempt, signal);
  }

  throw new Error('پشتڕاستکردنەوەی هاوتابوونی ١-بۆ-١ی دێڕەکان لە Gemini سەرکەوتوو نەبوو.');
}

class NonRetryableGeminiError extends Error {}

async function callGeminiStructuredBatch(
  targetLines: IndexedLine[],
  contextLines: IndexedLine[],
  apiKey: string,
  modelId: string,
  signal?: AbortSignal
): Promise<IndexedLine[]> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const promptPayload =
    contextLines.length > 0
      ? {
          instruction:
            'Translate ONLY "items_to_translate" into Central Kurdish (Sorani). Use "previous_context" strictly as read-only narrative context and DO NOT include any previous_context IDs in your response.',
          previous_context_DO_NOT_RETURN: contextLines,
          items_to_translate: targetLines,
        }
      : {
          instruction:
            'Translate every object in "items_to_translate" into Central Kurdish (Sorani) with exact 1-to-1 matching IDs.',
          items_to_translate: targetLines,
        };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    signal,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: KURDISH_SORANI_SYSTEM_PROMPT }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: JSON.stringify(promptPayload) }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    const errDetail = await readGeminiError(res);

    if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(errDetail)) {
      throw new NonRetryableGeminiError(
        'کلیلی Gemini API نادروستە. تکایە لە بەشی ڕێکخستنەکان دڵنیابەرەوە.'
      );
    }
    if (res.status === 404) {
      const autoFallbackModel = await resolveFallbackGeminiModelOn404(modelId, apiKey);
      if (autoFallbackModel && autoFallbackModel !== modelId) {
        return callGeminiStructuredBatch(
          targetLines,
          contextLines,
          apiKey,
          autoFallbackModel,
          signal
        );
      }
      throw new NonRetryableGeminiError(
        `مۆدێلی "${modelId}" لە Google Gemini نەدۆزرایەوە (404). تکایە لە ڕێکخستنەکان ناوی مۆدێلەکە بپشکنە.`
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new NonRetryableGeminiError(`ڕێگەپێدانی Gemini API ڕەتکرایەوە (${res.status}): ${errDetail}`);
    }
    if (res.status === 429 || res.status >= 500) {
      throw new Error(`فشاری سەر سێرڤەری Gemini (${res.status}): ${errDetail}`);
    }
    throw new NonRetryableGeminiError(`هەڵەی Gemini API (${res.status}): ${errDetail}`);
  }

  const data = await res.json();
  const rawJsonText: string | undefined =
    data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!rawJsonText) {
    throw new Error('وەڵامی بەتاڵ لە Gemini گەڕایەوە.');
  }

  const parsed = JSON.parse(rawJsonText);
  if (!Array.isArray(parsed)) {
    throw new Error('وەڵامی Gemini بە شێوەی لیست (JSON Array) نەبوو.');
  }

  return parsed as IndexedLine[];
}

function validateStrictOneToOneIds(
  expected: IndexedLine[],
  received: IndexedLine[]
): Map<number, string> | null {
  const expectedIds = new Set(expected.map((item) => item.id));
  const resultMap = new Map<number, string>();

  for (const item of received) {
    if (
      !item ||
      typeof item.id !== 'number' ||
      typeof item.text !== 'string'
    ) {
      continue;
    }
    // Ignore if model accidentally echoed a context ID, only accept expected IDs
    if (!expectedIds.has(item.id)) {
      continue;
    }
    const cleaned = item.text.trim();
    if (!cleaned) {
      return null;
    }
    if (resultMap.has(item.id)) {
      // Duplicate ID in output
      return null;
    }
    resultMap.set(item.id, cleaned);
  }

  // Every single input ID must exist in exact 1-to-1 correspondence
  if (resultMap.size !== expected.length) {
    return null;
  }
  for (const reqItem of expected) {
    if (!resultMap.has(reqItem.id)) {
      return null;
    }
  }

  return resultMap;
}

async function readGeminiError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    return data?.error?.message || JSON.stringify(data).slice(0, 160);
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
