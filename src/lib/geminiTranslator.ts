import type {
  PipelineStage,
  RawCue,
  SubtitleCue,
  VideoContextBrief,
} from '../types';
import { resolveFallbackGeminiModelOn404 } from './geminiModelResolver';
import {
  normalizeSoraniSubtitleText,
  postProcessAndValidateOneToOne,
} from './soraniPostProcessor';
import { DEFAULT_GEMINI_MODEL } from './storage';

interface IndexedLine {
  id: number;
  text: string;
}

interface ProofreadInputLine {
  id: number;
  original: string;
  kurdish: string;
}

const TRANSCREATE_BATCH_SIZE = 32; // 25–40 items per batch
const PROOFREAD_BATCH_SIZE = 38;   // Fast proofreader batch size
const CONCURRENT_BATCHES = 3;
const CONTEXT_OVERLAP_LINES = 4;   // 3–5 lines of previous batch as read-only context

const CONTEXT_BRIEF_SCHEMA = {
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
 * Builds the exact Stage 2 Transcreation System Prompt required by specification,
 * injecting the Stage 1 {{CONTEXT_BRIEF}} and {{GLOSSARY}}.
 */
function buildTranscreationSystemPrompt(brief: VideoContextBrief): string {
  const contextSummary = `${brief.genre} | Tone: ${brief.tone} | Register: ${brief.register}`;
  const glossarySummary =
    brief.glossary.length > 0
      ? brief.glossary.map((g) => `${g.source} = ${g.kurdish}`).join(', ')
      : 'Keep proper nouns, brand names, and technical terms consistent.';

  return `You are an elite Kurdish (Sorani) audiovisual subtitle translator and cultural adaptor.
Your goal is NOT literal translation; your goal is TRANSCREATION—capturing the exact emotion, tone, humor, sarcasm, and soul of the speaker as if they originally spoke natural Sorani Kurdish.

Context of this video: ${contextSummary}
Glossary (keep consistent): ${glossarySummary}

STRICT RULES:
1. Natural Kurdish Flow: Always follow natural Sorani syntax (SOV) and idioms. Never translate idioms literally; replace them with the closest natural Kurdish equivalent.
2. Match the Register:
   - Casual/Vlog/Street talk: Use natural everyday spoken Sorani.
   - Formal/Documentary/News: Use eloquent, standard Sorani.
3. Subtitle Readability: Keep lines concise (aim for max 42 characters per line) without losing the emotional impact.
4. Pure Sorani Unicode: Strictly use proper Sorani characters (ک، ی، ە، ڕ، ڵ، ۆ، ێ). Never use Arabic letters (ك، ي، ى).
5. Strict Structure: Return ONLY valid JSON matching the exact input IDs. Never merge, split, or skip IDs.`;
}

function buildProofreaderSystemPrompt(brief: VideoContextBrief): string {
  const contextSummary = `${brief.genre} | Tone: ${brief.tone} | Register: ${brief.register}`;
  const glossarySummary =
    brief.glossary.length > 0
      ? brief.glossary.map((g) => `${g.source} = ${g.kurdish}`).join(', ')
      : 'Standard consistent terminology';

  return `You are a senior native Central Kurdish (Sorani - کوردیی سۆرانی) subtitle editor and proofreader.
Compare each item's "original" text against its draft "kurdish" transcreation and return the polished final Kurdish Sorani line for every exact "id".

Video Context: ${contextSummary}
Glossary (enforce strictly): ${glossarySummary}

PROOFREADING CHECKLIST:
1. Eliminate Literalism: Rewrite any sentence that sounds robotic, stiff, or literally translated word-for-word from English, Arabic, Persian, or Turkish into idiomatic, natural Sorani Kurdish (SOV flow) capturing the speaker's true emotion, humor, or sarcasm.
2. Fix Sorani Grammar: Correct attached pronouns (-م، -ت، -ی، -مان، -تان، -یان), ergative past-tense constructions, izafe markers (-ی / -ە), and verb tenses so every sentence sounds effortlessly native.
3. Foreign Words Check: Ensure no unintended untranslated foreign filler words remain (only preserve intentional brand names, proper nouns, software/technical terms, URLs, or glossary-specified terms).
4. Concise Readability & Pure Sorani Unicode: Aim for max ~42 characters per line. Strictly use pure Sorani Unicode characters (ک، ی، ە، ڕ، ڵ، ۆ، ێ) — NEVER Arabic (ك، ي، ى، ة).
5. Strict 1-to-1 Structure: Return ONLY a JSON array [{ "id": number, "text": string }] matching every input "id" 1:1. Never merge, split, or skip IDs.`;
}

export interface TranscreationStageUpdate {
  stage: PipelineStage;
  percent: number; // 0..100 within the translation pipeline
  stageLabel: string;
  detail?: string;
  partialCues?: SubtitleCue[];
}

export interface TranscreationResult {
  cues: SubtitleCue[];
  contextBrief: VideoContextBrief;
}

/**
 * 4-Stage High-Accuracy Kurdish (Sorani) "Transcreation" Subtitle Engine:
 * - Stage 1: Context & Tone Extraction (genre, tone, register, glossary)
 * - Stage 2: Batched Transcreation (25–40 lines/batch, 4-line read-only overlap, temp 0.3)
 * - Stage 3: AI Proofreader Pass (temp 0.1 comparing original vs draft Kurdish)
 * - Stage 4: Deterministic Code-Level Post-Processing (pure Sorani Unicode, \u200F RLM, 1:1 timestamp validation)
 */
export async function translateCuesToKurdishSorani(
  rawCues: RawCue[],
  geminiApiKey: string,
  geminiModelId: string,
  onStageUpdate?: (update: TranscreationStageUpdate) => void,
  signal?: AbortSignal,
  videoTitle?: string
): Promise<TranscreationResult> {
  const cleanKey = geminiApiKey.trim();
  if (!cleanKey) {
    throw new Error('کلیلی Gemini API داخڵ نەکراوە. تکایە لە بەشی ڕێکخستنەکان دایبنێ.');
  }

  const modelId = geminiModelId.trim() || DEFAULT_GEMINI_MODEL;
  if (rawCues.length === 0) {
    return {
      cues: [],
      contextBrief: {
        genre: 'general',
        tone: 'natural',
        register: 'everyday spoken Sorani',
        glossary: [],
      },
    };
  }

  // ============================================================================
  // STAGE 1 — Context & Tone Extraction
  // ============================================================================
  throwIfAborted(signal);
  onStageUpdate?.({
    stage: 'context-brief',
    percent: 4,
    stageLabel: 'قۆناغی ١/٤: شیکردنەوەی شێواز، هەست و فەرهەنگی ڤیدیۆکە...',
    detail: 'دەستنیشانکردنی جۆری ڤیدیۆ، تۆنی قسەکەر و زاراوە دووبارەبووەکان',
  });

  const contextBrief = await extractVideoContextBrief(
    rawCues,
    cleanKey,
    modelId,
    videoTitle,
    signal
  );

  onStageUpdate?.({
    stage: 'context-brief',
    percent: 14,
    stageLabel: 'قۆناغی ١/٤: ناسنامەی زمانەوانی و تۆنی ڤیدیۆکە ئامادە کرا',
    detail: `${contextBrief.genre} • ${contextBrief.tone} (${contextBrief.glossary.length} زاراوەی تایبەت)`,
  });

  // ============================================================================
  // STAGE 2 — Batched Transcreation with Overlap (25–40 lines, 4-line overlap, temp 0.3)
  // ============================================================================
  const strippedLines: IndexedLine[] = rawCues.map((c) => ({
    id: c.id,
    text: c.originalText,
  }));

  const stage2Batches: Array<{
    contextLines: IndexedLine[];
    targetLines: IndexedLine[];
  }> = [];

  for (let start = 0; start < strippedLines.length; start += TRANSCREATE_BATCH_SIZE) {
    const contextStart = Math.max(0, start - CONTEXT_OVERLAP_LINES);
    stage2Batches.push({
      contextLines: strippedLines.slice(contextStart, start),
      targetLines: strippedLines.slice(start, start + TRANSCREATE_BATCH_SIZE),
    });
  }

  const stage2SystemPrompt = buildTranscreationSystemPrompt(contextBrief);
  const draftMap = new Map<number, string>();
  let stage2Done = 0;
  let stage2Cursor = 0;

  onStageUpdate?.({
    stage: 'transcreate',
    percent: 16,
    stageLabel: 'قۆناغی ٢/٤: داڕشتنەوەی زیندووی کوردیی سۆرانی (Transcreation)...',
    detail: `٠ لە ${stage2Batches.length} بەش`,
  });

  async function stage2Worker(): Promise<void> {
    while (stage2Cursor < stage2Batches.length) {
      throwIfAborted(signal);
      const batch = stage2Batches[stage2Cursor++];

      const batchMap = await transcreateBatchWithValidation(
        batch.targetLines,
        batch.contextLines,
        stage2SystemPrompt,
        cleanKey,
        modelId,
        signal
      );

      batchMap.forEach((txt, id) => {
        draftMap.set(id, normalizeSoraniSubtitleText(txt));
      });

      stage2Done++;
      const stage2Pct = 16 + Math.round((stage2Done / stage2Batches.length) * 48); // 16% -> 64%

      const partialMerged: SubtitleCue[] = rawCues.map((cue) => ({
        ...cue,
        translatedText: draftMap.get(cue.id) ?? '',
      }));

      onStageUpdate?.({
        stage: 'transcreate',
        percent: stage2Pct,
        stageLabel: 'قۆناغی ٢/٤: داڕشتنەوەی زیندووی کوردیی سۆرانی (Transcreation)...',
        detail: `بەشی ${stage2Done} لە ${stage2Batches.length} تەواو بوو`,
        partialCues: partialMerged,
      });
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENT_BATCHES, stage2Batches.length) }, () =>
      stage2Worker()
    )
  );

  // ============================================================================
  // STAGE 3 — AI Proofreader Pass (temp 0.1 comparing original vs draft Kurdish)
  // ============================================================================
  throwIfAborted(signal);
  const proofreadInputs: ProofreadInputLine[] = rawCues.map((c) => ({
    id: c.id,
    original: c.originalText,
    kurdish: draftMap.get(c.id) || '',
  }));

  const stage3Batches: ProofreadInputLine[][] = [];
  for (let start = 0; start < proofreadInputs.length; start += PROOFREAD_BATCH_SIZE) {
    stage3Batches.push(proofreadInputs.slice(start, start + PROOFREAD_BATCH_SIZE));
  }

  const stage3SystemPrompt = buildProofreaderSystemPrompt(contextBrief);
  const polishedMap = new Map<number, string>(draftMap);
  let stage3Done = 0;
  let stage3Cursor = 0;

  onStageUpdate?.({
    stage: 'proofread',
    percent: 66,
    stageLabel: 'قۆناغی ٣/٤: پێداچوونەوەی ڕێزمان و ڕەوانبێژیی سۆرانی (AI Proofreader)...',
    detail: `٠ لە ${stage3Batches.length} بەش`,
  });

  async function stage3Worker(): Promise<void> {
    while (stage3Cursor < stage3Batches.length) {
      throwIfAborted(signal);
      const batch = stage3Batches[stage3Cursor++];

      const batchPolished = await proofreadBatchWithValidation(
        batch,
        stage3SystemPrompt,
        cleanKey,
        modelId,
        signal
      );

      batchPolished.forEach((txt, id) => {
        polishedMap.set(id, normalizeSoraniSubtitleText(txt));
      });

      stage3Done++;
      const stage3Pct = 66 + Math.round((stage3Done / stage3Batches.length) * 28); // 66% -> 94%

      const partialPolished: SubtitleCue[] = rawCues.map((cue) => ({
        ...cue,
        translatedText: polishedMap.get(cue.id) ?? '',
      }));

      onStageUpdate?.({
        stage: 'proofread',
        percent: stage3Pct,
        stageLabel: 'قۆناغی ٣/٤: پێداچوونەوەی ڕێزمان و ڕەوانبێژیی سۆرانی (AI Proofreader)...',
        detail: `وردبینیی بەشی ${stage3Done} لە ${stage3Batches.length}`,
        partialCues: partialPolished,
      });
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENT_BATCHES, stage3Batches.length) }, () =>
      stage3Worker()
    )
  );

  // ============================================================================
  // STAGE 4 — Deterministic Code-Level Post-Processing & 1:1 Validation
  // ============================================================================
  throwIfAborted(signal);
  onStageUpdate?.({
    stage: 'post-process',
    percent: 97,
    stageLabel: 'قۆناغی ٤/٤: پاکسازیی یونیکۆدی سۆرانی و پشکنینی ١-بۆ-١ی کاتەکان...',
  });

  const finalValidatedCues = postProcessAndValidateOneToOne(rawCues, polishedMap);

  onStageUpdate?.({
    stage: 'post-process',
    percent: 100,
    stageLabel: 'قۆناغی ٤/٤: سەرجەم دێڕەکان بە وردیی ١٠٠٪ پەسەند کران',
    partialCues: finalValidatedCues,
  });

  return {
    cues: finalValidatedCues,
    contextBrief,
  };
}

