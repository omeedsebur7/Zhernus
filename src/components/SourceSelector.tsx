import React, { useRef, useState } from 'react';
import { extractYouTubeId } from '../lib/storage';
import { IconVideoFile, IconYoutube } from './Icons';

interface SourceSelectorProps {
  onSelectYouTube: (videoId: string, rawUrl: string) => void;
  onSelectLocalFile: (file: File) => void;
}

export const SourceSelector: React.FC<SourceSelectorProps> = ({
  onSelectYouTube,
  onSelectLocalFile,
}) => {
  const [activeTab, setActiveTab] = useState<'youtube' | 'local'>('youtube');
  const [ytInput, setYtInput] = useState('');
  const [urlError, setUrlError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleYouTubeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError('');
    const videoId = extractYouTubeId(ytInput);
    if (!videoId) {
      setUrlError('تکایە لینکێکی دروستی ڤیدیۆی یوتیوب بنووسە.');
      return;
    }
    const cleanUrl = ytInput.trim();
    setYtInput('');
    onSelectYouTube(videoId, cleanUrl);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    for (let i = 0; i < files.length; i++) {
      onSelectLocalFile(files[i]);
    }
    e.target.value = '';
  };

  return (
    <section className="rounded-2xl border border-slate-800/80 bg-cinema-900/90 p-3 shadow-lg sm:p-4">
      {/* Two Clean Tabs */}
      <div className="mb-3 grid grid-cols-2 gap-1.5 rounded-xl bg-cinema-950 p-1">
        <button
          type="button"
          onClick={() => {
            setActiveTab('youtube');
            setUrlError('');
          }}
          className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-bold transition sm:text-sm ${
            activeTab === 'youtube'
              ? 'bg-cinema-800 text-brand-400 shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <IconYoutube className="h-4 w-4" />
          <span>لینکی یوتیوب</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('local');
            setUrlError('');
          }}
          className={`flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-bold transition sm:text-sm ${
            activeTab === 'local'
              ? 'bg-cinema-800 text-brand-400 shadow-sm'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <IconVideoFile className="h-4 w-4" />
          <span>فایلی ناو ئامێر</span>
        </button>
      </div>

      {/* Tab 1: YouTube URL Input */}
      {activeTab === 'youtube' && (
        <form onSubmit={handleYouTubeSubmit} className="space-y-2">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              dir="ltr"
              value={ytInput}
              onChange={(e) => {
                setYtInput(e.target.value);
                if (urlError) setUrlError('');
              }}
              placeholder="https://www.youtube.com/watch?v=... (دەتوانیت چەند ڤیدیۆیەک لەدوای یەک زیاد بکەیت)"
              className="min-w-0 flex-1 rounded-xl border border-slate-700/80 bg-cinema-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-brand-500"
            />
            <button
              type="submit"
              disabled={!ytInput.trim()}
              className="shrink-0 rounded-xl bg-brand-500 px-5 py-2.5 text-sm font-extrabold text-cinema-950 transition hover:bg-brand-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              وەرگێڕان و لێدان
            </button>
          </div>
          {urlError && <p className="text-xs font-medium text-rose-400">{urlError}</p>}
        </form>
      )}

      {/* Tab 2: Local Video File Picker (supports single or multiple video files into background queue!) */}
      {activeTab === 'local' && (
        <div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/*,audio/*,.mp4,.mkv,.webm,.mov,.m4v"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full items-center justify-center gap-3 rounded-xl border border-dashed border-slate-700 bg-cinema-950/70 px-4 py-4 text-sm font-semibold text-slate-200 transition hover:border-brand-500/70 hover:bg-cinema-850 hover:text-white active:scale-[0.99]"
          >
            <IconVideoFile className="h-5 w-5 text-brand-400" />
            <span>هەڵبژاردنی ڤیدیۆ لە مۆبایل یان کۆمپیوتەرەکەت (یەک یان چەند ڤیدیۆیەک)</span>
          </button>
        </div>
      )}
    </section>
  );
};
