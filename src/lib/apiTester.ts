import { resolveFallbackGeminiModelOn404 } from './geminiModelResolver';
import { DEFAULT_GEMINI_MODEL } from './storage';

export interface KeyTestResult {
  groqOk: boolean;
  groqMessage: string;
  geminiOk: boolean;
  geminiMessage: string;
}

export async function testApiKeys(
  groqKey: string,
  geminiKey: string,
  geminiModelId: string
): Promise<KeyTestResult> {
  const cleanGroq = groqKey.trim();
  const cleanGemini = geminiKey.trim();
  const cleanModel = geminiModelId.trim() || DEFAULT_GEMINI_MODEL;

  const [groqOutcome, geminiOutcome] = await Promise.all([
    verifyGroqKey(cleanGroq),
    verifyGeminiKey(cleanGemini, cleanModel),
  ]);

  return {
    groqOk: groqOutcome.ok,
    groqMessage: groqOutcome.message,
    geminiOk: geminiOutcome.ok,
    geminiMessage: geminiOutcome.message,
  };
}

async function verifyGroqKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  if (!apiKey) {
    return { ok: false, message: 'کلیلی Groq API بەتاڵە.' };
  }

  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.ok) {
      const data = await res.json();
      const models: Array<{ id?: string }> = Array.isArray(data?.data) ? data.data : [];
      const hasWhisper = models.some((m) => m.id === 'whisper-large-v3-turbo');
      return {
        ok: true,
        message: hasWhisper
          ? 'کلیلی Groq چالاکە و مۆدێلی whisper-large-v3-turbo ئامادەیە.'
          : 'کلیلی Groq بە سەرکەوتوویی پشتڕاستکرایەوە.',
      };
    }

    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: 'کلیلی Groq نادروستە یان ڕەتکرایەوە (401).' };
    }
    return { ok: false, message: `هەڵەی سێرڤەری Groq (کۆدی ${res.status}).` };
  } catch {
    return { ok: false, message: 'پەیوەندیکردن بە Groq سەرکەوتوو نەبوو (ئینتەرنێت بپشکنە).' };
  }
}

async function verifyGeminiKey(
  apiKey: string,
  modelId: string
): Promise<{ ok: boolean; message: string }> {
  if (!apiKey) {
    return { ok: false, message: 'کلیلی Gemini API بەتاڵە.' };
  }

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      modelId
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply OK' }] }],
        generationConfig: { maxOutputTokens: 5 },
      }),
    });

    if (res.ok) {
      return {
        ok: true,
        message: `کلیلی Gemini و مۆدێلی (${modelId}) بە سەرکەوتوویی کار دەکەن.`,
      };
    }

    const errJson = await res.json().catch(() => null);
    const errMsg: string = errJson?.error?.message || '';

    if (res.status === 404) {
      const autoModel = await resolveFallbackGeminiModelOn404(modelId, apiKey);
      if (autoModel && autoModel !== modelId) {
        const retryRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            autoModel
          )}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(10000),
            body: JSON.stringify({
              contents: [{ parts: [{ text: 'Reply OK' }] }],
              generationConfig: { maxOutputTokens: 5 },
            }),
          }
        ).catch(() => null);

        if (retryRes?.ok) {
          return {
            ok: true,
            message: `کلیلی Gemini چالاکە و خۆکارانە بە مۆدێلی بەردەستی (${autoModel}) کار دەکات.`,
          };
        }
      }

      // Check if the API key itself is valid by listing available flash models
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(6000) }
      ).catch(() => null);

      if (listRes?.ok) {
        const listData = await listRes.json().catch(() => null);
        const flashModels: string[] = (Array.isArray(listData?.models) ? listData.models : [])
          .map((m: { name?: string }) => String(m.name || '').replace(/^models\//, ''))
          .filter((name: string) => /gemini.*flash/i.test(name))
          .slice(0, 4);

        const hint =
          flashModels.length > 0
            ? ` مۆدێلە بەردەستەکانی هەژمارەکەت: ${flashModels.join(' , ')}`
            : '';
        return {
          ok: false,
          message: `کلیلەکەت دروستە، بەڵام ناوی مۆدێلی "${modelId}" نەدۆزرایەوە (404).${hint}`,
        };
      }

      return {
        ok: false,
        message: `مۆدێلی "${modelId}" نەدۆزرایەوە (404). تکایە ناوی مۆدێلەکە بپشکنە.`,
      };
    }

    if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(errMsg)) {
      return { ok: false, message: 'کلیلی Gemini API نادروستە.' };
    }

    if (res.status === 429) {
      return {
        ok: true,
        message: `کلیلی Gemini دروستە، بەڵام لە ئێستادا سنووری خێرایی (429 Rate Limit) پڕ بووە.`,
      };
    }

    return {
      ok: false,
      message: `هەڵەی Gemini (${res.status}): ${errMsg.slice(0, 100) || 'تاقیکردنەوە سەرنەکەوت'}`,
    };
  } catch {
    return { ok: false, message: 'پەیوەندیکردن بە Google Gemini سەرکەوتوو نەبوو.' };
  }
}