/**
 * Stage 1 implementation: Analyzes transcript sample + title to produce `contextBrief`.
 */
async function extractVideoContextBrief(
  rawCues: RawCue[],
  apiKey: string,
  modelId: string,
  videoTitle?: string,
  signal?: AbortSignal
): Promise<VideoContextBrief> {
  // Sample evenly up to 320 lines if the video is feature-length, or pass entire transcript if <= 320 lines
  let sampleCues = rawCues;
  if (rawCues.length > 320) {
    const step = rawCues.length / 320;
    sampleCues = [];
    for (let i = 0; i < 320; i++) {
      sampleCues.push(rawCues[Math.min(rawCues.length - 1, Math.floor(i * step))]);
    }
  }

  const transcriptPreview = sampleCues.map((c) => c.originalText).join('\n');

  const prompt = `Analyze this video transcript${
    videoTitle ? ` (Title: "${videoTitle}")` : ''
  } before it is transcreated into Central Kurdish (Sorani).

Extract a concise JSON contextBrief containing:
- "genre": specific genre (e.g., "vlog", "comedy", "documentary", "tech review", "drama", "podcast", "music / song lyrics", "news", "educational")
- "tone": emotional & delivery tone (e.g., "casual & witty", "sarcastic & playful", "emotional & poetic", "formal & authoritative", "energetic & conversational")
- "register": target Kurdish Sorani register — specify clearly whether to use "everyday spoken Sorani (زمانی قسەکردنی ڕۆژانەی سۆرانی)" or "eloquent standard Sorani (کوردیی سۆرانیی ستاندارد و ڕەوان)"
- "glossary": up to 25 recurring proper nouns, character/speaker names, technical/brand terms, or recurring catchphrases with their exact consistent representation in Sorani subtitles (keep global tech/brand terms like iPhone, React, API, YouTube, AI in Latin script; give consistent Kurdish Sorani spellings or idiomatic equivalents for recurring names/phrases).

TRANSCRIPT:
${transcriptPreview}`;

  try {
    const rawText = await callGeminiJsonEndpoint({
      systemPrompt:
        'You are an audiovisual linguistic analyst preparing a context brief and glossary for a Sorani Kurdish subtitle transcreation pipeline.',
      userText: prompt,
      temperature: 0.2,
      responseSchema: CONTEXT_BRIEF_SCHEMA,
      apiKey,
      modelId,
      signal,
    });

    const parsed = JSON.parse(rawText) as Partial<VideoContextBrief>;
    return {
      genre: typeof parsed.genre === 'string' && parsed.genre.trim() ? parsed.genre.trim() : 'general video',
      tone: typeof parsed.tone === 'string' && parsed.tone.trim() ? parsed.tone.trim() : 'natural & engaging',
      register:
        typeof parsed.register === 'string' && parsed.register.trim()
          ? parsed.register.trim()
          : 'natural everyday spoken Sorani',
      glossary: Array.isArray(parsed.glossary)
        ? parsed.glossary
            .filter(
              (g): g is { source: string; kurdish: string } =>
                Boolean(g && typeof g.source === 'string' && typeof g.kurdish === 'string')
            )
            .slice(0, 30)
        : [],
    };
  } catch (err) {
    if (signal?.aborted || err instanceof NonRetryableGeminiError) {
      throw err;
    }
    // Graceful default brief on transient network hiccup so pipeline remains resilient
    return {
      genre: 'general audiovisual',
      tone: 'natural, expressive',
      register: 'natural idiomatic Sorani Kurdish matching speaker tone',
      glossary: [],
    };
  }
}

