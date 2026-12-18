import { DEFAULT_GEMINI_MODEL } from './storage';

const CAPABLE_FALLBACK_MODELS = [
  'gemini-3.5-flash',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
];

let cachedResolvedModel: { apiKeyPrefix: string; modelId: string } | null = null;
let inFlightResolution: Promise<string | null> | null = null;

/**
 * Returns the cached working strong Gemini model if default `gemini-3.5-flash` was previously
 * resolved on this API key, avoiding wasted 404 round-trips on parallel batches.
 */
export function getActiveGeminiModelId(requestedModelId: string, apiKey: string): string {
  const trimmed = requestedModelId.trim() || DEFAULT_GEMINI_MODEL;
  if (trimmed !== DEFAULT_GEMINI_MODEL) {
    return trimmed;
  }
  const keyPrefix = apiKey.slice(0, 12);
  if (cachedResolvedModel && cachedResolvedModel.apiKeyPrefix === keyPrefix) {
    return cachedResolvedModel.modelId;
  }
  return trimmed;
}

/**
 * If default `gemini-3.5-flash` returns 404 on a user's key, resolves to the strongest
 * full-capability Gemini model available (strictly excluding weak `lite`, `mini`, or `8b` models
 * that hallucinate Kurdish Sorani grammar), deduplicating concurrent calls across parallel workers.
 */
export async function resolveFallbackGeminiModelOn404(
  requestedModelId: string,
  apiKey: string
): Promise<string | null> {
  const trimmedReq = requestedModelId.trim() || DEFAULT_GEMINI_MODEL;
  if (trimmedReq !== DEFAULT_GEMINI_MODEL) {
    return null;
  }

  const keyPrefix = apiKey.slice(0, 12);
  if (
    cachedResolvedModel &&
    cachedResolvedModel.apiKeyPrefix === keyPrefix &&
    cachedResolvedModel.modelId !== trimmedReq
  ) {
    return cachedResolvedModel.modelId;
  }

  if (inFlightResolution) {
    return inFlightResolution;
  }

  inFlightResolution = (async () => {
    try {
      const listRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`,
        { signal: AbortSignal.timeout(5000) }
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

        // Strong capable models only — never downgrade to lite / mini / 8b variants
        const preferredStrongOrder = [
          'gemini-3.5-flash',
          'gemini-3-flash-preview',
          'gemini-3.0-flash',
          'gemini-2.5-flash',
          'gemini-2.5-pro',
          'gemini-2.0-flash',
        ];

        for (const candidate of preferredStrongOrder) {
          if (candidate !== trimmedReq && availableNames.includes(candidate)) {
            cachedResolvedModel = { apiKeyPrefix: keyPrefix, modelId: candidate };
            return candidate;
          }
        }

        const anyCapableFlash = availableNames.find(
          (n) =>
            /^gemini-.*flash/i.test(n) &&
            !/lite|mini|-8b|tts|image|audio|thinking-exp/i.test(n)
        );
        if (anyCapableFlash && anyCapableFlash !== trimmedReq) {
          cachedResolvedModel = { apiKeyPrefix: keyPrefix, modelId: anyCapableFlash };
          return anyCapableFlash;
        }
      }
    } catch {
      // Fall back to static capable list
    }

    for (const fb of CAPABLE_FALLBACK_MODELS) {
      if (fb !== trimmedReq) {
        cachedResolvedModel = { apiKeyPrefix: keyPrefix, modelId: fb };
        return fb;
      }
    }
    return null;
  })();

  try {
    return await inFlightResolution;
  } finally {
    inFlightResolution = null;
  }
}
