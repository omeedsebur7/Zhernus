import type { RawCue, SubtitleCue } from '../types';

const RLM = '\u200F';

/**
 * Stage 4 — Deterministic Code-Level Post-Processing:
 * 1. Normalizes Arabic glyphs to pure Central Kurdish (Sorani) Unicode:
 *    - ك (\u0643) -> ک (\u06A9)
 *    - ي (\u064A) -> ی (\u06CC)
 *    - ى (\u0649) -> ی (\u06CC)
 *    - ة (\u0629) -> ە (\u06D5)
 *    - ه + ZWNJ (\u0647\u200C) / ھ + ZWNJ (\u06BE\u200C) -> ە (\u06D5)
 * 2. Prepends Unicode Right-to-Left Mark (\u200F) to each subtitle line so
 *    punctuation (., !, ؟, ?) never jumps to the wrong side in mobile/web video players.
 */
export function normalizeSoraniSubtitleText(input: string): string {
  if (!input) return '';

  const normalizedGlyphs = input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Convert legacy keyboard Heh + ZWNJ vowel combinations to pure Sorani Ae (ە)
    .replace(/[\u0647\u06BE\u06D5]\u200C+/g, '\u06D5')
    // Arabic Kaf & presentation forms -> Pure Sorani Keheh (ک)
    .replace(/[\u0643\uFB8E\uFB8F\uFB90\uFB91]/g, '\u06A9')
    // Arabic Yeh / Alef Maksura & presentation forms -> Pure Sorani Farsi Yeh (ی)
    .replace(/[\u064A\u0649\uFEF1\uFEF2\uFEF3\uFEF4\uFBFD\uFBFE\uFBFF]/g, '\u06CC')
    // Arabic Teh Marbuta -> Pure Sorani Ae (ە)
    .replace(/\u0629/g, '\u06D5');

  return normalizedGlyphs
    .split('\n')
    .map((rawLine) => {
      // Strip any existing leading directional marks so we prepend a single clean RLM (\u200F)
      const cleaned = rawLine
        .replace(/^[\u200E\u200F\u202A-\u202E\u2066-\u2069]+/, '')
        .replace(/[ \t]+/g, ' ')
        .trim();
      if (!cleaned) return '';
      return `${RLM}${cleaned}`;
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Strips leading directional markers for internal BiDi tokenization before re-applying RLM / LRI..PDI.
 */
export function stripLeadingDirectionalMarks(line: string): string {
  return line.replace(/^[\u200E\u200F\u202A-\u202E]+/, '');
}

/**
 * Deterministically post-processes every translated line and validates strict 1:1
 * alignment of IDs and exact original timestamps against the source cues.
 */
export function postProcessAndValidateOneToOne(
  sourceCues: RawCue[],
  translatedMap: Map<number, string>
): SubtitleCue[] {
  if (translatedMap.size < sourceCues.length) {
    throw new Error(
      `ژمارەی دێڕە وەرگێڕدراوەکان (${translatedMap.size}) لەگەڵ سەرچاوەکە (${sourceCues.length}) یەک ناگرێتەوە.`
    );
  }

  const finalCues: SubtitleCue[] = new Array(sourceCues.length);

  for (let i = 0; i < sourceCues.length; i++) {
    const src = sourceCues[i];
    const rawTranslated = translatedMap.get(src.id);

    if (typeof rawTranslated !== 'string' || !rawTranslated.trim()) {
      throw new Error(`دێڕی ژمارە ${src.id} لە قۆناغی پشکنینی کۆتاییدا بەتاڵە یان نەدۆزرایەوە.`);
    }

    const processedText = normalizeSoraniSubtitleText(rawTranslated);
    if (!processedText) {
      throw new Error(`دێڕی ژمارە ${src.id} دوای ڕێکخستنی یونیکۆد بەتاڵ دەرچوو.`);
    }

    // Strict 1:1 ID and timestamp preservation check
    if (!Number.isFinite(src.start) || !Number.isFinite(src.end) || src.end < src.start) {
      throw new Error(`کاتی دێڕی ژمارە ${src.id} نادروستە.`);
    }

    finalCues[i] = {
      id: src.id,
      start: src.start,
      end: src.end,
      originalText: src.originalText,
      translatedText: processedText,
    };
  }

  // Final assertion that output array matches source 1:1 in length, IDs, and timestamps
  if (finalCues.length !== sourceCues.length) {
    throw new Error('هەڵەی هاوتابوونی ١-بۆ-١ لە کۆتایی پڕۆسەکەدا.');
  }

  for (let i = 0; i < sourceCues.length; i++) {
    if (
      finalCues[i].id !== sourceCues[i].id ||
      finalCues[i].start !== sourceCues[i].start ||
      finalCues[i].end !== sourceCues[i].end
    ) {
      throw new Error(`دێڕی ${sourceCues[i].id} لە پشکنینی کات و ناسنامەدا سەرنەکەوت.`);
    }
  }

  return finalCues;
}
