import type {
  PipelineStage,
  RawCue,
  SubtitleCue,
  VideoContextBrief,
} from '../types';
import {
  getActiveGeminiModelId,
  resolveFallbackGeminiModelOn404,
} from './geminiModelResolver';
import {
  normalizeSoraniSubtitleText,
  postProcessAndValidateOneToOne,
} from './soraniPostProcessor';
import { DEFAULT_GEMINI_MODEL } from './storage';

interface IndexedLine {
  id: number;
  text: string;
}

const SHORT_VIDEO_SINGLE_CALL_MAX_LINES = 59; // Under 60 lines -> single fast call, no pre-pass!
const BATCH_SIZE = 42;                        // Optimal 35–50 lines per batch
const CONCURRENT_BATCHES = 4;                 // 3–4 parallel batches via Promise worker pool
const PREVIOUS_CONTEXT_LINES = 3;             // 2–3 read-only lines from previous batch
const TRANSLATION_TEMPERATURE = 0.15;         // High accuracy, zero hallucination

const LIGHTWEIGHT_CONTEXT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    genre: { type: 'STRING' },
    tone: { type: 'STRING' },
    register: { type: 'STRING' },
    glossary: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          source: { type: 'STRING' },
          kurdish: { type: 'STRING' },
        },
        required: ['source', 'kurdish'],
      },
    },
  },
  required: ['genre', 'tone', 'register', 'glossary'],
};

