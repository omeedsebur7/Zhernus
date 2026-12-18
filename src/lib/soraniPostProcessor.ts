import type { RawCue, SubtitleCue } from '../types';

const RLM = '\u200F';

/**
 * Safe Deterministic Post-Processing Utility:
 * - Normalizes ONLY Arabic character variants to pure Central Kurdish (Sorani) Unicode:
 *   - ك (\u0643 & presentation forms) -> ک (\u06A9)
 *   - ي (\u064A & presentation forms) -> ی (\u06CC)
 *   - ى (\u0649 & presentation forms) -> ی (\u06CC)
 *   - legacy Kurdish keyboard ه + ZWNJ (\u0647\u200C) -> ە (\u06D5)
 *   NEVER alters English/Latin words, numbers, symbols, or punctuation.
 * - Prepends a single Unicode Right-to-Left Mark (\u200F) at the start of each subtitle line
 *   so mixed Kurdish + English words (e.g., "YouTube", "AI", "iPhone") and punctuation
 *   render in the proper RTL order across all mobile, web, and desktop video players.
 */
export function normalizeSoraniSubtitleText(input: string): string {
  if (!input) return '';

  const normalizedGlyphs = input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Legacy Kurdish keyboard Heh + ZWNJ vowel -> Sorani Ae (ە)
    .replace(/\u0647\u200C+/g, '\u06D5')
    // Arabic Kaf -> Pure Sorani Keheh (ک)
    .replace(/[\u0643\uFB8E\uFB8F\uFB90\uFB91]/g, '\u06A9')
    // Arabic Yeh & Alef Maksura -> Pure Sorani Yeh (ی)
    .replace(/[\u064A\u0649\uFEEF\uFEF0\uFEF1\uFEF2\uFEF3\uFEF4\uFBFD\uFBFE\uFBFF]/g, '\u06CC');

  return normalizedGlyphs
    .split('\n')
    .map((rawLine) => {
      // Strip any existing leading directional marks so each line gets exactly ONE leading RLM (\u200F)
      const cleaned = rawLine
        .replace(/^[\u200E\u200F\u202A-\u202E]+/, '')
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
 * Post-processes every translated line and strictly verifies that line count, IDs,
 * and verbatim `start` and `end` timestamps match the source subtitle cues 100% identically.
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
      throw new Error(`دێڕی ژمارە ${src.id} لە وەڵامی وەرگێڕاندا نەدۆزرایەوە.`);
    }

    const processedText = normalizeSoraniSubtitleText(rawTranslated);
    if (!processedText) {
      throw new Error(`دێڕی ژمارە ${src.id} دوای ڕێکخستنی یونیکۆد بەتاڵ دەرچوو.`);
    }

    // Preserve source ID, start, and end 100% verbatim without any modification or recalculation
    finalCues[i] = {
      id: src.id,
      start: src.start,
      end: src.end,
      originalText: src.originalText,
      translatedText: processedText,
    };
  }

  // Final 100% identity assertion on line count, IDs, and verbatim timestamps
  if (finalCues.length !== sourceCues.length) {
    throw new Error('ژمارەی دێڕەکانی کۆتایی لەگەڵ فایلی سەرچاوە یەک ناگرێتەوە.');
  }

  for (let i = 0; i < sourceCues.length; i++) {
    if (
      finalCues[i].id !== sourceCues[i].id ||
      finalCues[i].start !== sourceCues[i].start ||
      finalCues[i].end !== sourceCues[i].end
    ) {
      throw new Error(`تێکچوونی هاوتابوونی ١:١ لە دێڕی ژمارە ${sourceCues[i].id}.`);
    }
  }

  return finalCues;
}
