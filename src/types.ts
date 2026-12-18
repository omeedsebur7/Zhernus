export interface RawCue {
  id: number;
  start: number;
  end: number;
  originalText: string;
}

export interface SubtitleCue extends RawCue {
  translatedText: string;
}

export interface GlossaryEntry {
  source: string;
  kurdish: string;
}

export interface VideoContextBrief {
  genre: string;
  tone: string;
  register: string;
  glossary: GlossaryEntry[];
}

export interface SubtitleStyle {
  fontSize: number;      // px (14 - 42)
  textColor: string;     // hex color
  bgOpacity: number;     // 0 - 100 (%)
  bottomMargin: number;  // 4 - 36 (%)
}

export interface AppSettings {
  groqApiKey: string;
  geminiApiKey: string;
  geminiModelId: string;
  subtitleStyle: SubtitleStyle;
}

export type PipelineStage =
  | 'idle'
  | 'queued'
  | 'cache-check'
  | 'yt-captions'
  | 'yt-audio-fetch'
  | 'audio-extract'
  | 'whisper-stt'
  | 'context-brief'
  | 'transcreate'
  | 'proofread'
  | 'post-process'
  | 'gemini-translate'
  | 'completed'
  | 'error';

export interface PipelineProgress {
  stage: PipelineStage;
  percent: number;
  stageLabel: string;
  detail?: string;
  fromCache?: boolean;
  error?: string;
}

export interface FallbackVideoStream {
  quality: string;
  height: number;
  mimeType: string;
  url: string;
  proxiedUrl: string;
}

export interface FallbackAudioStream {
  bitrate: number;
  mimeType: string;
  url: string;
  proxiedUrl: string;
}

export interface LocalFileMeta {
  name: string;
  size: number;
  lastModified: number;
}

export interface HistoryRecord {
  id: string;
  sourceType: 'youtube' | 'local';
  title: string;
  youtubeId?: string;
  youtubeUrl?: string;
  fileMeta?: LocalFileMeta;
  cues: SubtitleCue[];
  contextBrief?: VideoContextBrief;
  sourceLanguage?: string;
  modelUsed: string;
  createdAt: number;
  updatedAt: number;
  cueCount: number;
  durationSec: number;
}

export interface ActiveVideoSource {
  cacheKey: string;
  type: 'youtube' | 'local';
  title: string;
  youtubeId?: string;
  youtubeUrl?: string;
  localObjectUrl?: string;
  fileMeta?: LocalFileMeta;
}

export interface TranslationJob {
  cacheKey: string;
  sourceType: 'youtube' | 'local';
  title: string;
  youtubeId?: string;
  youtubeUrl?: string;
  fileMeta?: LocalFileMeta;
  progress: PipelineProgress;
  partialCues: SubtitleCue[];
  startedAt: number;
}