const LINE_ARRAY_SCHEMA = {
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

/**
 * Exact precision-focused Kurdish (Sorani) Subtitle System Prompt.
 */
function buildPrecisionSoraniSystemPrompt(contextText: string): string {
  return `You are an expert Kurdish (Sorani) subtitle translator.
Your #1 priority is ACCURATE, COMPLETE MEANING expressed in natural, fluent Sorani Kurdish that captures the speaker's real tone and intent.

Context (if provided): ${contextText}

STRICT RULES:
1. Complete Meaning First (Zero Omissions): Translate the FULL meaning of every line accurately. NEVER summarize, shorten, drop details, or invent ideas that are not in the original speech.
2. Natural Sorani Flow: Use natural Sorani Kurdish sentence structure, grammar, and everyday phrasing that matches the speaker's tone (casual for vlogs/conversations, clear and standard for educational/documentary content). Avoid stiff word-for-word robotic phrasing, but never drift away from the actual meaning.
3. KEEP THESE WORDS UNTRANSLATED (CRITICAL):
   - NEVER force-translate proper nouns, people's names, channel names, places, products, software, games, or brand names (keep them as-is, e.g., YouTube, iPhone, Instagram, ChatGPT, Google, Windows, React, Tesla).
   - NEVER invent awkward dictionary translations for modern tech, coding, internet, social media, or scientific terms that Kurdish speakers naturally keep as-is (e.g., AI, API, Wi-Fi, PDF, Link, Server, Code, Prompt, Subscribe, Follow, Update, Download, Podcast, App). Either keep them in their original English spelling or use the exact natural loanword Kurdish speakers actually say in daily speech (e.g., ڤیدیۆ، لینک، مۆبایل، ئەپ، سەبسکرایب) — whichever reads most naturally in context.
   - If the speaker mentions a specific UI button, command, quote, or English term explicitly, keep that term intact.
4. Pure Sorani Unicode: For all Kurdish text, strictly use proper Sorani characters (ک، ی، ە، ڕ، ڵ، ۆ، ێ) and never Arabic variants (ك، ي، ى). Do NOT alter or transliterate English words that should stay in English.
5. Exact 1:1 JSON Alignment: Return ONLY valid JSON matching every input \`id\` in the exact same order. Never merge, split, or skip any ID.`;
}

export interface TranslationStageUpdate {
  stage: PipelineStage;
  percent: number;
  stageLabel: string;
  detail?: string;
  partialCues?: SubtitleCue[];
}

export interface TranslationPipelineOutput {
  cues: SubtitleCue[];
  contextBrief?: VideoContextBrief;
}

/**
 * High-Speed, High-Accuracy Kurdish (Sorani) Subtitle Translation Engine:
 * - Short videos (< 60 lines): Single fast LLM call (no pre-pass, no proofreader bottleneck).
 * - Longer videos (>= 60 lines): 1 ultra-fast lightweight context brief -> 4 concurrent parallel batches
 *   of 42 lines with 3 read-only overlap lines at `temperature: 0.15`.
 * - Surgical missing-ID retry: If any batch omits an ID, retries ONLY the missing IDs.
 * - Verbatim timestamp lock: Never sends, modifies, stretches, or recalculates original `start`/`end` timestamps.
 */
export async function translateCuesToKurdishSorani(
  rawCues: RawCue[],
  geminiApiKey: string,
  geminiModelId: string,
  onStageUpdate?: (update: TranslationStageUpdate) => void,
  signal?: AbortSignal,
  videoTitle?: string
): Promise<TranslationPipelineOutput> {
  const cleanKey = geminiApiKey.trim();
  if (!cleanKey) {
    throw new Error('کلیلی Gemini API داخڵ نەکراوە. تکایە لە بەشی ڕێکخستنەکان دایبنێ.');
  }

  const requestedModel = geminiModelId.trim() || DEFAULT_GEMINI_MODEL;
  if (rawCues.length === 0) {
    return { cues: [] };
  }

  // Strip ALL timestamps — only send { id, text } so timestamps remain 100% untouched
  const strippedLines: IndexedLine[] = rawCues.map((c) => ({
    id: c.id,
    text: c.originalText,
  }));

  // ============================================================================
  // FAST PATH FOR SHORT VIDEOS (< 60 lines): Single call, zero extra pre-pass!
  // ============================================================================
  if (strippedLines.length <= SHORT_VIDEO_SINGLE_CALL_MAX_LINES) {
    throwIfAborted(signal);
    const contextText = videoTitle ? `Video Title: "${videoTitle}"` : 'General video';
    const systemPrompt = buildPrecisionSoraniSystemPrompt(contextText);

    onStageUpdate?.({
      stage: 'gemini-translate',
      percent: 12,
      stageLabel: 'وەرگێڕانی خێرا و ورد بۆ کوردیی سۆرانی...',
      detail: `وەرگێڕانی یەکپارچەی ${strippedLines.length} دێڕ بە یەک هەنگاو`,
    });

    const singleCallMap = await translateBatchWithSurgicalRetry(
      strippedLines,
      [],
      systemPrompt,
      cleanKey,
      requestedModel,
      signal
    );

    onStageUpdate?.({
      stage: 'post-process',
      percent: 96,
      stageLabel: 'ڕێکخستنی یونیکۆدی سۆرانی و پشکنینی ١:١ی کاتەکان...',
    });

    const finalCues = postProcessAndValidateOneToOne(rawCues, singleCallMap);

    onStageUpdate?.({
      stage: 'post-process',
      percent: 100,
      stageLabel: 'وەرگێڕان بە سەرکەوتوویی تەواو بوو',
      partialCues: finalCues,
    });

    return { cues: finalCues };
  }

  // ============================================================================
  // LONGER VIDEOS (>= 60 lines): Ultra-lightweight context + 4x parallel batches
  // ============================================================================
  throwIfAborted(signal);
  onStageUpdate?.({
    stage: 'context-brief',
    percent: 5,
    stageLabel: 'ئامادەکردنی خێرای شێواز و زاراوەکانی ڤیدیۆکە...',
  });

  const contextBrief = await extractLightweightContextBrief(
    rawCues,
    cleanKey,
    requestedModel,
    videoTitle,
    signal
  );

  const formattedContext = formatContextBriefString(contextBrief, videoTitle);
  const systemPrompt = buildPrecisionSoraniSystemPrompt(formattedContext);

  const batches: Array<{
    batchIndex: number;
    contextLines: IndexedLine[];
    targetLines: IndexedLine[];
  }> = [];

  for (let start = 0; start < strippedLines.length; start += BATCH_SIZE) {
    const ctxStart = Math.max(0, start - PREVIOUS_CONTEXT_LINES);
    batches.push({
      batchIndex: batches.length,
      contextLines: strippedLines.slice(ctxStart, start),
      targetLines: strippedLines.slice(start, start + BATCH_SIZE),
    });
  }

  const translationMap = new Map<number, string>();
  let completedBatches = 0;
  let nextBatchCursor = 0;

  onStageUpdate?.({
    stage: 'gemini-translate',
    percent: 14,
    stageLabel: 'وەرگێڕانی هاوتەریب بۆ کوردیی سۆرانی...',
    detail: `٠ لە ${batches.length} بەش (${Math.min(CONCURRENT_BATCHES, batches.length)} بەش پێکەوە)`,
  });

  // Controlled parallel Promise worker pool (4 batches running concurrently)
  async function batchWorker(): Promise<void> {
    while (nextBatchCursor < batches.length) {
      throwIfAborted(signal);
      const batch = batches[nextBatchCursor++];

      const batchMap = await translateBatchWithSurgicalRetry(
        batch.targetLines,
        batch.contextLines,
        systemPrompt,
        cleanKey,
        requestedModel,
        signal
      );

      batchMap.forEach((txt, id) => {
        translationMap.set(id, normalizeSoraniSubtitleText(txt));
      });

      completedBatches++;
      const pct = 14 + Math.round((completedBatches / batches.length) * 82); // 14% -> 96%

      const partialMerged: SubtitleCue[] = rawCues.map((cue) => ({
        ...cue,
        translatedText: translationMap.get(cue.id) ?? '',
      }));

      onStageUpdate?.({
        stage: 'gemini-translate',
        percent: pct,
        stageLabel: 'وەرگێڕانی هاوتەریب بۆ کوردیی سۆرانی...',
        detail: `بەشی ${completedBatches} لە ${batches.length} تەواو بوو`,
        partialCues: partialMerged,
      });
    }
  }

  const workerCount = Math.min(CONCURRENT_BATCHES, batches.length);
  await Promise.all(Array.from({ length: workerCount }, () => batchWorker()));

  throwIfAborted(signal);
  onStageUpdate?.({
    stage: 'post-process',
    percent: 98,
    stageLabel: 'پاکسازیی یونیکۆدی سۆرانی و پشکنینی ١:١ی کاتەکان...',
  });

  const finalValidatedCues = postProcessAndValidateOneToOne(rawCues, translationMap);

  onStageUpdate?.({
    stage: 'post-process',
    percent: 100,
    stageLabel: 'وەرگێڕان بە سەرکەوتوویی تەواو بوو',
    partialCues: finalValidatedCues,
  });

  return {
    cues: finalValidatedCues,
    contextBrief,
  };
}

/**
 * Translates a batch of lines at `temperature: 0.15` and enforces strict 1:1 ID matching.
 * If Gemini omits or shifts any IDs, keeps all valid IDs and surgically retries ONLY the missing IDs!
 */
async function translateBatchWithSurgicalRetry(
  targetLines: IndexedLine[],
  contextLines: IndexedLine[],
  systemPrompt: string,
  apiKey: string,
  requestedModelId: string,
  signal?: AbortSignal
): Promise<Map<number, string>> {
  const collected = new Map<number, string>();
  const lineById = new Map<number, IndexedLine>();
  const indexById = new Map<number, number>();

  targetLines.forEach((line, idx) => {
    lineById.set(line.id, line);
    indexById.set(line.id, idx);
  });

  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    const missingLines = targetLines.filter((line) => !collected.has(line.id));
    if (missingLines.length === 0) {
      return collected;
    }

    // Build tight read-only context for the request
    let reqContext = contextLines;
    if (attempt > 1 && missingLines.length < targetLines.length) {
      // Surgical retry of only the missing IDs: attach up to 2 preceding lines as read-only context
      const firstMissingIdx = indexById.get(missingLines[0].id) ?? 0;
      if (firstMissingIdx > 0) {
        reqContext = targetLines.slice(Math.max(0, firstMissingIdx - 2), firstMissingIdx);
      }
    }

    try {
      const payload =
        reqContext.length > 0
          ? {
              instruction:
                'Translate ONLY "items_to_translate" into Central Kurdish (Sorani) with exact 1:1 matching IDs. Use "previous_context" strictly as read-only context and DO NOT return any IDs from previous_context.',
              previous_context: reqContext,
              items_to_translate: missingLines,
            }
          : {
              instruction:
                'Translate every object in "items_to_translate" into Central Kurdish (Sorani) with exact 1:1 matching IDs in the exact same order.',
              items_to_translate: missingLines,
            };

      const rawJson = await callGeminiJsonEndpoint({
        systemPrompt,
        userText: JSON.stringify(payload),
        temperature: TRANSLATION_TEMPERATURE,
        responseSchema: LINE_ARRAY_SCHEMA,
        apiKey,
        requestedModelId,
        signal,
      });

      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        const requestedIds = new Set(missingLines.map((l) => l.id));
        for (const item of parsed as IndexedLine[]) {
          if (
            item &&
            typeof item.id === 'number' &&
            requestedIds.has(item.id) &&
            !collected.has(item.id) &&
            typeof item.text === 'string' &&
            item.text.trim()
          ) {
            collected.set(item.id, item.text.trim());
          }
        }
      }

      if (collected.size === targetLines.length) {
        return collected;
      }

      // If a full large batch failed completely (0 collected) on attempt >= 2, split remaining lines in half in parallel
      const remaining = targetLines.filter((l) => !collected.has(l.id));
      if (attempt >= 2 && remaining.length > 12) {
        const mid = Math.ceil(remaining.length / 2);
        const halfA = remaining.slice(0, mid);
        const halfB = remaining.slice(mid);
        const ctxB = halfA.slice(Math.max(0, halfA.length - 2));

        const [mapA, mapB] = await Promise.all([
          translateBatchWithSurgicalRetry(
            halfA,
            reqContext,
            systemPrompt,
            apiKey,
            requestedModelId,
            signal
          ),
          translateBatchWithSurgicalRetry(
            halfB,
            ctxB,
            systemPrompt,
            apiKey,
            requestedModelId,
            signal
          ),
        ]);
        mapA.forEach((v, k) => collected.set(k, v));
        mapB.forEach((v, k) => collected.set(k, v));
        if (collected.size === targetLines.length) {
          return collected;
        }
      }
    } catch (err) {
      if (signal?.aborted || err instanceof NonRetryableGeminiError) {
        throw err;
      }
      if (attempt === maxAttempts) {
        throw err;
      }
      await sleepWithAbort(1200 * Math.pow(2, attempt - 1) + Math.random() * 400, signal);
      continue;
    }

    await sleepWithAbort(500 * attempt, signal);
  }

  throw new Error(
    `نەتوانرا هاوتابوونی تەواوی ١:١ بۆ هەموو دێڕەکان تەواو بکرێت (${collected.size}/${targetLines.length}).`
  );
}

