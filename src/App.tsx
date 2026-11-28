import { useCallback, useEffect, useRef, useState } from 'react';
import { Biome, type PlanetLandmark } from './planet/earthTerrain';
import { DEFAULT_PLANET_CONFIG, type Vec3d } from './planet/planetMath';
import { BUILDABLE_BLOCKS, BlockId } from './planet/voxelWorld';
import {
  type AppStateMode,
  type CameraMode,
  PlanetSceneEngine,
  type PlanetTelemetry,
} from './scene/PlanetSceneEngine';
import { TitleOverlay } from './components/TitleOverlay';
import { PlanetHud } from './components/PlanetHud';
import { WorldMapModal } from './components/WorldMapModal';
import { PauseModal } from './components/PauseModal';

const INITIAL_TELEMETRY: PlanetTelemetry = {
  appState: 'title',
  cameraMode: 'walk',
  latDeg: 24.8,
  lonDeg: 62.3,
  altitudeMeters: 820_000_000,
  biomeName: 'Emerald Plains',
  biomeId: Biome.Grassland,
  temperatureC: 17,
  cubeFaceId: 4,
  maxActiveLod: 1,
  activeQuadChunks: 24,
  modifiedBlocks: 0,
  modifiedChunks: 0,
  grounded: true,
  swimming: false,
  worldSeed: DEFAULT_PLANET_CONFIG.worldSeed,
  sunAngleDeg: 35,
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PlanetSceneEngine | null>(null);

  const [telemetry, setTelemetry] = useState<PlanetTelemetry>(INITIAL_TELEMETRY);
  const [landmarks, setLandmarks] = useState<PlanetLandmark[]>([]);
  const [selectedBlock, setSelectedBlock] = useState<BlockId>(BlockId.CastleStone);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [worldMapOpen, setWorldMapOpen] = useState(false);
  const [muted, setMuted] = useState(false);

  // Keep latest UI flags readable inside global keyboard shortcut handler
  const stateRef = useRef({
    appState: telemetry.appState as AppStateMode,
    cameraMode: telemetry.cameraMode as CameraMode,
    worldMapOpen,
    muted,
  });
  stateRef.current = {
    appState: telemetry.appState,
    cameraMode: telemetry.cameraMode,
    worldMapOpen,
    muted,
  };

  // Mount Three.js engine once inside isolated sibling container (never torn down by React HUD updates)
  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    document.body.dataset.state = 'title';
    const engine = new PlanetSceneEngine(mountEl, (nextTelemetry) => {
      setTelemetry(nextTelemetry);
    });
    engineRef.current = engine;
    setLandmarks(engine.landmarks);

    // Support ?autostart=1 for immediate landing into walkable surface
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      const modeParam = params.get('mode');
      const initialMode: CameraMode =
        modeParam === 'orbit' || modeParam === 'fly' ? modeParam : 'walk';
      engine.startGame(initialMode);
    }

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleStart = useCallback((mode: CameraMode = 'walk') => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setWorldMapOpen(false);
    engineRef.current?.startGame(mode);
  }, []);

  const handleSelectBlock = useCallback((id: BlockId) => {
    setSelectedBlock(id);
    engineRef.current?.setSelectedBlock(id);
  }, []);

  const handleSetCameraMode = useCallback((mode: CameraMode) => {
    engineRef.current?.setCameraMode(mode);
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      engineRef.current?.setMuted(next);
      return next;
    });
  }, []);

  const handlePause = useCallback(() => {
    setWorldMapOpen(false);
    engineRef.current?.setAppState('paused');
  }, []);

  const handleResume = useCallback(() => {
    engineRef.current?.setAppState('playing');
  }, []);

  const handleTeleportDir = useCallback((dir: Vec3d) => {
    engineRef.current?.teleportToUnitDir(dir, true);
  }, []);

  const handleTeleportLandmark = useCallback((landmark: PlanetLandmark) => {
    engineRef.current?.teleportToUnitDir(landmark.dir, true);
  }, []);

  // Global keyboard shortcuts (Title Enter/Space, 1-5 hotbar, F mode cycle, M World Map, H dock, N mute, P/Esc pause)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const cur = stateRef.current;

      if (cur.appState === 'title') {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          handleStart('walk');
        }
        return;
      }

      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        if (cur.worldMapOpen) {
          setWorldMapOpen(false);
        } else if (cur.appState === 'playing') {
          engineRef.current?.setAppState('paused');
        } else if (cur.appState === 'paused') {
          engineRef.current?.setAppState('playing');
        }
        return;
      }

      if (cur.appState !== 'playing') return;

      if (e.code === 'KeyM') {
        e.preventDefault();
        setWorldMapOpen((v) => !v);
      } else if (e.code === 'KeyH') {
        e.preventDefault();
        setDockCollapsed((v) => !v);
      } else if (e.code === 'KeyN') {
        e.preventDefault();
        handleToggleMute();
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        const next: CameraMode =
          cur.cameraMode === 'walk' ? 'fly' : cur.cameraMode === 'fly' ? 'orbit' : 'walk';
        engineRef.current?.setCameraMode(next);
      } else if (e.code === 'KeyE') {
        e.preventDefault();
        engineRef.current?.performBlockAction();
      } else if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.replace('Digit', '')) - 1;
        if (idx >= 0 && idx < BUILDABLE_BLOCKS.length) {
          handleSelectBlock(BUILDABLE_BLOCKS[idx].id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSelectBlock, handleStart, handleToggleMute]);

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#050811]">
      {/* Isolated WebGL Viewport Container */}
      <div
        ref={canvasMountRef}
        className="fixed inset-0 w-full h-full"
        aria-label="3D 1,000,000 km Spherical Planet Viewport"
      />

      {telemetry.appState === 'title' && <TitleOverlay onStart={handleStart} />}

      {telemetry.appState === 'playing' && (
        <PlanetHud
          telemetry={telemetry}
          selectedBlock={selectedBlock}
          dockCollapsed={dockCollapsed}
          muted={muted}
          landmarks={landmarks}
          onSelectBlock={handleSelectBlock}
          onSetCameraMode={handleSetCameraMode}
          onToggleDock={() => setDockCollapsed((v) => !v)}
          onOpenWorldMap={() => setWorldMapOpen(true)}
          onToggleMute={handleToggleMute}
          onPause={handlePause}
          onPlaceOrDig={() => engineRef.current?.performBlockAction()}
          onStampWatchtower={() => engineRef.current?.stampWatchtowerAhead()}
          onSunAngleChange={(deg) => engineRef.current?.setSunAngleDegrees(deg)}
          onTeleportLandmark={handleTeleportLandmark}
        />
      )}

      {telemetry.appState === 'playing' && worldMapOpen && (
        <WorldMapModal
          cfg={engineRef.current?.cfg ?? DEFAULT_PLANET_CONFIG}
          landmarks={landmarks}
          playerLatDeg={telemetry.latDeg}
          playerLonDeg={telemetry.lonDeg}
          onSelectLocation={handleTeleportDir}
          onClose={() => setWorldMapOpen(false)}
        />
      )}

      {telemetry.appState === 'paused' && (
        <PauseModal
          telemetry={telemetry}
          onResume={handleResume}
          onReturnCitadel={() => {
            if (landmarks[0]) {
              engineRef.current?.teleportToUnitDir(landmarks[0].dir, true);
            }
            engineRef.current?.setAppState('playing');
          }}
          onResetEdits={() => {
            engineRef.current?.resetCastleEdits();
            engineRef.current?.setAppState('playing');
          }}
          onBackToTitle={() => {
            setWorldMapOpen(false);
            engineRef.current?.setAppState('title');
          }}
        />
      )}
    </main>
  );
}
