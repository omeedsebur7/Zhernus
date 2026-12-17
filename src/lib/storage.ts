import type { AppSettings, LocalFileMeta, SubtitleStyle } from '../types';

const KEYS = {
  GROQ_KEY: 'zhernus_groq_api_key',
  GEMINI_KEY: 'zhernus_gemini_api_key',
  GEMINI_MODEL: 'zhernus_gemini_model_id',
  SUBTITLE_STYLE: 'zhernus_subtitle_style',
} as const;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash';

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontSize: 22,
  textColor: '#FFFFFF',
  bgOpacity: 75,
  bottomMargin: 10,
};

export function loadSettings(): AppSettings {
  try {
    const groqApiKey = localStorage.getItem(KEYS.GROQ_KEY) || '';
    const geminiApiKey = localStorage.getItem(KEYS.GEMINI_KEY) || '';
    const geminiModelId = (localStorage.getItem(KEYS.GEMINI_MODEL) || '').trim() || DEFAULT_GEMINI_MODEL;

    let subtitleStyle = { ...DEFAULT_SUBTITLE_STYLE };
    const rawStyle = localStorage.getItem(KEYS.SUBTITLE_STYLE);
    if (rawStyle) {
      const parsed = JSON.parse(rawStyle) as Partial<SubtitleStyle>;
      subtitleStyle = {
        fontSize: clampNumber(parsed.fontSize, 14, 42, DEFAULT_SUBTITLE_STYLE.fontSize),
        textColor: typeof parsed.textColor === 'string' && parsed.textColor ? parsed.textColor : DEFAULT_SUBTITLE_STYLE.textColor,
        bgOpacity: clampNumber(parsed.bgOpacity, 0, 100, DEFAULT_SUBTITLE_STYLE.bgOpacity),
        bottomMargin: clampNumber(parsed.bottomMargin, 2, 38, DEFAULT_SUBTITLE_STYLE.bottomMargin),
      };
    }

    return {
      groqApiKey,
      geminiApiKey,
      geminiModelId,
      subtitleStyle,
    };
  } catch {
    return {
      groqApiKey: '',
      geminiApiKey: '',
      geminiModelId: DEFAULT_GEMINI_MODEL,
      subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
    };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(KEYS.GROQ_KEY, settings.groqApiKey.trim());
    localStorage.setItem(KEYS.GEMINI_KEY, settings.geminiApiKey.trim());
    localStorage.setItem(
      KEYS.GEMINI_MODEL,
      settings.geminiModelId.trim() || DEFAULT_GEMINI_MODEL
    );
    localStorage.setItem(KEYS.SUBTITLE_STYLE, JSON.stringify(settings.subtitleStyle));
  } catch {
    // Ignore storage quota errors in restricted private browsing modes
  }
}

export function saveSubtitleStyle(style: SubtitleStyle): void {
  try {
    localStorage.setItem(KEYS.SUBTITLE_STYLE, JSON.stringify(style));
  } catch {
    // Ignore storage quota errors
  }
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export function getLocalFileFingerprint(meta: LocalFileMeta): string {
  return `local:${meta.name}:${meta.size}:${meta.lastModified}`;
}

export function getYouTubeCacheKey(videoId: string): string {
  return `yt:${videoId}`;
}

export function extractYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.includes('youtu.be')) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      if (/^[A-Za-z0-9_-]{11}$/.test(seg)) return seg;
    }
    const v = parsed.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;

    const pathMatch = parsed.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (pathMatch) return pathMatch[1];
  } catch {
    const fallbackMatch = trimmed.match(/(?:v=|\/)([A-Za-z0-9_-]{11})(?:[?&/#]|$)/);
    if (fallbackMatch) return fallbackMatch[1];
  }
  return null;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}
