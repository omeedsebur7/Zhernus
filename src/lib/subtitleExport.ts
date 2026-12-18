import type { SubtitleCue } from '../types';
import { formatKurdishBidiForExport } from './bidi';

function formatTimestamp(seconds: number, separator: ',' | '.'): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);

  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;

  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}${separator}${String(ms).padStart(3, '0')}`;
}

export function buildSrtContent(
  cues: SubtitleCue[],
  syncOffsetSec = 0,
  includeOriginal = false
): string {
  const blocks = cues.map((cue) => {
    // Preserve original start and end 100% verbatim when syncOffsetSec === 0
    const start = syncOffsetSec === 0 ? cue.start : Math.max(0, cue.start + syncOffsetSec);
    const end = syncOffsetSec === 0 ? cue.end : Math.max(start, cue.end + syncOffsetSec);
    const kurdishFormatted = formatKurdishBidiForExport(cue.translatedText || cue.originalText);
    const body =
      includeOriginal && cue.originalText
        ? `${kurdishFormatted}\n${cue.originalText.trim()}`
        : kurdishFormatted;

    return `${cue.id}\n${formatTimestamp(start, ',')} --> ${formatTimestamp(end, ',')}\n${body}`;
  });

  return `\uFEFF${blocks.join('\n\n')}\n`;
}

export function buildVttContent(
  cues: SubtitleCue[],
  syncOffsetSec = 0,
  includeOriginal = false
): string {
  const blocks = cues.map((cue) => {
    // Preserve original start and end 100% verbatim when syncOffsetSec === 0
    const start = syncOffsetSec === 0 ? cue.start : Math.max(0, cue.start + syncOffsetSec);
    const end = syncOffsetSec === 0 ? cue.end : Math.max(start, cue.end + syncOffsetSec);
    const kurdishFormatted = formatKurdishBidiForExport(cue.translatedText || cue.originalText);
    const body =
      includeOriginal && cue.originalText
        ? `${kurdishFormatted}\n${cue.originalText.trim()}`
        : kurdishFormatted;

    return `${cue.id}\n${formatTimestamp(start, '.')} --> ${formatTimestamp(end, '.')}\n${body}`;
  });

  return `WEBVTT\n\n${blocks.join('\n\n')}\n`;
}

export function downloadSubtitleFile(
  content: string,
  baseTitle: string,
  format: 'srt' | 'vtt'
): void {
  const safeName =
    baseTitle
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'zhernus_kurdish';

  const mimeType =
    format === 'vtt' ? 'text/vtt;charset=utf-8' : 'application/x-subrip;charset=utf-8';
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = `${safeName}.ckb.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}
