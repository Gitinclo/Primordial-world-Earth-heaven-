import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  Globe,
  Hammer,
  Map as MapIcon,
  Pause,
  Pickaxe,
  Sun,
  TowerControl,
  Volume2,
  VolumeX,
  Wind,
  Footprints,
} from 'lucide-react';
import { CUBE_FACES } from '../planet/planetMath';
import type { PlanetLandmark } from '../planet/earthTerrain';
import { BUILDABLE_BLOCKS, BlockId } from '../planet/voxelWorld';
import type { CameraMode, PlanetTelemetry } from '../scene/PlanetSceneEngine';

interface PlanetHudProps {
  telemetry: PlanetTelemetry;
  selectedBlock: BlockId;
  dockCollapsed: boolean;
  muted: boolean;
  landmarks: PlanetLandmark[];
  onSelectBlock: (id: BlockId) => void;
  onSetCameraMode: (mode: CameraMode) => void;
  onToggleDock: () => void;
  onOpenWorldMap: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onPlaceOrDig: () => void;
  onStampWatchtower: () => void;
  onSunAngleChange: (deg: number) => void;
  onTeleportLandmark: (landmark: PlanetLandmark) => void;
}

function formatAltitude(meters: number): { value: string; unit: string } {
  const abs = Math.abs(meters);
  if (abs >= 1_000_000) {
    return { value: Math.round(meters / 1000).toLocaleString('en-US'), unit: 'km' };
  }
  if (abs >= 10_000) {
    return { value: (meters / 1000).toFixed(1), unit: 'km' };
  }
  return { value: Math.round(meters).toLocaleString('en-US'), unit: 'm' };
}

function formatCoord(deg: number, posHem: string, negHem: string): string {
  const abs = Math.abs(deg);
  return `${abs.toFixed(2)}° ${deg >= 0 ? posHem : negHem}`;
}

