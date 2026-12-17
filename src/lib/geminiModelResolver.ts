import { DEFAULT_GEMINI_MODEL } from './storage';

const FALLBACK_FLASH_MODELS = [
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
];

let cachedResolvedDefaultModel: { apiKeyPrefix: string; modelId: string } | null = null;

/**
 * If the user kept the default `gemini-3.5-flash` slug and Google's endpoint returns 404
 * (e.g., on keys where Google serves `gemini-2.5-flash` or `gemini-3-flash-preview`),
 * automatically discovers and caches the highest working Gemini Flash model on that key
 * so users never hit an unexpected 404 interruption.
 */
export async function resolveFallbackGeminiModelOn404(
  requestedModelId: string,
  apiKey: string
): Promise<string | null> {
  const trimmedReq = requestedModelId.trim() || DEFAULT_GEMINI_MODEL;
  // Only auto-fallback when using the default slug
  if (trimmedReq !== DEFAULT_GEMINI_MODEL) {
    return null;
  }

  const keyPrefix = apiKey.slice(0, 12);
  if (
    cachedResolvedDefaultModel &&
    cachedResolvedDefaultModel.apiKeyPrefix === keyPrefix &&
    cachedResolvedDefaultModel.modelId !== trimmedReq
  ) {
    return cachedResolvedDefaultModel.modelId;
  }

  try {
    const listRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (listRes.ok) {
      const data = await listRes.json();
      const availableNames: string[] = (Array.isArray(data?.models) ? data.models : [])
        .filter((m: { supportedGenerationMethods?: string[] }) =>
          Array.isArray(m?.supportedGenerationMethods)
            ? m.supportedGenerationMethods.includes('generateContent')
            : true
        )
        .map((m: { name?: string }) => String(m?.name || '').replace(/^models\//, ''));

      // Prefer newest flash model available on the user's account
      const preferredOrder = [
        'gemini-3.5-flash',
        'gemini-3-flash-preview',
        'gemini-3.0-flash',
        'gemini-2.5-flash',
        'gemini-2.0-flash',
      ];

      for (const candidate of preferredOrder) {
        if (candidate !== trimmedReq && availableNames.includes(candidate)) {
          cachedResolvedDefaultModel = { apiKeyPrefix: keyPrefix, modelId: candidate };
          return candidate;
        }
      }

      const anyFlash = availableNames.find(
        (n) => /^gemini-.*flash/i.test(n) && !/tts|image|thinking-exp/i.test(n)
      );
      if (anyFlash && anyFlash !== trimmedReq) {
        cachedResolvedDefaultModel = { apiKeyPrefix: keyPrefix, modelId: anyFlash };
        return anyFlash;
      }
    }
  } catch {
    // Fall back to static candidate list below
  }

  for (const fb of FALLBACK_FLASH_MODELS) {
    if (fb !== trimmedReq) {
      return fb;
    }
  }
  return null;
}