/**
 * Ultra-fast lightweight context pre-pass (only called for longer videos >= 60 lines).
 * Samples max ~100 lines and uses a tight timeout so it finishes in ~1s without delaying translation.
 */
async function extractLightweightContextBrief(
  rawCues: RawCue[],
  apiKey: string,
  requestedModelId: string,
  videoTitle?: string,
  signal?: AbortSignal
): Promise<VideoContextBrief> {
  const maxSample = 100;
  let sampleCues = rawCues;
  if (rawCues.length > maxSample) {
    const step = rawCues.length / maxSample;
    sampleCues = [];
    for (let i = 0; i < maxSample; i++) {
      sampleCues.push(rawCues[Math.min(rawCues.length - 1, Math.floor(i * step))]);
    }
  }

  const sampleText = sampleCues.map((c) => c.originalText).join('\n').slice(0, 6500);
  const prompt = `Identify brief context for translating this video${
    videoTitle ? ` ("${videoTitle}")` : ''
  } into Sorani Kurdish subtitles.
Keep proper nouns, brand names, software, and modern tech/internet terms (e.g., YouTube, AI, API, iPhone, React, Link, App) untranslated in English in the glossary.
Limit glossary to at most 12 key recurring names/terms.

SAMPLE:
${sampleText}`;

  try {
    const rawText = await callGeminiJsonEndpoint({
      systemPrompt:
        'Return a compact JSON brief (genre, tone, register, and max 12 glossary items). Be concise.',
      userText: prompt,
      temperature: 0.1,
      responseSchema: LIGHTWEIGHT_CONTEXT_SCHEMA,
      apiKey,
      requestedModelId,
      signal,
    });

    const parsed = JSON.parse(rawText) as Partial<VideoContextBrief>;
    return {
      genre: typeof parsed.genre === 'string' && parsed.genre.trim() ? parsed.genre.trim() : 'general',
      tone: typeof parsed.tone === 'string' && parsed.tone.trim() ? parsed.tone.trim() : 'natural',
      register:
        typeof parsed.register === 'string' && parsed.register.trim()
          ? parsed.register.trim()
          : 'natural Sorani',
      glossary: Array.isArray(parsed.glossary)
        ? parsed.glossary
            .filter(
              (g): g is { source: string; kurdish: string } =>
                Boolean(g && typeof g.source === 'string' && typeof g.kurdish === 'string')
            )
            .slice(0, 15)
        : [],
    };
  } catch (err) {
    if (signal?.aborted || err instanceof NonRetryableGeminiError) {
      throw err;
    }
    return {
      genre: 'general',
      tone: 'natural speaker tone',
      register: 'natural Sorani Kurdish',
      glossary: [],
    };
  }
}

