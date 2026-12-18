import React from 'react';
import {
  normalizeSoraniSubtitleText,
  stripLeadingDirectionalMarks,
} from './soraniPostProcessor';

export interface BidiToken {
  dir: 'rtl' | 'ltr';
  text: string;
}

/**
 * Matches URLs, Latin technical terms, brand names, version strings, measurement units,
 * and numbers (including multi-word Latin phrases like "iPhone 16 Pro" or "19.2 MB")
 * inside Central Kurdish (Sorani) RTL sentences.
 */
const LTR_PHRASE_REGEX =
  /(?:https?:\/\/[^\s]+|www\.[^\s]+|(?:[$#@+-]?(?:[A-Za-z][A-Za-z0-9._/+:#%&()=-]*|[0-9]+[A-Za-z0-9._/+:%-]*))(?:[ ]+(?:[$#@+-]?(?:[A-Za-z][A-Za-z0-9._/+:#%&()=-]*|[0-9]+[A-Za-z0-9._/+:%-]*)))*)/g;

const TRAILING_SENTENCE_PUNCT = /[.,?!:;،؛؟]+$/;

/**
 * Splits a single line of mixed Kurdish (Sorani) + Latin/numbers into directional runs,
 * keeping sentence-ending punctuation & unbalanced outer parentheses in the RTL flow
 * so punctuation (?, !, ., ،, ؟) never jumps to the wrong side of the line.
 */
export function tokenizeBidiLine(rawLine: string): BidiToken[] {
  const line = stripLeadingDirectionalMarks(rawLine);
  if (!line) return [];

  const tokens: BidiToken[] = [];
  let lastIndex = 0;

  LTR_PHRASE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = LTR_PHRASE_REGEX.exec(line)) !== null) {
    const matchStart = match.index;
    let rawLtr = match[0];
    let trailingBackToRtl = '';

    // 1. Strip trailing sentence-level punctuation back into RTL flow
    const punctMatch = rawLtr.match(TRAILING_SENTENCE_PUNCT);
    if (punctMatch) {
      trailingBackToRtl = punctMatch[0] + trailingBackToRtl;
      rawLtr = rawLtr.slice(0, rawLtr.length - punctMatch[0].length);
    }

    // 2. Strip unbalanced trailing closing parentheses (e.g. "(وەک iPhone)")
    while (rawLtr.endsWith(')') && countChar(rawLtr, '(') < countChar(rawLtr, ')')) {
      trailingBackToRtl = ')' + trailingBackToRtl;
      rawLtr = rawLtr.slice(0, -1);
    }

    if (!rawLtr) {
      continue;
    }

    if (matchStart > lastIndex) {
      tokens.push({ dir: 'rtl', text: line.slice(lastIndex, matchStart) });
    }

    tokens.push({ dir: 'ltr', text: rawLtr });

    lastIndex = matchStart + rawLtr.length;
    if (trailingBackToRtl.length > 0) {
      LTR_PHRASE_REGEX.lastIndex = lastIndex;
    }
  }

  if (lastIndex < line.length) {
    tokens.push({ dir: 'rtl', text: line.slice(lastIndex) });
  }

  return tokens;
}

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) count++;
  }
  return count;
}

/**
 * Renders Kurdish Sorani subtitle text with pure Sorani Unicode normalization,
 * leading RLM (\u200F), and automatic LTR BiDi isolation spans for Latin terms and numbers.
 */
export function renderKurdishBidiText(text: string): React.ReactNode {
  const normalized = normalizeSoraniSubtitleText(text);
  const lines = normalized.split('\n');

  return lines.map((line, lineIdx) => {
    const tokens = tokenizeBidiLine(line);
    return (
      <div
        key={lineIdx}
        dir="rtl"
        style={{ unicodeBidi: 'isolate' }}
        className="leading-relaxed"
      >
        {'\u200F'}
        {tokens.map((tok, tokIdx) =>
          tok.dir === 'ltr' ? (
            <span
              key={tokIdx}
              dir="ltr"
              style={{ unicodeBidi: 'isolate', display: 'inline-block' }}
            >
              {tok.text}
            </span>
          ) : (
            <React.Fragment key={tokIdx}>{tok.text}</React.Fragment>
          )
        )}
      </div>
    );
  });
}

/**
 * Formats Kurdish text for .srt / .vtt subtitle export:
 * - Normalizes Arabic glyphs (ك -> ک, ي -> ی, ى -> ی) to pure Sorani Unicode
 * - Prepends RLM (\u200F) to every Kurdish line
 * - Wraps every mixed Latin / numeric segment in Unicode LRI...PDI (\u2066 ... \u2069)
 * so external players (VLC, MX Player, mpv, IINA) and mobile web players display mixed RTL/LTR cleanly.
 */
export function formatKurdishBidiForExport(text: string): string {
  const RLM = '\u200F';
  const LRI = '\u2066';
  const PDI = '\u2069';

  const normalized = normalizeSoraniSubtitleText(text);

  return normalized
    .split('\n')
    .map((line) => {
      const cleanLine = stripLeadingDirectionalMarks(line).trim();
      if (!cleanLine) return '';
      const tokens = tokenizeBidiLine(cleanLine);
      const formatted = tokens
        .map((t) => (t.dir === 'ltr' ? `${LRI}${t.text}${PDI}` : t.text))
        .join('');
      return `${RLM}${formatted}`;
    })
    .filter(Boolean)
    .join('\n');
}