/**
 * Stage 2 batch worker with strict 1:1 ID validation & recursive half-split fallback.
 */
async function transcreateBatchWithValidation(
  targetLines: IndexedLine[],
  contextLines: IndexedLine[],
  systemPrompt: string,
  apiKey: string,
  modelId: string,
  signal?: AbortSignal
): Promise<Map<number, string>> {
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    try {
      const payload =
        contextLines.length > 0
          ? {
              instruction:
                'Transcreate ONLY "items_to_transcreate" into natural Central Kurdish (Sorani). Use "previous_context" strictly as read-only continuity context—DO NOT return any IDs from previous_context.',
              previous_context: contextLines,
              items_to_transcreate: targetLines,
            }
          : {
              instruction:
                'Transcreate every item in "items_to_transcreate" into natural Central Kurdish (Sorani) with exact 1:1 matching IDs.',
              items_to_transcreate: targetLines,
            };

      const rawJson = await callGeminiJsonEndpoint({
        systemPrompt,
        userText: JSON.stringify(payload),
        temperature: 0.3, // Exact Stage 2 temperature required by spec
        responseSchema: LINE_ARRAY_SCHEMA,
        apiKey,
        modelId,
        signal,
      });

      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        const validated = validateStrictOneToOneIds(targetLines, parsed as IndexedLine[]);
        if (validated) {
          return validated;
        }
      }

      if (attempt >= 2 && targetLines.length > 8) {
        const mid = Math.ceil(targetLines.length / 2);
        const firstHalf = targetLines.slice(0, mid);
        const secondHalf = targetLines.slice(mid);
        const secondContext = firstHalf.slice(
          Math.max(0, firstHalf.length - CONTEXT_OVERLAP_LINES)
        );

        const [mapA, mapB] = await Promise.all([
          transcreateBatchWithValidation(
            firstHalf,
            contextLines,
            systemPrompt,
            apiKey,
            modelId,
            signal
          ),
          transcreateBatchWithValidation(
            secondHalf,
            secondContext,
            systemPrompt,
            apiKey,
            modelId,
            signal
          ),
        ]);
        const merged = new Map<number, string>(mapA);
        mapB.forEach((v, k) => merged.set(k, v));
        return merged;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof NonRetryableGeminiError || attempt === maxAttempts) {
        throw err;
      }
      await sleepWithAbort(1500 * Math.pow(2, attempt - 1) + Math.random() * 500, signal);
      continue;
    }

    await sleepWithAbort(900 * attempt, signal);
  }

  throw new Error('پشتڕاستکردنەوەی هاوتابوونی ١-بۆ-١ لە قۆناغی داڕشتنەوەدا سەرکەوتوو نەبوو.');
}

