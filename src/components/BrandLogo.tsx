import React from 'react';

interface BrandMarkProps {
  className?: string;
}

/**
 * Standalone geometric emblem for Zhernus (ژێرنووس):
 * Combines a precision gold Cinema Play Prism, an AI Transcreation Spark,
 * and a two-tier RTL Kurdish Subtitle Track on the app's signature #070a12 / #fbbf24 palette.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ className = 'h-10 w-10' }) => (
  <svg
    viewBox="0 0 128 128"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="zh-bg" x1="116" y1="12" x2="12" y2="116" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#161f35" />
        <stop offset="55%" stopColor="#0d121f" />
        <stop offset="100%" stopColor="#070a12" />
      </linearGradient>
      <radialGradient id="zh-glow" cx="78%" cy="22%" r="65%">
        <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.16" />
        <stop offset="100%" stopColor="#fbbf24" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="zh-gold" x1="42" y1="24" x2="92" y2="96" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#fde68a" />
        <stop offset="35%" stopColor="#fbbf24" />
        <stop offset="100%" stopColor="#d97706" />
      </linearGradient>
      <linearGradient id="zh-rim" x1="16" y1="8" x2="112" y2="120" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.45" />
        <stop offset="50%" stopColor="#26324d" stopOpacity="0.7" />
        <stop offset="100%" stopColor="#1a2338" stopOpacity="0.9" />
      </linearGradient>
    </defs>

    {/* Cinema Squircle Base */}
    <rect x="4" y="4" width="120" height="120" rx="30" fill="url(#zh-bg)" />
    <rect x="4" y="4" width="120" height="120" rx="30" fill="url(#zh-glow)" />
    <rect
      x="4.75"
      y="4.75"
      width="118.5"
      height="118.5"
      rx="29.25"
      stroke="url(#zh-rim)"
      strokeWidth="1.5"
    />

    {/* AI Transcreation 4-Point Star Spark */}
    <path
      d="M34 23C34.9 28.6 37.4 31.1 43 32C37.4 32.9 34.9 35.4 34 41C33.1 35.4 30.6 32.9 25 32C30.6 31.1 33.1 28.6 34 23Z"
      fill="#fbbf24"
    />

    {/* Precision Rounded Cinema Play Prism */}
    <path
      d="M50 30.8C50 27.2 53.9 25 57 26.8L83.4 42.1C86.5 43.9 86.5 48.3 83.4 50.1L57 65.4C53.9 67.2 50 65 50 61.4V30.8Z"
      fill="url(#zh-gold)"
    />

    {/* Two-Tier RTL Kurdish Subtitle Track */}
    {/* Row 1: Right primary Kurdish dialogue bar + Left gold sync accent */}
    <rect x="47" y="76" width="53" height="9.5" rx="4.75" fill="#f8fafc" />
    <rect x="28" y="76" width="13" height="9.5" rx="4.75" fill="#fbbf24" />

    {/* Row 2: Right gold speaker cue + Left secondary Kurdish dialogue bar */}
    <rect x="76" y="91.5" width="24" height="9.5" rx="4.75" fill="url(#zh-gold)" />
    <rect x="35" y="91.5" width="35" height="9.5" rx="4.75" fill="#cbd5e1" />
  </svg>
);

interface BrandLogoLockupProps {
  compact?: boolean;
}

/**
 * Full Navbar Brand Lockup pairing the Zhernus emblem with RTL Kurdish & isolated LTR Latin typography.
 */
export const BrandLogoLockup: React.FC<BrandLogoLockupProps> = ({ compact = false }) => (
  <div className="flex items-center gap-2.5 select-none">
    <BrandMark
      className={`${
        compact ? 'h-9 w-9' : 'h-9 w-9 sm:h-10 sm:w-10'
      } shrink-0 drop-shadow-[0_4px_12px_rgba(245,158,11,0.22)]`}
    />
    <div className="flex flex-col justify-center leading-none">
      <div className="flex items-center gap-1.5">
        <span className="text-base font-black tracking-tight text-white sm:text-lg">
          ژێرنووس
        </span>
        <span className="h-1.5 w-1.5 rounded-full bg-brand-400" aria-hidden="true" />
      </div>
      <span
        dir="ltr"
        style={{ unicodeBidi: 'isolate', display: 'inline-block' }}
        className="mt-1 text-[10px] font-bold uppercase tracking-[0.18em] text-brand-400/95 sm:text-[11px]"
      >
        ZHERNUS
      </span>
    </div>
  </div>
);
