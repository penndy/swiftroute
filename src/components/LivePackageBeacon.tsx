import React from 'react';

interface LivePackageBeaconProps {
  compact?: boolean;
  label?: string;
}

/**
 * Pure <svg> beacon compatible with Google Maps 3D <Marker3D> (which wraps
 * direct <svg> children inside a <template>) as well as 2D <AdvancedMarker>.
 */
export const LivePackageSvgBeacon: React.FC<{ size?: number }> = ({ size = 40 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 44 44"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-label="Live package location"
  >
    <defs>
      <radialGradient id="srPkgGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="#34D399" stopOpacity="0.88" />
        <stop offset="55%" stopColor="#10B981" stopOpacity="0.34" />
        <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
      </radialGradient>
    </defs>
    <circle cx="22" cy="22" r="20" fill="url(#srPkgGlow)">
      <animate attributeName="r" values="13;21;13" dur="2.2s" repeatCount="indefinite" />
      <animate attributeName="opacity" values="0.95;0.35;0.95" dur="2.2s" repeatCount="indefinite" />
    </circle>
    <circle cx="22" cy="22" r="11" fill="#ECFDF5" stroke="#10B981" strokeWidth="2.5" />
    <circle cx="22" cy="22" r="6.5" fill="#059669" />
    <circle cx="22" cy="22" r="2.6" fill="#FFFFFF" />
  </svg>
);

export const LivePackageAdvancedPin: React.FC<LivePackageBeaconProps> = ({
  compact = false,
  label,
}) => (
  <div
    className="relative flex flex-col items-center pointer-events-none select-none"
    aria-label={label || 'Live package location'}
  >
    {!compact && label && (
      <span className="mb-1 px-2 py-0.5 rounded-full bg-slate-900/90 text-emerald-300 border border-emerald-400/60 text-[10px] font-mono font-semibold whitespace-nowrap shadow-md">
        {label}
      </span>
    )}
    <div className="relative flex items-center justify-center">
      <span className="absolute w-9 h-9 rounded-full bg-emerald-400/45 animate-ping" />
      <span
        className="relative w-5 h-5 rounded-full bg-emerald-500 border-2 border-white flex items-center justify-center"
        style={{ boxShadow: '0 0 14px 4px rgba(16, 185, 129, 0.75)' }}
      >
        <span className="w-2 h-2 rounded-full bg-white" />
      </span>
    </div>
  </div>
);