/**
 * Stage 3 AI Proofreader batch worker (temperature: 0.1) with strict 1:1 ID validation.
 */
async function proofreadBatchWithValidation(
  batch: ProofreadInputLine[],
  systemPrompt: string,
  apiKey: string,
  modelId: string,
  signal?: AbortSignal
): Promise<Map<number, string>> {
  const expectedAsIndexed: IndexedLine[] = batch.map((b) => ({
    id: b.id,
    text: b.kurdish,
  }));
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    throwIfAborted(signal);

    try {
      const rawJson = await callGeminiJsonEndpoint({
        systemPrompt,
        userText: JSON.stringify({
          instruction:
            'Proofread and polish each Kurdish Sorani subtitle against its original line. Return ONLY [{ "id": number, "text": string }] matching every input ID 1:1.',
          items_to_proofread: batch,
        }),
        temperature: 0.1, // Exact Stage 3 temperature required by spec
        responseSchema: LINE_ARRAY_SCHEMA,
        apiKey,
        modelId,
        signal,
      });

      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        const validated = validateStrictOneToOneIds(
          expectedAsIndexed,
          parsed as IndexedLine[]
        );
        if (validated) {
          return validated;
        }
      }

      if (attempt >= 2 && batch.length > 10) {
        const mid = Math.ceil(batch.length / 2);
        const [mapA, mapB] = await Promise.all([
          proofreadBatchWithValidation(
            batch.slice(0, mid),
            systemPrompt,
            apiKey,
            modelId,
            signal
          ),
          proofreadBatchWithValidation(
            batch.slice(mid),
            systemPrompt,
            apiKey,
            modelId,
            signal
          ),
        ]);
        const combined = new Map<number, string>(mapA);
        mapB.forEach((v, k) => combined.set(k, v));
        return combined;
      }
    } catch (err) {
      if (signal?.aborted || err instanceof NonRetryableGeminiError) {
        throw err;
      }
      if (attempt === maxAttempts) {
        // Fallback safely to validated Stage 2 transcreation draft rather than losing the translation on transient 429/5xx
        const fallback = new Map<number, string>();
        for (const item of batch) {
          fallback.set(item.id, item.kurdish);
        }
        return fallback;
      }
      await sleepWithAbort(1400 * Math.pow(2, attempt - 1) + Math.random() * 400, signal);
      continue;
    }

    await sleepWithAbort(800 * attempt, signal);
  }

  const fallback = new Map<number, string>();
  for (const item of batch) {
    fallback.set(item.id, item.kurdish);
  }
  return fallback;
}

