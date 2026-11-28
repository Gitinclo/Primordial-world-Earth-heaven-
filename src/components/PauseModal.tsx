import React from 'react';
import type { PlanetTelemetry } from '../scene/PlanetSceneEngine';

interface PauseModalProps {
  telemetry: PlanetTelemetry;
  onResume: () => void;
  onReturnCitadel: () => void;
  onResetEdits: () => void;
  onBackToTitle: () => void;
}

export const PauseModal: React.FC<PauseModalProps> = ({
  telemetry,
  onResume,
  onReturnCitadel,
  onResetEdits,
  onBackToTitle,
}) => {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Simulation Paused"
      className="fixed inset-0 z-30 flex items-center justify-center p-4 bg-[rgba(4,7,16,0.78)]"
    >
      <div className="w-full max-w-md rounded-lg border border-[rgba(229,184,105,0.3)] bg-[#0b101d] p-6 shadow-2xl">
        <h2
          className="text-2xl font-bold text-[#f6f1e6]"
          style={{ fontFamily: 'var(--font-display)' }}
        >
          Expedition Paused
        </h2>
        <p className="mt-1 text-xs text-[#9aa7bc]">
          World seed #{telemetry.worldSeed} · Castle deltas saved automatically in VRVD v1 format.
        </p>

        <div className="mt-5 grid grid-cols-3 gap-3 py-3 border-y border-[rgba(243,239,230,0.1)]">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#b7a582]">Biome</div>
            <div className="text-xs font-medium text-[#f3efe6] mt-0.5 truncate">{telemetry.biomeName}</div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#b7a582]">Castle Blocks</div>
            <div className="text-sm font-mono tabular-nums font-semibold text-[#f6f1e6] mt-0.5">
              {telemetry.modifiedBlocks.toLocaleString('en-US')}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-[#b7a582]">Chunks</div>
            <div className="text-sm font-mono tabular-nums font-semibold text-[#f6f1e6] mt-0.5">
              {telemetry.modifiedChunks}
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-2.5">
          <button
            type="button"
            onClick={onResume}
            className="w-full py-2.5 px-4 rounded-md text-sm font-semibold bg-[#e5b869] hover:bg-[#f0c77e] text-[#090d18] transition-colors cursor-pointer"
          >
            Resume Exploration
          </button>

          <button
            type="button"
            onClick={onReturnCitadel}
            className="w-full py-2.5 px-4 rounded-md text-sm font-medium bg-[rgba(255,255,255,0.06)] hover:bg-[rgba(255,255,255,0.12)] border border-[rgba(255,255,255,0.12)] text-[#f3efe6] transition-colors cursor-pointer"
          >
            Return to Crown Citadel
          </button>

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onResetEdits}
              className="py-2 px-3 rounded-md text-xs font-medium bg-[rgba(255,255,255,0.04)] hover:bg-[rgba(239,68,68,0.18)] border border-[rgba(255,255,255,0.12)] text-[#cbd4e1] hover:text-[#fecaca] transition-colors cursor-pointer"
            >
              Reset Castles
            </button>
            <button
              type="button"
              onClick={onBackToTitle}
              className="py-2 px-3 rounded-md text-xs font-medium bg-[rgba(255,255,255,0.04)] hover:bg-[rgba(255,255,255,0.1)] border border-[rgba(255,255,255,0.12)] text-[#cbd4e1] transition-colors cursor-pointer"
            >
              Title Screen
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