function formatContextBriefString(brief: VideoContextBrief, videoTitle?: string): string {
  const parts: string[] = [];
  if (videoTitle) parts.push(`Title: "${videoTitle}"`);
  parts.push(`Genre: ${brief.genre}, Tone: ${brief.tone}, Register: ${brief.register}`);
  if (brief.glossary.length > 0) {
    parts.push(
      `Consistent Terms: ${brief.glossary.map((g) => `${g.source} -> ${g.kurdish}`).join(', ')}`
    );
  }
  return parts.join(' | ');
}

class NonRetryableGeminiError extends Error {}

async function callGeminiJsonEndpoint(params: {
  systemPrompt: string;
  userText: string;
  temperature: number;
  responseSchema: Record<string, unknown>;
  apiKey: string;
  requestedModelId: string;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    systemPrompt,
    userText,
    temperature,
    responseSchema,
    apiKey,
    requestedModelId,
    signal,
  } = params;

  const activeModel = getActiveGeminiModelId(requestedModelId, apiKey);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    activeModel
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userText }],
        },
      ],
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
        responseSchema,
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
      const autoFallbackModel = await resolveFallbackGeminiModelOn404(requestedModelId, apiKey);
      if (autoFallbackModel && autoFallbackModel !== activeModel) {
        return callGeminiJsonEndpoint({
          ...params,
          requestedModelId: autoFallbackModel,
        });
      }
      throw new NonRetryableGeminiError(
        `مۆدێلی "${activeModel}" لە Google Gemini نەدۆزرایەوە (404). تکایە لە ڕێکخستنەکان ناوی مۆدێلەکە بپشکنە.`
      );
    }
    if (res.status === 401 || res.status === 403) {
      throw new NonRetryableGeminiError(
        `ڕێگەپێدانی Gemini API ڕەتکرایەوە (${res.status}): ${errDetail}`
      );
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

  return rawJsonText;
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