class NonRetryableGeminiError extends Error {}

async function callGeminiJsonEndpoint(params: {
  systemPrompt: string;
  userText: string;
  temperature: number;
  responseSchema: Record<string, unknown>;
  apiKey: string;
  modelId: string;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    systemPrompt,
    userText,
    temperature,
    responseSchema,
    apiKey,
    modelId,
    signal,
  } = params;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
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
      const autoFallbackModel = await resolveFallbackGeminiModelOn404(modelId, apiKey);
      if (autoFallbackModel && autoFallbackModel !== modelId) {
        return callGeminiJsonEndpoint({
          ...params,
          modelId: autoFallbackModel,
        });
      }
      throw new NonRetryableGeminiError(
        `مۆدێلی "${modelId}" لە Google Gemini نەدۆزرایەوە (404). تکایە لە ڕێکخستنەکان ناوی مۆدێلەکە بپشکنە.`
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

function validateStrictOneToOneIds(
  expected: IndexedLine[],
  received: IndexedLine[]
): Map<number, string> | null {
  const expectedIds = new Set(expected.map((item) => item.id));
  const resultMap = new Map<number, string>();

  for (const item of received) {
    if (!item || typeof item.id !== 'number' || typeof item.text !== 'string') {
      continue;
    }
    if (!expectedIds.has(item.id)) {
      continue;
    }
    const cleaned = item.text.trim();
    if (!cleaned) {
      return null;
    }
    if (resultMap.has(item.id)) {
      return null;
    }
    resultMap.set(item.id, cleaned);
  }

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
