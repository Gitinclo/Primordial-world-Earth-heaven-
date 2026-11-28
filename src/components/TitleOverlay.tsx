import React from 'react';
import type { CameraMode } from '../scene/PlanetSceneEngine';

interface TitleOverlayProps {
  onStart: (mode: CameraMode) => void;
}

export const TitleOverlay: React.FC<TitleOverlayProps> = ({ onStart }) => {
  return (
    <div
      className="fixed inset-0 z-20 pointer-events-none flex flex-col justify-between p-8 md:p-14"
      style={{
        background:
          'linear-gradient(90deg, rgba(5, 8, 17, 0.88) 0%, rgba(5, 8, 17, 0.56) 38%, rgba(5, 8, 17, 0.08) 68%, rgba(5, 8, 17, 0) 100%)',
      }}
    >
      {/* Top quiet brand identifier */}
      <div className="flex items-center gap-3 text-xs tracking-[0.2em] uppercase text-[#d8c7a3]">
        <span>1,000,000 km Diameter</span>
        <span aria-hidden="true" className="opacity-40">·</span>
        <span>Double-Precision Sphere</span>
      </div>

      {/* Left-third negative-space Title Lockup & CTAs */}
      <div className="max-w-lg pointer-events-auto my-auto">
        {/* Custom inline SVG Astronomical-Citadel Crest Emblem */}
        <svg
          viewBox="0 0 88 88"
          width="68"
          height="68"
          aria-hidden="true"
          className="mb-5 text-[#e5b869]"
        >
          <circle cx="44" cy="44" r="39" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.38" />
          <ellipse cx="44" cy="44" rx="39" ry="15" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.55" transform="rotate(-24 44 44)" />
          <circle cx="44" cy="44" r="24" fill="rgba(16, 28, 48, 0.72)" stroke="currentColor" strokeWidth="1.8" />
          {/* Crenellated citadel crown seated on the sphere horizon */}
          <path
            d="M29 49 V37 H34 V41 H39 V35 H49 V41 H54 V37 H59 V49 Z"
            fill="currentColor"
            opacity="0.92"
          />
          <rect x="41" y="42" width="6" height="7" rx="3" fill="#0b101d" />
          <path d="M22 52 Q44 44 66 52" fill="none" stroke="#8dc2f0" strokeWidth="1.8" />
          <circle cx="71" cy="21" r="3" fill="#f7d794" />
        </svg>

        <h1
          className="text-4xl md:text-6xl font-bold tracking-tight text-[#f6f1e6] leading-[1.06] hud-stroke"
          style={{ fontFamily: 'var(--font-display)', textWrap: 'balance' }}
        >
          Voxel Realms
        </h1>

        <p className="mt-4 text-sm md:text-base text-[#cbd4e1] leading-relaxed max-w-md">
          Descend from space onto a walkable 1,000,000 km Earth-like planet. Cross polar caps without gimbal lock, inspect tectonic mountain spines, and fortify stone citadels with greedy-meshed voxels.
        </p>

        <div className="mt-7 flex flex-wrap items-center gap-3.5">
          <button
            type="button"
            data-start="true"
            onClick={() => onStart('walk')}
            className="px-6 py-3 text-sm font-semibold text-[#090d18] bg-[#e5b869] hover:bg-[#f0c77e] active:scale-[0.99] rounded-md transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5b869]"
          >
            Land on Planet
          </button>

          <button
            type="button"
            onClick={() => onStart('orbit')}
            className="px-5 py-3 text-sm font-medium text-[#f3efe6] bg-[rgba(15,22,38,0.88)] hover:bg-[rgba(24,35,58,0.94)] border border-[rgba(229,184,105,0.34)] rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e5b869]"
          >
            Orbital Explorer
          </button>
        </div>

        <div className="mt-6 flex items-center gap-4 text-xs font-mono tabular-nums text-[#9aa7bc]">
          <span>R = 500,000 km</span>
          <span aria-hidden="true" className="opacity-40">/</span>
          <span>13 Biomes</span>
          <span aria-hidden="true" className="opacity-40">/</span>
          <span>16³ Greedy Voxels</span>
        </div>
      </div>

      {/* Single flat borderless inline control hint at bottom safe margin */}
      <div className="text-xs text-[#9aa7bc] tracking-wide">
        WASD Move · Drag Look · Click Place Block · Right-Click Dig · F Switch Camera · M World Map · Enter Start
      </div>
    </div>
  );
};
