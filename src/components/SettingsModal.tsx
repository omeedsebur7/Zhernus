import React, { useEffect, useState } from 'react';
import type { AppSettings, SubtitleStyle } from '../types';
import { testApiKeys, type KeyTestResult } from '../lib/apiTester';
import { renderKurdishBidiText } from '../lib/bidi';
import { DEFAULT_GEMINI_MODEL, DEFAULT_SUBTITLE_STYLE } from '../lib/storage';
import { IconCheck, IconClose, IconRefresh } from './Icons';

interface SettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  onSave: (next: AppSettings) => void;
  onClose: () => void;
}

const COLOR_PRESETS = [
  { label: 'سپی', hex: '#FFFFFF' },
  { label: 'زەرد', hex: '#FACC15' },
  { label: 'شین', hex: '#38BDF8' },
  { label: 'سەوز', hex: '#4ADE80' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  settings,
  onSave,
  onClose,
}) => {
  const [groqKey, setGroqKey] = useState(settings.groqApiKey);
  const [geminiKey, setGeminiKey] = useState(settings.geminiApiKey);
  const [geminiModel, setGeminiModel] = useState(settings.geminiModelId || DEFAULT_GEMINI_MODEL);
  const [style, setStyle] = useState<SubtitleStyle>(settings.subtitleStyle);
  const [showKeys, setShowKeys] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<KeyTestResult | null>(null);

  useEffect(() => {
    if (isOpen) {
      setGroqKey(settings.groqApiKey);
      setGeminiKey(settings.geminiApiKey);
      setGeminiModel(settings.geminiModelId || DEFAULT_GEMINI_MODEL);
      setStyle(settings.subtitleStyle);
      setTestResult(null);
    }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const handleTestKeys = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testApiKeys(groqKey, geminiKey, geminiModel);
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      groqApiKey: groqKey.trim(),
      geminiApiKey: geminiKey.trim(),
      geminiModelId: geminiModel.trim() || DEFAULT_GEMINI_MODEL,
      subtitleStyle: style,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center"
      style={{
        paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        style={{
          maxHeight:
            'calc(100dvh - env(safe-area-inset-top, 0px) - 16px)',
        }}
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-cinema-900 shadow-2xl sm:mb-4 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-cinema-900/95 px-5 py-3.5 backdrop-blur">
          <h2 className="text-base font-bold text-white sm:text-lg">
            ڕێکخستنەکانی ژێرنووس و کلیلەکانی API
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition hover:bg-cinema-800 hover:text-white"
            aria-label="داخستن"
          >
            <IconClose className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-5">
          {/* BYOK API Keys Section */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-brand-400">
                کلیلەکانی زیرەکی دەستکرد (تەنها لەناو ئامێرەکەت دەمێننەوە)
              </h3>
              <button
                type="button"
                onClick={() => setShowKeys((v) => !v)}
                className="shrink-0 text-xs font-medium text-slate-400 underline-offset-4 hover:text-slate-200 hover:underline"
              >
                {showKeys ? 'شاردنەوەی کلیلەکان' : 'پیشاندانی کلیلەکان'}
              </button>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                کلیلی Groq API (بۆ دەرهێنانی دەق لە دەنگ — Whisper)
              </label>
              <input
                type={showKeys ? 'text' : 'password'}
                dir="ltr"
                value={groqKey}
                onChange={(e) => setGroqKey(e.target.value)}
                placeholder="gsk_..."
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-slate-700/80 bg-cinema-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-brand-500"
              />
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                کلیلی Google Gemini API (بۆ وەرگێڕانی خێرا و وردی کوردیی سۆرانی)
              </label>
              <input
                type={showKeys ? 'text' : 'password'}
                dir="ltr"
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                placeholder="AIzaSy..."
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-slate-700/80 bg-cinema-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-brand-500"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-300">
                  ناسنامەی مۆدێلی Gemini (Gemini Model ID)
                </label>
                {geminiModel !== DEFAULT_GEMINI_MODEL && (
                  <button
                    type="button"
                    onClick={() => setGeminiModel(DEFAULT_GEMINI_MODEL)}
                    className="text-xs text-brand-400 hover:underline"
                  >
                    گەڕاندنەوە بۆ بنەڕەتی
                  </button>
                )}
              </div>
              <input
                type="text"
                dir="ltr"
                value={geminiModel}
                onChange={(e) => setGeminiModel(e.target.value)}
                placeholder={DEFAULT_GEMINI_MODEL}
                spellCheck={false}
                className="w-full rounded-xl border border-slate-700/80 bg-cinema-950 px-3.5 py-2.5 font-mono text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-brand-500"
              />
            </div>

            {/* Test Keys Button & Results */}
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleTestKeys}
                disabled={testing}
                className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-cinema-800 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:border-brand-500/60 hover:bg-cinema-700 disabled:opacity-50"
              >
                <IconRefresh className={`h-4 w-4 text-brand-400 ${testing ? 'animate-spin' : ''}`} />
                <span>{testing ? 'خەریکی تاقیکردنەوەی کلیلەکانە...' : 'تاقیکردنەوەی کلیلەکان'}</span>
              </button>

              {testResult && (
                <div className="space-y-2 rounded-xl border border-slate-800 bg-cinema-950 p-3 text-xs">
                  <div className="flex items-start gap-2">
                    <span
                      className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                        testResult.groqOk
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : 'bg-rose-500/20 text-rose-400'
                      }`}
                    >
                      {testResult.groqOk ? '✓' : '✕'}
                    </span>
                    <p className={testResult.groqOk ? 'text-emerald-300' : 'text-rose-300'}>
                      <strong dir="ltr" style={{ unicodeBidi: 'isolate', display: 'inline-block' }}>
                        Groq:
                      </strong>{' '}
                      {testResult.groqMessage}
                    </p>
                  </div>
                  <div className="flex items-start gap-2">
                    <span
                      className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                        testResult.geminiOk
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : 'bg-rose-500/20 text-rose-400'
                      }`}
                    >
                      {testResult.geminiOk ? '✓' : '✕'}
                    </span>
                    <p className={testResult.geminiOk ? 'text-emerald-300' : 'text-rose-300'}>
                      <strong dir="ltr" style={{ unicodeBidi: 'isolate', display: 'inline-block' }}>
                        Gemini:
                      </strong>{' '}
                      {testResult.geminiMessage}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          <hr className="border-slate-800" />

          {/* Subtitle Style Customization */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-brand-400">شێواز و قەبارەی ژێرنووس</h3>
              <button
                type="button"
                onClick={() => setStyle({ ...DEFAULT_SUBTITLE_STYLE })}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                ڕێکخستنی بنەڕەتی
              </button>
            </div>

            {/* Live Preview */}
            <div className="relative flex h-24 items-end justify-center overflow-hidden rounded-xl border border-slate-800 bg-gradient-to-t from-black via-slate-900 to-slate-800 p-3">
              <div
                dir="rtl"
                style={{
                  unicodeBidi: 'isolate',
                  fontSize: `${Math.min(28, style.fontSize)}px`,
                  color: style.textColor,
                  backgroundColor: `rgba(7, 10, 18, ${style.bgOpacity / 100})`,
                }}
                className="rounded-lg px-3 py-1 text-center font-semibold shadow-md"
              >
                {renderKurdishBidiText('وەرگێڕانی ڕەوان بە زیرەکی Gemini و React 19!')}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>قەبارەی فۆنت</span>
                  <span dir="ltr">{style.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={42}
                  value={style.fontSize}
                  onChange={(e) => setStyle({ ...style, fontSize: Number(e.target.value) })}
                  className="w-full accent-brand-500"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>تاریکی پاشبنەما</span>
                  <span dir="ltr">{style.bgOpacity}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={style.bgOpacity}
                  onChange={(e) => setStyle({ ...style, bgOpacity: Number(e.target.value) })}
                  className="w-full accent-brand-500"
                />
              </div>

              <div>
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>بەرزی لە خوارەوەی شاشە</span>
                  <span dir="ltr">{style.bottomMargin}%</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={35}
                  value={style.bottomMargin}
                  onChange={(e) => setStyle({ ...style, bottomMargin: Number(e.target.value) })}
                  className="w-full accent-brand-500"
                />
              </div>

              <div>
                <span className="mb-1.5 block text-xs text-slate-300">ڕەنگی دەق</span>
                <div className="flex items-center gap-2">
                  {COLOR_PRESETS.map((preset) => (
                    <button
                      key={preset.hex}
                      type="button"
                      onClick={() => setStyle({ ...style, textColor: preset.hex })}
                      className={`h-7 w-7 rounded-full border-2 transition ${
                        style.textColor.toUpperCase() === preset.hex
                          ? 'scale-110 border-brand-400'
                          : 'border-slate-700'
                      }`}
                      style={{ backgroundColor: preset.hex }}
                      title={preset.label}
                    />
                  ))}
                  <input
                    type="color"
                    value={style.textColor}
                    onChange={(e) => setStyle({ ...style, textColor: e.target.value })}
                    className="h-7 w-8 cursor-pointer rounded border border-slate-700 bg-transparent p-0"
                    title="ڕەنگی دڵخواز"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Dedicated Safe-Area-Aware Sticky Footer */}
        <div
          className="flex shrink-0 items-center justify-end gap-2.5 border-t border-slate-800 bg-cinema-900/95 px-5 pt-3.5 backdrop-blur"
          style={{
            paddingBottom: 'calc(var(--footer-base-pad, 16px) + env(safe-area-inset-bottom, 0px))',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-slate-700 px-4 py-2.5 text-sm font-medium text-slate-300 transition hover:bg-cinema-800"
          >
            پاشگەزبوونەوە
          </button>
          <button
            type="submit"
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-brand-500 px-5 py-2.5 text-sm font-bold text-cinema-950 transition hover:bg-brand-400 active:scale-[0.98]"
          >
            <IconCheck className="h-4 w-4" />
            <span>پاشەکەوتکردن</span>
          </button>
        </div>
      </form>
    </div>
  );
};