export const PlanetHud: React.FC<PlanetHudProps> = ({
  telemetry,
  selectedBlock,
  dockCollapsed,
  muted,
  landmarks,
  onSelectBlock,
  onSetCameraMode,
  onToggleDock,
  onOpenWorldMap,
  onToggleMute,
  onPause,
  onPlaceOrDig,
  onStampWatchtower,
  onSunAngleChange,
  onTeleportLandmark,
}) => {
  const alt = formatAltitude(telemetry.altitudeMeters);
  const faceName = CUBE_FACES[telemetry.cubeFaceId]?.name ?? '+X';
  const activeBlockMeta = BUILDABLE_BLOCKS.find((b) => b.id === selectedBlock) ?? BUILDABLE_BLOCKS[0];

  const blurOnClick = (fn: () => void) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    fn();
  };

  return (
    <div className="fixed inset-0 z-10 pointer-events-none">
      {/* Top-Left Compact Planetary Cartography Readout (unboxed tabular numerals, zero pills) */}
      <div
        className="fixed top-4 left-4 pointer-events-auto px-4 py-3 rounded-md border border-[rgba(229,184,105,0.24)] bg-[rgba(9,13,24,0.84)] max-w-[340px]"
        data-testid="planet-telemetry-panel"
      >
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-[#b7a582]">Altitude</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-[#f6f1e6] leading-tight hud-stroke">
              {alt.value}
              <span className="ml-1 text-xs font-normal text-[#c5cedd]">{alt.unit}</span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-[0.16em] text-[#b7a582]">Biome</div>
            <div className="text-sm font-medium text-[#f3efe6] whitespace-nowrap">
              {telemetry.biomeName}
            </div>
          </div>
        </div>

        <div className="mt-2 pt-2 border-t border-[rgba(243,239,230,0.1)] flex items-center flex-wrap gap-x-2.5 gap-y-1 text-[11px] font-mono tabular-nums text-[#b8c4d8]">
          <span data-testid="telemetry-coords">
            {formatCoord(telemetry.latDeg, 'N', 'S')} · {formatCoord(telemetry.lonDeg, 'E', 'W')}
          </span>
          <span aria-hidden="true" className="opacity-35">/</span>
          <span>{Math.round(telemetry.temperatureC)}°C</span>
        </div>

        <div className="mt-1 flex items-center gap-2 text-[11px] font-mono tabular-nums text-[#8d9cb4]">
          <span>Face {faceName}</span>
          <span aria-hidden="true" className="opacity-35">·</span>
          <span>LOD {telemetry.maxActiveLod}</span>
          <span aria-hidden="true" className="opacity-35">·</span>
          <span data-testid="telemetry-blocks">
            {telemetry.modifiedBlocks.toLocaleString('en-US')} Blocks
          </span>
        </div>
      </div>

      {/* Top-Right Compact Utility Icon Buttons (World Map [M], Mute [N], Pause [P]) */}
      <div className="fixed top-4 right-4 pointer-events-auto flex items-center gap-2">
        <button
          type="button"
          tabIndex={-1}
          onClick={blurOnClick(onOpenWorldMap)}
          aria-label="Open World Map (M)"
          title="World Map (M)"
          className="h-10 px-3 flex items-center gap-2 rounded-md border border-[rgba(229,184,105,0.28)] bg-[rgba(9,13,24,0.86)] hover:bg-[rgba(20,29,49,0.95)] text-xs font-medium text-[#f3efe6] transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <MapIcon className="w-4 h-4 text-[#e5b869]" />
          <span className="hidden sm:inline">World Map</span>
          <span className="font-mono text-[10px] text-[#9aa7bc]">M</span>
        </button>

        <button
          type="button"
          tabIndex={-1}
          onClick={blurOnClick(onToggleMute)}
          aria-label={muted ? 'Unmute Sound (N)' : 'Mute Sound (N)'}
          title={muted ? 'Unmute Sound (N)' : 'Mute Sound (N)'}
          className="w-10 h-10 flex items-center justify-center rounded-md border border-[rgba(243,239,230,0.16)] bg-[rgba(9,13,24,0.86)] hover:bg-[rgba(20,29,49,0.95)] text-[#e5e9f0] transition-colors cursor-pointer shrink-0"
        >
          {muted ? <VolumeX className="w-4 h-4 text-[#9aa7bc]" /> : <Volume2 className="w-4 h-4 text-[#e5b869]" />}
        </button>

        <button
          type="button"
          tabIndex={-1}
          onClick={blurOnClick(onPause)}
          aria-label="Pause Menu (P)"
          title="Pause (P / Esc)"
          className="w-10 h-10 flex items-center justify-center rounded-md border border-[rgba(243,239,230,0.16)] bg-[rgba(9,13,24,0.86)] hover:bg-[rgba(20,29,49,0.95)] text-[#e5e9f0] transition-colors cursor-pointer shrink-0"
        >
          <Pause className="w-4 h-4" />
        </button>
      </div>

      {/* Center Gaze Crosshair in Walk / Fly Mode */}
      {telemetry.cameraMode !== 'orbit' && (
        <div
          aria-hidden="true"
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none flex flex-col items-center"
        >
          <svg width="24" height="24" viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="2.2" fill="#f4c465" stroke="#050811" strokeWidth="1.2" />
            <path d="M12 3V7 M12 17V21 M3 12H7 M17 12H21" stroke="#f6f1e6" strokeWidth="1.4" strokeLinecap="round" opacity="0.82" />
          </svg>
        </div>
      )}

      {/* Unified Collapsible Bottom Control Dock (Zero Viewport Occlusion) */}
      <div
        className="fixed bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none transition-transform duration-200"
        style={{ maxWidth: 'min(1080px, 96vw)' }}
      >
        <button
          type="button"
          tabIndex={-1}
          onClick={blurOnClick(onToggleDock)}
          aria-expanded={!dockCollapsed}
          aria-label={dockCollapsed ? 'Show Controls (H)' : 'Hide Controls (H)'}
          className="pointer-events-auto mb-1 px-2.5 py-0.5 rounded-md border border-[rgba(229,184,105,0.25)] bg-[rgba(9,13,24,0.88)] hover:bg-[rgba(19,28,46,0.95)] text-[11px] font-medium text-[#d8c7a3] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          {dockCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Show Controls</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>Hide Controls</span>
            </>
          )}
        </button>

        {!dockCollapsed && (
          <div className="pointer-events-auto w-full px-3 py-2 rounded-lg border border-[rgba(229,184,105,0.24)] bg-[rgba(9,13,24,0.90)] flex flex-col gap-1.5">
            {/* Row 1: Camera Mode Switcher + Voxel Castle Palette + Direct Build Actions */}
            <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2">
              {/* Camera Mode Segmented Control */}
              <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-[rgba(255,255,255,0.05)] border border-[rgba(255,255,255,0.08)] shrink-0">
                {(
                  [
                    { id: 'walk', label: 'Walk', icon: Footprints },
                    { id: 'fly', label: 'Fly', icon: Wind },
                    { id: 'orbit', label: 'Orbit', icon: Globe },
                  ] as const
                ).map(({ id, label, icon: Icon }) => {
                  const active = telemetry.cameraMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      tabIndex={-1}
                      onClick={blurOnClick(() => onSetCameraMode(id))}
                      aria-pressed={active}
                      className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#e5b869] text-[#090d18] font-semibold'
                          : 'text-[#cbd4e1] hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Voxel Material Hotbar (1..5) */}
              <div className="flex items-center gap-1" role="group" aria-label="Castle Voxel Palette">
                {BUILDABLE_BLOCKS.map((blk) => {
                  const active = selectedBlock === blk.id;
                  return (
                    <button
                      key={blk.id}
                      type="button"
                      tabIndex={-1}
                      onClick={blurOnClick(() => onSelectBlock(blk.id))}
                      aria-pressed={active}
                      aria-label={`${blk.name} [${blk.hotkey}]`}
                      title={`${blk.name} — ${blk.role} [${blk.hotkey}]`}
                      className={`px-2 py-1 rounded border text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'border-[#e5b869] bg-[rgba(229,184,105,0.18)] text-[#f6f1e6]'
                          : 'border-[rgba(255,255,255,0.1)] bg-[rgba(255,255,255,0.03)] text-[#aebacc] hover:border-[rgba(255,255,255,0.26)]'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-[2px] border border-black/40 shrink-0"
                        style={{ backgroundColor: blk.swatchHex }}
                      />
                      <span className="hidden xl:inline">{blk.name}</span>
                      <span className="font-mono text-[10px] opacity-65">{blk.hotkey}</span>
                    </button>
                  );
                })}
              </div>

              {/* Direct Build Actions (Work cleanly by click or keyboard) */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={telemetry.cameraMode === 'orbit'}
                  onClick={blurOnClick(onPlaceOrDig)}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-[rgba(229,184,105,0.16)] hover:bg-[rgba(229,184,105,0.28)] disabled:opacity-40 disabled:cursor-not-allowed border border-[rgba(229,184,105,0.36)] text-[#f3dfba] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {selectedBlock === BlockId.Air ? (
                    <Pickaxe className="w-3.5 h-3.5" />
                  ) : (
                    <Hammer className="w-3.5 h-3.5" />
                  )}
                  <span>{selectedBlock === BlockId.Air ? 'Dig' : 'Place Block'}</span>
                </button>

                <button
                  type="button"
                  tabIndex={-1}
                  onClick={blurOnClick(onStampWatchtower)}
                  title="Stamp a 5×5×8 crenellated Watchtower ahead"
                  className="px-2.5 py-1 rounded text-xs font-medium bg-[rgba(255,255,255,0.06)] hover:bg-[rgba(255,255,255,0.13)] border border-[rgba(255,255,255,0.14)] text-[#e8edf5] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <TowerControl className="w-3.5 h-3.5 text-[#e5b869]" />
                  <span>Watchtower</span>
                </button>
              </div>
            </div>

            {/* Row 2: Landmarks Quick-Travel + Sun Angle Slider + Active Tool Readout */}
            <div className="pt-1.5 border-t border-[rgba(243,239,230,0.09)] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Compass className="w-3.5 h-3.5 text-[#b7a582] shrink-0" aria-hidden="true" />
                {landmarks.map((lm) => (
                  <button
                    key={lm.id}
                    type="button"
                    tabIndex={-1}
                    onClick={blurOnClick(() => onTeleportLandmark(lm))}
                    className="px-2 py-1 rounded text-[11px] text-[#c5cedd] hover:text-[#f6f1e6] hover:bg-[rgba(255,255,255,0.07)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {lm.name}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3">
                <label className="flex items-center gap-2 text-[11px] text-[#aebacc] whitespace-nowrap">
                  <Sun className="w-3.5 h-3.5 text-[#e5b869]" aria-hidden="true" />
                  <span>Sun</span>
                  <input
                    type="range"
                    min={0}
                    max={359}
                    value={telemetry.sunAngleDeg}
                    onChange={(e) => onSunAngleChange(Number(e.target.value))}
                    aria-label="Solar longitude angle"
                    className="planet-range w-24"
                  />
                  <span className="font-mono tabular-nums w-8 text-right">{telemetry.sunAngleDeg}°</span>
                </label>

                <span className="hidden lg:inline text-[11px] text-[#8d9cb4] whitespace-nowrap">
                  {activeBlockMeta.name} · {activeBlockMeta.role}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
