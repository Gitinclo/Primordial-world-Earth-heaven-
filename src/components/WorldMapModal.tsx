import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import {
  type PlanetLandmark,
  sampleEarthPlanet,
} from '../planet/earthTerrain';
import {
  type PlanetConfig,
  type Vec3d,
  unitSphereToLatLon,
  worldMapUVToUnitSphere,
} from '../planet/planetMath';

interface WorldMapModalProps {
  cfg: PlanetConfig;
  landmarks: PlanetLandmark[];
  playerLatDeg: number;
  playerLonDeg: number;
  onSelectLocation: (dir: Vec3d) => void;
  onClose: () => void;
}

const MAP_W = 540;
const MAP_H = 270;

export const WorldMapModal: React.FC<WorldMapModalProps> = ({
  cfg,
  landmarks,
  playerLatDeg,
  playerLonDeg,
  onSelectLocation,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(MAP_W, MAP_H);
    const data = img.data;

    for (let y = 0; y < MAP_H; y++) {
      const v = (y + 0.5) / MAP_H;
      for (let x = 0; x < MAP_W; x++) {
        const u = (x + 0.5) / MAP_W;
        const dir = worldMapUVToUnitSphere(u, v);
        const sample = sampleEarthPlanet(dir, cfg, false);

        // Subtle topographic elevation shading
        const shade =
          sample.elevationMeters >= 0
            ? 0.88 + Math.min(0.26, sample.elevationMeters / 16_000)
            : 0.78 + Math.max(-0.22, sample.elevationMeters / 22_000);

        const idx = (y * MAP_W + x) * 4;
        data[idx] = Math.min(255, Math.max(0, Math.round(sample.color[0] * shade)));
        data[idx + 1] = Math.min(255, Math.max(0, Math.round(sample.color[1] * shade)));
        data[idx + 2] = Math.min(255, Math.max(0, Math.round(sample.color[2] * shade)));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Cartographic graticule lines (every 30 deg)
    ctx.strokeStyle = 'rgba(243, 239, 230, 0.14)';
    ctx.lineWidth = 1;
    for (let lon = -150; lon <= 150; lon += 30) {
      const gx = ((lon + 180) / 360) * MAP_W;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, MAP_H);
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const gy = (0.5 - lat / 180) * MAP_H;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(MAP_W, gy);
      ctx.stroke();
    }
  }, [cfg]);

  const handleMapClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const dir = worldMapUVToUnitSphere(u, v);
    onSelectLocation(dir);
    onClose();
  };

  const playerU = (playerLonDeg + 180) / 360;
  const playerV = 0.5 - playerLatDeg / 180;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Equirectangular World Map"
      className="fixed inset-0 z-30 flex items-center justify-center p-4 bg-[rgba(4,7,16,0.78)]"
    >
      <div className="w-full max-w-3xl rounded-lg border border-[rgba(229,184,105,0.3)] bg-[#0b101d] p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-4 pb-3 border-b border-[rgba(243,239,230,0.1)]">
          <div>
            <h2
              className="text-xl font-bold text-[#f6f1e6]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Planetary Atlas
            </h2>
            <p className="text-xs text-[#9aa7bc] mt-0.5">
              Click anywhere on the 1,000,000 km equirectangular projection to descend immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close World Map"
            className="w-9 h-9 flex items-center justify-center rounded-md border border-[rgba(255,255,255,0.14)] text-[#cbd4e1] hover:text-white hover:bg-[rgba(255,255,255,0.08)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative mt-4 rounded-md overflow-hidden border border-[rgba(229,184,105,0.22)]">
          <canvas
            ref={canvasRef}
            width={MAP_W}
            height={MAP_H}
            onClick={handleMapClick}
            data-testid="world-map-canvas"
            className="w-full h-auto block cursor-crosshair"
          />

          {/* Landmark markers */}
          {landmarks.map((lm) => {
            const ll = unitSphereToLatLon(lm.dir);
            const labelPosClass =
              ll.mapU > 0.8
                ? 'right-0'
                : ll.mapU < 0.2
                  ? 'left-0'
                  : 'left-1/2 -translate-x-1/2';
            const labelVertClass = ll.mapV < 0.12 ? 'top-4' : 'top-4';
            return (
              <button
                key={lm.id}
                type="button"
                onClick={() => {
                  onSelectLocation(lm.dir);
                  onClose();
                }}
                style={{ left: `${ll.mapU * 100}%`, top: `${ll.mapV * 100}%` }}
                className="absolute -translate-x-1/2 -translate-y-1/2 group cursor-pointer"
                aria-label={`Teleport to ${lm.name}`}
              >
                <span className="block w-3 h-3 rotate-45 bg-[#e5b869] border border-[#090d18]" />
                <span
                  className={`absolute ${labelPosClass} ${labelVertClass} px-1.5 py-0.5 rounded bg-[rgba(9,13,24,0.92)] text-[10px] font-medium text-[#f3efe6] whitespace-nowrap border border-[rgba(229,184,105,0.3)]`}
                >
                  {lm.name}
                </span>
              </button>
            );
          })}

          {/* Current player reticle */}
          <div
            aria-hidden="true"
            style={{ left: `${playerU * 100}%`, top: `${playerV * 100}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
          >
            <span className="block w-4 h-4 rounded-full border-2 border-white bg-[rgba(56,189,248,0.45)]" />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-[#9aa7bc]">
          <span>
            Current Position: {Math.abs(playerLatDeg).toFixed(2)}° {playerLatDeg >= 0 ? 'N' : 'S'} ·{' '}
            {Math.abs(playerLonDeg).toFixed(2)}° {playerLonDeg >= 0 ? 'E' : 'W'}
          </span>
          <span>Seed #{cfg.worldSeed} · Surface Area 3.14 × 10¹² km²</span>
        </div>
      </div>
    </div>
  );
};
