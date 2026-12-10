import {
  type CameraMode,
  type DayNightMode,
  PARK_MODEL_META,
  type TurnSignalState,
  type VehicleLiveryType,
  type VehicleModelType,
  type WeatherMode
} from '@render/index';
import type { PoleDewireReason, SimSnapshot } from '@shared/index';

export interface DebugHudCallbacks {
  readonly onCycleCamera: () => void;
  readonly onTopDownCamera?: () => void;
  readonly onToggleDoors: () => void;
  readonly onToggleHandbrake?: () => void;
  readonly onToggleReverse?: () => void;
  readonly onToggleFullscreen?: () => void;
  readonly onToggleTouchControls?: () => void;
  readonly onToggleShadows?: () => void;
  readonly onToggleSound?: () => void;
  readonly onToggleHeadlights?: () => void;
  readonly onToggleWipers?: () => void;
  readonly onToggleTurnSignalLeft?: () => void;
  readonly onToggleTurnSignalRight?: () => void;
  readonly onToggleModel?: () => VehicleModelType;
  readonly onToggleLivery?: () => VehicleLiveryType;
  readonly onToggleDayNight?: () => DayNightMode;
  readonly onToggleWeather?: () => WeatherMode;
  readonly onInspectMeshes?: () => readonly string[];
  readonly onTestSound?: () => void;
  readonly onReattachPoles: () => void;
  readonly onLowerPoles?: () => void;
  readonly onResetVehicle: () => void;
  readonly onToggleTutorial?: () => void;
  readonly onToggleMirrors?: () => void;
  readonly onOpenGarage?: () => void;
  /** Возврат в главное меню (остановка симуляции, повторный выбор рейса). */
  readonly onBackToMenu?: () => void;
  readonly onFinishShift?: () => void;
  readonly onMaxWear?: () => void;
  readonly onToggleMinimap?: () => void;
  readonly onToggleFreeRoam?: () => void;
  readonly onToggleInteriorLight?: () => void;
}

export interface HudPerfInfo {
  readonly shadowsEnabled: boolean;
  readonly geometries: number;
  readonly textures: number;
  readonly calls: number;
  readonly triangles?: number;
  readonly programs?: number;
  readonly roadsideInstances?: number;
}

export interface DebugHudOptions {
  readonly debugHudEnabled?: boolean;
  readonly inspectMode?: boolean;
  /** false — HUD полностью скрыт (остаётся только data-инспектор). */
  readonly visible?: boolean;
  /** false — телеметрия (скорость/деньги/пассажиры) скрыта, кнопки остаются. */
  readonly telemetryVisible?: boolean;
}

export interface RoadsideMeasurementSummary {
  readonly avgDrawCalls: number;
  readonly maxDrawCalls: number;
  readonly avgFps: number;
  readonly minFps: number;
  readonly maxTriangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly programs: number;
  readonly roadsideInstances: number;
}

export interface RollingFpsStats {
  readonly avg: number;
  readonly min: number;
  readonly max: number;
}

export const ROADSIDE_MEASURE_DURATION_MS = 60_000;
export const ROADSIDE_MEASURE_SAMPLE_INTERVAL_MS = 100;
export const ROADSIDE_ROLLING_WINDOW_MS = 60_000;

export function formatRoadsideMeasurementSummary(summary: RoadsideMeasurementSummary): string {
  return [
    '=== ROADSIDE MEASUREMENT (60s) ===',
    `draw calls: avg ${Math.round(summary.avgDrawCalls)} / max ${Math.round(summary.maxDrawCalls)}`,
    `FPS:       avg ${Math.round(summary.avgFps)} / min ${Math.round(summary.minFps)}`,
    `triangles: max ${Math.round(summary.maxTriangles)}`,
    `geometries: ${summary.geometries}   textures: ${summary.textures}   programs: ${summary.programs}`,
    `roadside instances: ${summary.roadsideInstances}`,
    '=================================='
  ].join('\n');
}

/**
 * Трекер rolling-window FPS (60 с) и 60-секундного замера (шаг 100 мс) без DOM-зависимостей.
 */
export class RoadsideMeasurementTracker {
  private readonly rollingSamples: Array<{ tsMs: number; fps: number }> = [];
  private rollingStartIdx = 0;
  private rollingFrames = 0;
  private rollingLastWindowMs = 0;

  private state: 'idle' | 'running' | 'completed' = 'idle';
  private measureStartMs = 0;
  private measureLastSampleMs = 0;
  private measureFrames = 0;
  private sampleCount = 0;
  private callsSum = 0;
  private callsMax = 0;
  private fpsSum = 0;
  private fpsMin = Number.POSITIVE_INFINITY;
  private trianglesMax = 0;
  private summary: RoadsideMeasurementSummary | null = null;

  public startMeasurement(nowMs: number): void {
    this.state = 'running';
    this.measureStartMs = nowMs;
    this.measureLastSampleMs = nowMs;
    this.measureFrames = 0;
    this.sampleCount = 0;
    this.callsSum = 0;
    this.callsMax = 0;
    this.fpsSum = 0;
    this.fpsMin = Number.POSITIVE_INFINITY;
    this.trianglesMax = 0;
    this.summary = null;
  }

  public resetMeasurement(): void {
    this.state = 'idle';
    this.measureFrames = 0;
    this.sampleCount = 0;
    this.summary = null;
  }

  public getState(): 'idle' | 'running' | 'completed' {
    return this.state;
  }

  public getRemainingSec(nowMs: number): number {
    if (this.state !== 'running') return 0;
    return Math.max(
      0,
      Math.ceil((ROADSIDE_MEASURE_DURATION_MS - (nowMs - this.measureStartMs)) / 1000)
    );
  }

  public getSummary(): RoadsideMeasurementSummary | null {
    return this.summary;
  }

  public getRollingFps(): RollingFpsStats {
    const activeCount = this.rollingSamples.length - this.rollingStartIdx;
    if (activeCount <= 0) {
      return { avg: 0, min: 0, max: 0 };
    }
    let sum = 0;
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    for (let i = this.rollingStartIdx; i < this.rollingSamples.length; i++) {
      const fps = this.rollingSamples[i]!.fps;
      sum += fps;
      if (fps < min) min = fps;
      if (fps > max) max = fps;
    }
    return {
      avg: sum / activeCount,
      min: Number.isFinite(min) ? min : 0,
      max
    };
  }

  public recordFrame(nowMs: number, perfInfo?: HudPerfInfo): void {
    this.rollingFrames += 1;
    if (this.rollingLastWindowMs === 0) {
      this.rollingLastWindowMs = nowMs;
    } else if (nowMs - this.rollingLastWindowMs >= 500) {
      const fps = (this.rollingFrames * 1000) / (nowMs - this.rollingLastWindowMs);
      this.rollingSamples.push({ tsMs: nowMs, fps });
      this.rollingFrames = 0;
      this.rollingLastWindowMs = nowMs;

      const cutoff = nowMs - ROADSIDE_ROLLING_WINDOW_MS;
      while (
        this.rollingStartIdx < this.rollingSamples.length &&
        this.rollingSamples[this.rollingStartIdx]!.tsMs < cutoff
      ) {
        this.rollingStartIdx += 1;
      }
      if (this.rollingStartIdx > 64 && this.rollingStartIdx * 2 > this.rollingSamples.length) {
        this.rollingSamples.splice(0, this.rollingStartIdx);
        this.rollingStartIdx = 0;
      }
    }

    if (this.state !== 'running') return;
    this.measureFrames += 1;

    const calls = perfInfo?.calls ?? 0;
    const triangles = perfInfo?.triangles ?? 0;

    if (nowMs - this.measureLastSampleMs >= ROADSIDE_MEASURE_SAMPLE_INTERVAL_MS) {
      const dtSec = (nowMs - this.measureLastSampleMs) / 1000;
      const sampleFps = dtSec > 0 ? this.measureFrames / dtSec : 0;
      this.sampleCount += 1;
      this.callsSum += calls;
      if (calls > this.callsMax) this.callsMax = calls;
      this.fpsSum += sampleFps;
      if (sampleFps < this.fpsMin) this.fpsMin = sampleFps;
      if (triangles > this.trianglesMax) this.trianglesMax = triangles;

      this.measureFrames = 0;
      this.measureLastSampleMs = nowMs;
    }

    if (nowMs - this.measureStartMs >= ROADSIDE_MEASURE_DURATION_MS) {
      if (this.sampleCount === 0) {
        const dtSec = (nowMs - this.measureLastSampleMs) / 1000;
        const sampleFps = dtSec > 0 ? this.measureFrames / dtSec : 0;
        this.sampleCount = 1;
        this.callsSum = calls;
        this.callsMax = calls;
        this.fpsSum = sampleFps;
        this.fpsMin = sampleFps;
        this.trianglesMax = triangles;
      }

      this.summary = {
        avgDrawCalls: this.callsSum / this.sampleCount,
        maxDrawCalls: this.callsMax,
        avgFps: this.fpsSum / this.sampleCount,
        minFps: Number.isFinite(this.fpsMin) ? this.fpsMin : 0,
        maxTriangles: this.trianglesMax,
        geometries: perfInfo?.geometries ?? 0,
        textures: perfInfo?.textures ?? 0,
        programs: perfInfo?.programs ?? 0,
        roadsideInstances: perfInfo?.roadsideInstances ?? 0
      };
      this.state = 'completed';
    }
  }
}

export function isDebugHudQueryEnabled(search: string): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get('debug') === '1';
}

export function isInspectModeQueryEnabled(search: string): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get('inspect') === '1';
}

const CAMERA_MODE_LABELS: Record<CameraMode, string> = {
  chase: 'Chase',
  'free-look': 'Free',
  cockpit: 'Cab',
  'top-down': 'Top'
};

const ICON_TURN_LEFT =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>';
const ICON_TURN_RIGHT =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';
const ICON_HEADLIGHTS =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h5a6 6 0 0 1 0 12H9V6z"/><path d="M4 9h3"/><path d="M3 12h4"/><path d="M4 15h3"/></svg>';
const ICON_WIPERS =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15a11 11 0 0 1 18 0"/><path d="M12 18 6 7"/><circle cx="12" cy="18" r="1.5" fill="currentColor"/></svg>';
const ICON_DOORS =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><line x1="12" y1="3" x2="12" y2="21"/></svg>';
const ICON_POLES =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
const ICON_HANDBRAKE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M10 17V7h3a3 3 0 0 1 0 6h-3"/></svg>';
const ICON_GEAR_FORWARD =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4"/><path d="m5 11 7-7 7 7"/></svg>';
const ICON_GEAR_REVERSE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16"/><path d="m19 13-7 7-7-7"/></svg>';
const ICON_CAMERA =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';
const ICON_SOUND =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const ICON_FULLSCREEN =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/></svg>';
const ICON_BUS =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M16 6v6"/><path d="M2 12h20"/><path d="M6 18h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2Z"/></svg>';
const ICON_RESET =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
const ICON_MORE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/><circle cx="5" cy="12" r="1.5"/></svg>';
const ICON_TUTORIAL =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>';
const ICON_MIRRORS =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="7" height="14" rx="2"/><rect x="14" y="5" width="7" height="14" rx="2"/></svg>';
const ICON_GARAGE =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-6 9 6v11a1 1 0 0 1-1 1h-3v-7H7v7H4a1 1 0 0 1-1-1z"/></svg>';
const ICON_MENU =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg>';
const ICON_SHIFT =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
const ICON_MAP =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"/><line x1="8" y1="2" x2="8" y2="18"/><line x1="16" y1="6" x2="16" y2="22"/></svg>';
const ICON_FREE_ROAM =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>';
const ICON_GEAR =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>';

function ensureHudStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById('trolley-hud-glass-styles')) return;
  const style = document.createElement('style');
  style.id = 'trolley-hud-glass-styles';
  style.textContent = `
    .hud-glass-panel {
      background: rgba(0, 0, 0, 0.2);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #f8fafc;
    }
    .hud-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-width: 24px;
      height: 24px;
      padding: 0 5px;
      border-radius: 3px;
      background: rgba(0, 0, 0, 0.2);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      border: 1px solid rgba(255, 255, 255, 0.12);
      color: #e2e8f0;
      font-family: inherit;
      font-size: 10px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 90ms ease, background 150ms ease, border-color 150ms ease, color 150ms ease;
    }
    .hud-icon-btn:active {
      transform: scale(0.94);
    }
    .hud-icon-btn.active {
      background: rgba(14, 165, 233, 0.34);
      border-color: rgba(56, 189, 248, 0.72);
      color: #e0f2fe;
    }
    .hud-icon-btn.active-amber {
      background: rgba(249, 115, 22, 0.38);
      border-color: rgba(251, 146, 60, 0.85);
      color: #ffedd5;
      animation: hudTurnPulse 0.64s steps(2, start) infinite;
    }
    .hud-icon-btn.active-warm {
      background: rgba(234, 179, 8, 0.32);
      border-color: rgba(250, 204, 21, 0.78);
      color: #fef9c3;
    }
    @media (pointer: coarse) {
      .hud-icon-btn {
        min-width: 48px;
        min-height: 48px;
        height: 48px;
        padding: 0 10px;
        border-radius: 10px;
        font-size: 12px;
      }
      .hud-icon-btn svg { width: 18px; height: 18px; }
      .hud-top-row-touch {
        width: 100%;
        box-sizing: border-box;
        flex-wrap: nowrap !important;
        justify-content: space-between !important;
        align-items: flex-start !important;
        gap: 6px !important;
        pointer-events: none;
      }
      .hud-touch-toolbar {
        width: auto;
        flex: 0 1 auto;
        align-items: flex-end !important;
      }
      .hud-touch-controls {
        width: auto;
        max-width: 48vw;
        box-sizing: border-box;
        flex-wrap: wrap !important;
        justify-content: flex-end !important;
        align-content: flex-start;
        gap: 5px !important;
        overflow: visible;
        touch-action: none !important;
        padding: 0;
      }
      .hud-touch-corner-left {
        flex: 0 1 auto;
        max-width: 48vw;
        justify-content: flex-start !important;
        pointer-events: auto;
      }
      .hud-touch-toolbar,
      .hud-touch-toolbar > .hud-touch-controls,
      .hud-touch-more-menu {
        pointer-events: auto;
      }
      .hud-touch-controls > .hud-icon-btn {
        flex: 0 0 auto;
        touch-action: none !important;
        min-width: 48px;
        min-height: 48px;
        height: 48px;
        padding: 0 10px;
        border-radius: 11px;
        font-size: 12px;
        gap: 6px;
        background: rgba(15, 23, 42, 0.76);
        border-color: rgba(226, 232, 240, 0.28);
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.24);
      }
      .hud-touch-controls > .hud-icon-btn svg,
      .hud-touch-more-menu > .hud-icon-btn svg {
        width: 18px;
        height: 18px;
        flex: 0 0 auto;
      }
      .hud-touch-more-menu {
        max-width: min(94vw, 460px);
        max-height: calc(100vh - 100px);
        max-height: calc(100dvh - 100px);
        overflow-y: auto;
        touch-action: pan-y !important;
        gap: 6px !important;
        padding: 8px !important;
        border-radius: 12px !important;
        background: rgba(15, 23, 42, 0.94);
        -webkit-overflow-scrolling: touch;
      }
      .hud-touch-more-menu > .hud-icon-btn {
        touch-action: pan-y !important;
        min-height: 48px;
        padding: 0 12px;
        border-radius: 10px;
        font-size: 13px;
      }
    }
    @keyframes hudTurnPulse {
      0% { opacity: 1; }
      50% { opacity: 0.55; }
    }
    .hud-stop-lamp {
      padding: 0 5px;
      border-radius: 3px;
      font-size: 9px;
      font-weight: 800;
      letter-spacing: 0.04em;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(127, 29, 29, 0.25);
      color: rgba(254, 202, 202, 0.45);
      transition: all 140ms ease;
    }
    .hud-stop-lamp.active {
      background: rgba(220, 38, 38, 0.9);
      border-color: rgba(252, 165, 165, 0.95);
      color: #ffffff;
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.8);
      animation: hudTurnPulse 0.7s ease-in-out infinite;
    }
  `;
  document.head.appendChild(style);
}

/**
 * Современный игровой HUD в стиле glassmorphism.
 * Без ?debug=1 не выводит координат (pos:) и не создаёт отладочных панелей/кнопок замера памяти в DOM.
 */
export class DebugHud {
  private readonly root: HTMLDivElement;
  private readonly telemetryBar: HTMLDivElement;
  private readonly speedEl: HTMLSpanElement;
  private readonly tractionEl: HTMLSpanElement;
  private readonly gearEl: HTMLSpanElement;
  private readonly polesEl: HTMLSpanElement;
  private readonly passengersEl: HTMLSpanElement;
  private readonly ratingEl: HTMLSpanElement;
  private readonly moneyEl: HTMLSpanElement;
  private readonly scheduleEl: HTMLSpanElement;
  private readonly stopRequestLampEl: HTMLSpanElement;
  private readonly routeEl: HTMLSpanElement;

  private readonly turnLeftBtn: HTMLButtonElement;
  private readonly turnRightBtn: HTMLButtonElement;
  private readonly headlightsBtn: HTMLButtonElement;
  private readonly wipersBtn: HTMLButtonElement;
  private readonly doorsBtn: HTMLButtonElement;
  private readonly polesBtn: HTMLButtonElement;
  private readonly handbrakeBtn: HTMLButtonElement;
  private readonly reverseBtn: HTMLButtonElement;
  private readonly modelBtn: HTMLButtonElement;
  private readonly cameraBtn: HTMLButtonElement;
  private readonly moreBtn: HTMLButtonElement;
  private readonly moreMenuEl: HTMLDivElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly tutorialBtn: HTMLButtonElement;
  private readonly garageBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly throttleBarFill: HTMLSpanElement;
  private readonly finishShiftBtn: HTMLButtonElement;
  private readonly minimapBtn: HTMLButtonElement;
  private readonly freeRoamBtn: HTMLButtonElement;
  private readonly interiorLightBtn: HTMLButtonElement;
  private readonly mirrorsBtn: HTMLButtonElement;
  private moreMenuOpen = false;
  private freeRoamActive = false;

  // Отладочные элементы — создаются ТОЛЬКО при ?debug=1 (debugHudEnabled === true)
  private readonly debugPanelEl: HTMLDivElement | null = null;
  private readonly debugToggleBtn: HTMLButtonElement | null = null;
  private readonly debugMenuEl: HTMLDivElement | null = null;
  private debugMenuOpen = false;
  private readonly toggleDetailsBtn: HTMLButtonElement | null = null;
  private readonly detailsEl: HTMLDivElement | null = null;
  private readonly topDownBtn: HTMLButtonElement | null = null;
  private readonly lowerPolesBtn: HTMLButtonElement | null = null;
  private readonly toggleTouchBtn: HTMLButtonElement | null = null;
  private readonly toggleShadowsBtn: HTMLButtonElement | null = null;
  private readonly toggleLiveryBtn: HTMLButtonElement | null = null;
  private readonly toggleDayNightBtn: HTMLButtonElement | null = null;
  private readonly toggleWeatherBtn: HTMLButtonElement | null = null;
  private readonly inspectMeshesBtn: HTMLButtonElement | null = null;
  private readonly testSoundBtn: HTMLButtonElement | null = null;
  private readonly maxWearBtn: HTMLButtonElement | null = null;
  private readonly roadsideMeasureBtn: HTMLButtonElement | null = null;
  private readonly roadsideMeasureEl: HTMLDivElement | null = null;

  private readonly bannerEl: HTMLDivElement;
  private readonly roadsideTracker = new RoadsideMeasurementTracker();
  private readonly debugHudEnabled: boolean;
  private readonly inspectMode: boolean;
  private readonly inspectBarEl: HTMLDivElement | null = null;
  private readonly inspectCamBtn: HTMLButtonElement | null = null;
  private readonly inspectTopDownBtn: HTMLButtonElement | null = null;
  private readonly inspectPolesBtn: HTMLButtonElement | null = null;
  private detailsOpen = false;
  private visible = true;
  private bannerUntilMs = 0;
  private fpsSamples = 0;
  private fpsLastCheckMs = 0;
  private currentFps = 0;
  private lastHudUpdateMs = 0;
  private readonly minHudUpdateIntervalMs = 100;

  public constructor(callbacks: DebugHudCallbacks, options?: DebugHudOptions) {
    ensureHudStyles();
    this.debugHudEnabled = options?.debugHudEnabled === true;
    this.inspectMode = options?.inspectMode === true;
    const hasCoarsePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    this.root = document.createElement('div');
    this.root.dataset.uiControl = 'true';
    this.root.style.position = 'fixed';
    this.root.style.top = 'max(6px, env(safe-area-inset-top))';
    this.root.style.left = 'max(6px, env(safe-area-inset-left))';
    this.root.style.right = 'max(6px, env(safe-area-inset-right))';
    this.root.style.zIndex = '1000';
    this.root.style.display = options?.visible === false ? 'none' : 'flex';
    this.root.style.flexDirection = 'column';
    this.root.style.gap = '4px';
    this.root.style.pointerEvents = 'none';
    this.root.style.fontFamily =
      '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif';

    const topRow = document.createElement('div');
    topRow.dataset.hudTopRow = 'true';
    topRow.dataset.hudLayout = hasCoarsePointer ? 'corners' : 'toolbar';
    if (hasCoarsePointer) topRow.classList.add('hud-top-row-touch');
    topRow.style.display = this.inspectMode ? 'none' : 'flex';
    topRow.style.justifyContent = 'space-between';
    topRow.style.alignItems = 'center';
    topRow.style.flexWrap = 'wrap';
    topRow.style.gap = '4px';
    this.root.appendChild(topRow);

    if (this.inspectMode) {
      this.inspectBarEl = document.createElement('div');
      this.inspectBarEl.dataset.hudControl = 'inspect-bar';
      this.inspectBarEl.dataset.uiControl = 'true';
      this.inspectBarEl.style.pointerEvents = 'auto';
      this.inspectBarEl.style.alignSelf = 'flex-end';
      this.inspectBarEl.style.display = 'flex';
      this.inspectBarEl.style.gap = '4px';

      this.inspectCamBtn = this.makeIconButton(
        ICON_CAMERA,
        'Камера',
        'Переключить камеру (C)',
        callbacks.onCycleCamera
      );
      this.inspectCamBtn.dataset.hudControl = 'inspect-camera';

      this.inspectTopDownBtn = this.makeDebugButton('Вид сверху', () =>
        callbacks.onTopDownCamera?.()
      );
      this.inspectTopDownBtn.dataset.hudControl = 'inspect-top-down';

      this.inspectPolesBtn = this.makeIconButton(
        ICON_POLES,
        'Штанги (P)',
        'Поставить штанги на провода (P)',
        callbacks.onReattachPoles
      );
      this.inspectPolesBtn.dataset.hudControl = 'inspect-poles';

      this.inspectBarEl.append(
        this.inspectCamBtn,
        this.inspectTopDownBtn,
        this.inspectPolesBtn
      );
      this.root.appendChild(this.inspectBarEl);
    }

    // 1. Левая ультракомпактная полупрозрачная панель телеметрии (БЕЗ pos и лишних отступов)
    this.telemetryBar = document.createElement('div');
    this.telemetryBar.className = 'hud-glass-panel';
    this.telemetryBar.dataset.uiControl = 'true';
    this.telemetryBar.style.pointerEvents = 'auto';
    // Чистый HUD: цифры телеметрии скрыты, кнопки навигации остаются.
    this.telemetryBar.style.display = options?.telemetryVisible === false ? 'none' : 'flex';
    this.telemetryBar.style.alignItems = 'center';
    this.telemetryBar.style.flexWrap = 'wrap';
    this.telemetryBar.style.gap = '5px';
    this.telemetryBar.style.padding = '2px 6px';
    this.telemetryBar.style.borderRadius = '3px';
    this.telemetryBar.style.fontSize = '10px';

    this.speedEl = document.createElement('span');
    this.speedEl.style.fontSize = '12px';
    this.speedEl.style.fontWeight = '800';
    this.speedEl.style.fontVariantNumeric = 'tabular-nums';
    this.speedEl.style.letterSpacing = '-0.02em';
    this.speedEl.textContent = '0 км/ч';

    this.gearEl = document.createElement('span');
    this.gearEl.style.padding = '0 4px';
    this.gearEl.style.borderRadius = '2px';
    this.gearEl.style.background = 'rgba(255,255,255,0.12)';
    this.gearEl.style.fontWeight = '700';
    this.gearEl.textContent = 'D';

    this.tractionEl = document.createElement('span');
    this.tractionEl.style.fontWeight = '700';
    this.tractionEl.textContent = '⚡ 600V';

    this.polesEl = document.createElement('span');
    this.polesEl.style.color = '#cbd5e1';
    this.polesEl.textContent = 'Л✓ П✓';

    this.passengersEl = document.createElement('span');
    this.passengersEl.dataset.hudMetric = 'passengers';
    this.passengersEl.style.color = '#e2e8f0';
    this.passengersEl.style.fontVariantNumeric = 'tabular-nums';
    this.passengersEl.textContent = 'Пассажиры: 0/50';

    this.ratingEl = document.createElement('span');
    this.ratingEl.dataset.hudMetric = 'rating';
    this.ratingEl.style.color = '#86efac';
    this.ratingEl.style.fontWeight = '700';
    this.ratingEl.style.fontVariantNumeric = 'tabular-nums';
    this.ratingEl.textContent = 'Рейт: 100%';

    this.moneyEl = document.createElement('span');
    this.moneyEl.dataset.hudMetric = 'money';
    this.moneyEl.style.color = '#fde047';
    this.moneyEl.style.fontWeight = '700';
    this.moneyEl.style.fontVariantNumeric = 'tabular-nums';
    this.moneyEl.textContent = '0 ₽';

    this.scheduleEl = document.createElement('span');
    this.scheduleEl.dataset.hudMetric = 'schedule';
    this.scheduleEl.style.color = '#86efac';
    this.scheduleEl.style.fontWeight = '700';
    this.scheduleEl.style.fontVariantNumeric = 'tabular-nums';
    this.scheduleEl.textContent = 'График +00:00';

    this.stopRequestLampEl = document.createElement('span');
    this.stopRequestLampEl.className = 'hud-stop-lamp';
    this.stopRequestLampEl.dataset.hudIndicator = 'stop-request';
    this.stopRequestLampEl.title = 'Требование остановки';
    this.stopRequestLampEl.textContent = 'СТОП';

    this.routeEl = document.createElement('span');
    this.routeEl.style.color = '#bae6fd';
    this.routeEl.style.fontSize = '10px';
    this.routeEl.textContent = '';

    // Полоска накопительной педали газа (зелёная; заполняется ~1.5 с)
    const throttleBar = document.createElement('span');
    throttleBar.title = 'Педаль газа (шкала тяги)';
    throttleBar.style.display = 'inline-flex';
    throttleBar.style.alignItems = 'center';
    throttleBar.style.width = '56px';
    throttleBar.style.height = '8px';
    throttleBar.style.borderRadius = '4px';
    throttleBar.style.background = 'rgba(15, 23, 42, 0.72)';
    throttleBar.style.border = '1px solid rgba(148, 163, 184, 0.45)';
    throttleBar.style.overflow = 'hidden';
    this.throttleBarFill = document.createElement('span');
    this.throttleBarFill.style.display = 'block';
    this.throttleBarFill.style.height = '100%';
    this.throttleBarFill.style.width = '0%';
    this.throttleBarFill.style.background = 'linear-gradient(90deg, #16a34a, #4ade80)';
    this.throttleBarFill.style.transition = 'width 0.12s linear';
    throttleBar.appendChild(this.throttleBarFill);

    this.telemetryBar.append(
      this.speedEl,
      throttleBar,
      this.gearEl,
      this.tractionEl,
      this.polesEl,
      this.passengersEl,
      this.ratingEl,
      this.moneyEl,
      this.scheduleEl,
      this.stopRequestLampEl,
      this.routeEl
    );
    topRow.appendChild(this.telemetryBar);

    // На coarse-pointer навигационные кнопки будут в левом верхнем углу,
    // действия движения — в правом. На desktop сохраняется единая панель.
    const leftCorner = document.createElement('div');
    leftCorner.dataset.uiControl = 'true';
    leftCorner.dataset.hudCorner = 'left';
    leftCorner.classList.add('hud-touch-controls', 'hud-touch-corner-left');
    leftCorner.style.display = hasCoarsePointer ? 'flex' : 'none';
    leftCorner.style.pointerEvents = 'auto';
    leftCorner.style.alignItems = 'flex-start';
    leftCorner.style.gap = '6px';

    // 2. Правая стеклянная панель: основные кнопки + сворачиваемое меню «Ещё»
    const controlsAnchor = document.createElement('div');
    controlsAnchor.dataset.uiControl = 'true';
    controlsAnchor.classList.add('hud-touch-toolbar');
    controlsAnchor.style.pointerEvents = 'auto';
    controlsAnchor.style.position = 'relative';
    controlsAnchor.style.display = 'flex';
    controlsAnchor.style.flexDirection = 'column';
    controlsAnchor.style.alignItems = 'flex-end';
    controlsAnchor.style.gap = '4px';

    const controlsWrap = document.createElement('div');
    controlsWrap.dataset.uiControl = 'true';
    controlsWrap.dataset.hudCorner = 'right';
    controlsWrap.classList.add('hud-touch-controls');
    controlsWrap.style.display = 'flex';
    controlsWrap.style.flexWrap = 'wrap';
    controlsWrap.style.justifyContent = 'flex-end';
    controlsWrap.style.gap = '3px';

    this.turnLeftBtn = this.makeIconButton(ICON_TURN_LEFT, '', 'Левый поворотник ([)', () =>
      callbacks.onToggleTurnSignalLeft?.()
    );
    this.turnLeftBtn.dataset.hudControl = 'turn-left';

    this.turnRightBtn = this.makeIconButton(ICON_TURN_RIGHT, '', 'Правый поворотник (])', () =>
      callbacks.onToggleTurnSignalRight?.()
    );
    this.turnRightBtn.dataset.hudControl = 'turn-right';

    this.doorsBtn = this.makeIconButton(ICON_DOORS, '', 'Двери (E)', callbacks.onToggleDoors);
    this.doorsBtn.dataset.hudControl = 'doors';

    this.polesBtn = this.makeIconButton(
      ICON_POLES,
      '',
      'Поставить штанги (P)',
      callbacks.onReattachPoles
    );
    this.polesBtn.dataset.hudControl = 'poles';

    this.handbrakeBtn = this.makeIconButton(
      ICON_HANDBRAKE,
      '',
      'Ручной тормоз (Space)',
      () => callbacks.onToggleHandbrake?.()
    );
    this.handbrakeBtn.dataset.hudControl = 'handbrake';

    this.reverseBtn = this.makeIconButton(
      ICON_GEAR_FORWARD,
      '',
      'Передний ход (D) / задний ход (R)',
      () => callbacks.onToggleReverse?.()
    );
    this.reverseBtn.dataset.hudControl = 'reverse';

    this.cameraBtn = this.makeIconButton(
      ICON_CAMERA,
      'Chase',
      'Режим камеры (C)',
      callbacks.onCycleCamera
    );
    this.cameraBtn.dataset.hudControl = 'camera';

    this.modelBtn = this.makeIconButton(
      ICON_BUS,
      'ЗиУ-682',
      'Сменить троллейбус (10 моделей)',
      () => {
        const next = callbacks.onToggleModel?.();
        if (next) {
          this.setVehicleModelState(next);
        }
      }
    );
    this.modelBtn.dataset.hudControl = 'cycle-model';

    this.tutorialBtn = this.makeIconButton(
      ICON_TUTORIAL,
      'Обучение',
      'Пошаговый режим обучения (4 шага)',
      () => callbacks.onToggleTutorial?.()
    );
    this.tutorialBtn.dataset.hudControl = 'tutorial';

    this.moreBtn = this.makeIconButton(ICON_MORE, 'Ещё', 'Дополнительные функции', () => {
      this.moreMenuOpen = !this.moreMenuOpen;
      this.moreMenuEl.style.display = this.moreMenuOpen ? 'flex' : 'none';
      this.moreBtn.classList.toggle('active', this.moreMenuOpen);
    });
    this.moreBtn.dataset.hudControl = 'more';

    this.moreMenuEl = document.createElement('div');
    this.moreMenuEl.className = 'hud-glass-panel hud-touch-more-menu';
    this.moreMenuEl.dataset.uiControl = 'true';
    this.moreMenuEl.dataset.hudMenu = 'more';
    this.moreMenuEl.style.display = 'none';
    this.moreMenuEl.style.flexWrap = 'wrap';
    this.moreMenuEl.style.justifyContent = 'flex-end';
    this.moreMenuEl.style.gap = '3px';
    this.moreMenuEl.style.padding = '3px';
    this.moreMenuEl.style.borderRadius = '3px';

    this.headlightsBtn = this.makeIconButton(
      ICON_HEADLIGHTS,
      'Свет',
      'Фары и свет кабины (L)',
      () => callbacks.onToggleHeadlights?.()
    );
    this.headlightsBtn.dataset.hudControl = 'headlights';
    this.headlightsBtn.classList.add('active-warm');

    this.wipersBtn = this.makeIconButton(ICON_WIPERS, 'Щётки', 'Дворники (V)', () =>
      callbacks.onToggleWipers?.()
    );
    this.wipersBtn.dataset.hudControl = 'wipers';

    this.soundBtn = this.makeIconButton(ICON_SOUND, 'Звук', 'Звук', () =>
      callbacks.onToggleSound?.()
    );
    this.soundBtn.dataset.hudControl = 'sound';

    this.mirrorsBtn = this.makeIconButton(
      ICON_MIRRORS,
      'Зеркала (UI)',
      'Экранные зеркала заднего вида (M)',
      () => callbacks.onToggleMirrors?.()
    );
    this.mirrorsBtn.dataset.hudControl = 'mirrors';

    this.interiorLightBtn = this.makeIconButton(
      ICON_HEADLIGHTS,
      'Свет салона',
      'Плафоны освещения салона',
      () => callbacks.onToggleInteriorLight?.()
    );
    this.interiorLightBtn.dataset.hudControl = 'interior-light';

    this.fullscreenBtn = this.makeIconButton(ICON_FULLSCREEN, 'Экран', 'Во весь экран (F)', () =>
      callbacks.onToggleFullscreen?.()
    );
    this.fullscreenBtn.dataset.hudControl = 'fullscreen';

    this.resetBtn = this.makeIconButton(
      ICON_RESET,
      'Сброс',
      'Сброс (Backspace)',
      callbacks.onResetVehicle
    );
    this.resetBtn.dataset.hudControl = 'reset';

    this.garageBtn = this.makeIconButton(
      ICON_GARAGE,
      'Гараж',
      'Гараж и улучшения (G)',
      () => callbacks.onOpenGarage?.()
    );
    this.garageBtn.dataset.hudControl = 'garage';

    this.menuBtn = this.makeIconButton(
      ICON_MENU,
      'В меню',
      'Вернуться в главное меню (остановка симуляции)',
      () => callbacks.onBackToMenu?.()
    );
    this.menuBtn.dataset.hudControl = 'back-to-menu';

    this.finishShiftBtn = this.makeIconButton(
      ICON_SHIFT,
      'Завершить смену',
      'Завершить смену и подсчитать доход',
      () => callbacks.onFinishShift?.()
    );
    this.finishShiftBtn.dataset.hudControl = 'finish-shift';

    this.minimapBtn = this.makeIconButton(
      ICON_MAP,
      'Карта',
      'Карта маршрута (Tab)',
      () => callbacks.onToggleMinimap?.()
    );
    this.minimapBtn.dataset.hudControl = 'minimap';

    this.freeRoamBtn = this.makeIconButton(
      ICON_FREE_ROAM,
      'Свободная езда',
      'Свободный режим (без расписания, пассажиров и штрафов)',
      () => callbacks.onToggleFreeRoam?.()
    );
    this.freeRoamBtn.dataset.hudControl = 'free-roam';

    if (hasCoarsePointer) {
      // Сигналы поворота переехали к педалям. На верхних углах остаются
      // только уникальные действия: навигация слева, управление справа.
      leftCorner.append(this.cameraBtn, this.modelBtn, this.minimapBtn, this.soundBtn);
      controlsWrap.append(
        this.doorsBtn,
        this.polesBtn,
        this.handbrakeBtn,
        this.reverseBtn,
        this.moreBtn
      );
      this.moreMenuEl.append(
        this.freeRoamBtn,
        this.headlightsBtn,
        this.interiorLightBtn,
        this.wipersBtn,
        this.mirrorsBtn,
        this.fullscreenBtn,
        this.resetBtn,
        this.tutorialBtn,
        this.garageBtn,
        this.menuBtn,
        this.finishShiftBtn
      );
      controlsAnchor.style.width = 'auto';
      controlsAnchor.style.flex = '0 1 auto';
      topRow.appendChild(leftCorner);
    } else {
      controlsWrap.append(
        this.turnLeftBtn,
        this.turnRightBtn,
        this.doorsBtn,
        this.polesBtn,
        this.cameraBtn,
        this.modelBtn,
        this.minimapBtn,
        this.tutorialBtn,
        this.garageBtn,
        this.menuBtn,
        this.finishShiftBtn,
        this.moreBtn
      );
      this.moreMenuEl.append(
        this.freeRoamBtn,
        this.headlightsBtn,
        this.interiorLightBtn,
        this.wipersBtn,
        this.mirrorsBtn,
        this.soundBtn,
        this.fullscreenBtn,
        this.resetBtn
      );
    }
    controlsAnchor.append(controlsWrap, this.moreMenuEl);
    topRow.appendChild(controlsAnchor);

    // 3. Отладочный блок создаётся ТОЛЬКО при ?debug=1 (debugHudEnabled === true).
    // По умолчанию видна только маленькая кнопка-шестерёнка «Настройки», раскрывающая меню.
    if (this.debugHudEnabled) {
      this.debugPanelEl = document.createElement('div');
      this.debugPanelEl.dataset.debugPanel = 'true';
      this.debugPanelEl.dataset.uiControl = 'true';
      this.debugPanelEl.style.pointerEvents = 'auto';
      this.debugPanelEl.style.alignSelf = 'flex-start';
      this.debugPanelEl.style.display = 'flex';
      this.debugPanelEl.style.flexDirection = 'column';
      this.debugPanelEl.style.alignItems = 'flex-start';
      this.debugPanelEl.style.gap = '4px';
      this.debugPanelEl.style.fontSize = '10px';

      this.debugToggleBtn = this.makeIconButton(
        ICON_GEAR,
        'Настройки',
        'Меню отладки (?debug=1)',
        () => {
          this.debugMenuOpen = !this.debugMenuOpen;
          if (this.debugMenuEl) {
            this.debugMenuEl.style.display = this.debugMenuOpen ? 'flex' : 'none';
          }
          this.debugToggleBtn?.classList.toggle('active', this.debugMenuOpen);
        }
      );
      this.debugToggleBtn.dataset.hudControl = 'debug-settings';

      this.debugMenuEl = document.createElement('div');
      this.debugMenuEl.className = 'hud-glass-panel';
      this.debugMenuEl.dataset.uiControl = 'true';
      this.debugMenuEl.dataset.hudMenu = 'debug-settings';
      this.debugMenuEl.style.display = 'none';
      this.debugMenuEl.style.flexDirection = 'column';
      this.debugMenuEl.style.gap = '4px';
      this.debugMenuEl.style.padding = '5px';
      this.debugMenuEl.style.borderRadius = '3px';
      this.debugMenuEl.style.maxWidth = 'min(92vw, 340px)';

      const debugBtnRow = document.createElement('div');
      debugBtnRow.style.display = 'flex';
      debugBtnRow.style.flexWrap = 'wrap';
      debugBtnRow.style.gap = '3px';

      this.toggleDetailsBtn = this.makeDebugButton('Подробно', () => {
        this.detailsOpen = !this.detailsOpen;
        if (this.detailsEl) {
          this.detailsEl.style.display = this.detailsOpen ? 'block' : 'none';
        }
        if (this.toggleDetailsBtn) {
          this.toggleDetailsBtn.textContent = this.detailsOpen ? 'Скрыть детали' : 'Подробно';
        }
      });

      this.topDownBtn = this.makeDebugButton('Вид сверху', () => callbacks.onTopDownCamera?.());
      this.topDownBtn.dataset.hudControl = 'top-down';
      this.lowerPolesBtn = this.makeDebugButton('Сложить (O)', () => callbacks.onLowerPoles?.());
      this.toggleTouchBtn = this.makeDebugButton('Тач-руль', () =>
        callbacks.onToggleTouchControls?.()
      );
      this.toggleShadowsBtn = this.makeDebugButton('Тени: ВКЛ', () =>
        callbacks.onToggleShadows?.()
      );
      this.toggleLiveryBtn = this.makeDebugButton('Скин: Классика', () => {
        const next = callbacks.onToggleLivery?.();
        if (next) {
          this.setVehicleLiveryState(next);
        }
      });
      this.toggleLiveryBtn.dataset.hudControl = 'toggle-livery';
      this.toggleDayNightBtn = this.makeDebugButton('Время: День', () => {
        const next = callbacks.onToggleDayNight?.();
        if (next) {
          this.setDayNightState(next);
        }
      });
      this.toggleDayNightBtn.dataset.hudControl = 'toggle-day-night';
      this.toggleWeatherBtn = this.makeDebugButton('Погода: Ясно', () => {
        const next = callbacks.onToggleWeather?.();
        if (next) {
          this.setWeatherState(next);
        }
      });
      this.toggleWeatherBtn.dataset.hudControl = 'toggle-weather';
      this.inspectMeshesBtn = this.makeDebugButton('Меши модели', () => {
        const names = callbacks.onInspectMeshes?.() ?? [];
        console.info('[ModelInspector] Meshes:', names);
        if (this.roadsideMeasureEl) {
          this.roadsideMeasureEl.style.display = 'block';
          this.roadsideMeasureEl.textContent =
            names.length > 0
              ? `Меши модели (${names.length}):\n${names.join('\n')}`
              : 'Меши модели: модель ещё загружается или не содержит мешей.';
        }
      });
      this.inspectMeshesBtn.dataset.hudControl = 'inspect-meshes';
      this.testSoundBtn = this.makeDebugButton('Проверить звук', () =>
        callbacks.onTestSound?.()
      );
      this.testSoundBtn.dataset.hudControl = 'test-sound';
      this.maxWearBtn = this.makeDebugButton('Max Износ', () => {
        callbacks.onMaxWear?.();
        if (this.roadsideMeasureEl) {
          this.roadsideMeasureEl.style.display = 'block';
          this.roadsideMeasureEl.textContent =
            'Отладка: износ подшипников и колодок установлен на 100%.';
        }
      });
      this.maxWearBtn.dataset.hudControl = 'max-wear';
      this.roadsideMeasureBtn = this.makeDebugButton('Замер 60 сек', () => {
        if (this.roadsideTracker.getState() !== 'running') {
          this.roadsideTracker.startMeasurement(performance.now());
          if (this.roadsideMeasureEl) {
            this.roadsideMeasureEl.style.display = 'block';
            this.roadsideMeasureEl.textContent = 'Roadside Budget Check: старт замера 60 с...';
          }
        }
      });

      debugBtnRow.append(
        this.toggleDetailsBtn,
        this.topDownBtn,
        this.lowerPolesBtn,
        this.toggleTouchBtn,
        this.toggleShadowsBtn,
        this.toggleLiveryBtn,
        this.toggleDayNightBtn,
        this.toggleWeatherBtn,
        this.inspectMeshesBtn,
        this.testSoundBtn,
        this.maxWearBtn,
        this.roadsideMeasureBtn
      );

      this.detailsEl = document.createElement('div');
      this.detailsEl.style.display = 'none';
      this.detailsEl.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
      this.detailsEl.style.fontSize = '11px';
      this.detailsEl.style.lineHeight = '1.45';
      this.detailsEl.style.color = '#e2e8f0';

      this.roadsideMeasureEl = document.createElement('div');
      this.roadsideMeasureEl.dataset.roadsideBudgetPanel = 'true';
      this.roadsideMeasureEl.style.display = 'none';
      this.roadsideMeasureEl.style.padding = '6px 8px';
      this.roadsideMeasureEl.style.borderRadius = '8px';
      this.roadsideMeasureEl.style.background = 'rgba(2, 6, 23, 0.65)';
      this.roadsideMeasureEl.style.border = '1px solid #38bdf8';
      this.roadsideMeasureEl.style.color = '#e0f2fe';
      this.roadsideMeasureEl.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
      this.roadsideMeasureEl.style.whiteSpace = 'pre-wrap';
      this.roadsideMeasureEl.style.maxHeight = '220px';
      this.roadsideMeasureEl.style.overflowY = 'auto';

      this.debugMenuEl.append(debugBtnRow, this.detailsEl, this.roadsideMeasureEl);
      this.debugPanelEl.append(this.debugToggleBtn, this.debugMenuEl);
      this.root.appendChild(this.debugPanelEl);
    }

    // 4. Всплывающий баннер схода штанг
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'hud-glass-panel';
    this.bannerEl.style.alignSelf = 'center';
    this.bannerEl.style.padding = '7px 14px';
    this.bannerEl.style.borderRadius = '10px';
    this.bannerEl.style.borderColor = 'rgba(248, 113, 113, 0.7)';
    this.bannerEl.style.background = 'rgba(127, 29, 29, 0.72)';
    this.bannerEl.style.color = '#fee2e2';
    this.bannerEl.style.fontWeight = '700';
    this.bannerEl.style.fontSize = '12px';
    this.bannerEl.style.display = 'none';
    this.root.appendChild(this.bannerEl);

    document.body.appendChild(this.root);
  }

  private makeIconButton(
    svgHtml: string,
    label: string,
    title: string,
    onClick: () => void
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-icon-btn';
    btn.dataset.uiControl = 'true';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = svgHtml;
    if (label) {
      const span = document.createElement('span');
      span.textContent = label;
      btn.appendChild(span);
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  private makeDebugButton(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-icon-btn';
    btn.dataset.uiControl = 'true';
    btn.style.height = '22px';
    btn.style.padding = '0 6px';
    btn.style.fontSize = '10px';
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  public isDebugPanelCreated(): boolean {
    return this.debugPanelEl !== null;
  }

  public setHeadlightsState(enabled: boolean): void {
    this.headlightsBtn.classList.toggle('active-warm', enabled);
  }

  public setWipersState(enabled: boolean): void {
    this.wipersBtn.classList.toggle('active', enabled);
  }

  public setTurnSignalState(state: TurnSignalState): void {
    this.turnLeftBtn.classList.toggle('active-amber', state === 'left' || state === 'hazard');
    this.turnRightBtn.classList.toggle('active-amber', state === 'right' || state === 'hazard');
  }

  public setDrivingState(handbrakeActive: boolean, reverseGear: boolean): void {
    const handbrakeState = handbrakeActive ? 'true' : 'false';
    if (this.handbrakeBtn.dataset.active !== handbrakeState) {
      this.handbrakeBtn.dataset.active = handbrakeState;
      this.handbrakeBtn.style.background = handbrakeActive
        ? 'rgba(185, 28, 28, 0.58)'
        : 'rgba(15, 23, 42, 0.76)';
      this.handbrakeBtn.classList.toggle('active', handbrakeActive);
      this.handbrakeBtn.setAttribute('aria-pressed', handbrakeState);
    }
    const gear = reverseGear ? 'R' : 'D';
    if (this.reverseBtn.dataset.gear !== gear) {
      this.reverseBtn.dataset.gear = gear;
      this.reverseBtn.innerHTML = reverseGear ? ICON_GEAR_REVERSE : ICON_GEAR_FORWARD;
      this.reverseBtn.title = reverseGear ? 'Задний ход (R)' : 'Передний ход (D)';
      this.reverseBtn.setAttribute('aria-label', this.reverseBtn.title);
      this.reverseBtn.style.background = reverseGear
        ? 'rgba(217, 119, 6, 0.56)'
        : 'rgba(15, 23, 42, 0.76)';
      this.reverseBtn.classList.toggle('active', reverseGear);
      this.reverseBtn.setAttribute('aria-pressed', String(reverseGear));
    }
  }

  public setTouchControlsState(visible: boolean): void {
    if (this.toggleTouchBtn) {
      this.toggleTouchBtn.textContent = visible ? 'Тач-руль: ВКЛ' : 'Тач-руль: ВЫКЛ';
    }
  }

  public setFullscreenState(active: boolean): void {
    this.fullscreenBtn.classList.toggle('active', active);
  }

  public setShadowsState(enabled: boolean): void {
    if (this.toggleShadowsBtn) {
      this.toggleShadowsBtn.textContent = enabled ? 'Тени: ВКЛ' : 'Тени: ВЫКЛ';
    }
  }

  public setSoundState(enabled: boolean): void {
    this.soundBtn.style.opacity = enabled ? '1' : '0.62';
    this.soundBtn.classList.toggle('active', enabled);
    this.soundBtn.setAttribute('aria-pressed', String(enabled));
    this.soundBtn.title = enabled ? 'Отключить звук' : 'Включить звук';
    this.soundBtn.setAttribute('aria-label', this.soundBtn.title);
  }

  public setTutorialActive(active: boolean): void {
    this.tutorialBtn.classList.toggle('active', active);
  }

  public setMirrorsState(enabled: boolean): void {
    this.mirrorsBtn.classList.toggle('active', enabled);
  }

  public setInteriorLightState(enabled: boolean): void {
    this.interiorLightBtn.classList.toggle('active-warm', enabled);
  }

  public setMoneyState(rub: number): void {
    const rounded = Math.round(rub);
    this.moneyEl.textContent = `${rounded} ₽`;
    this.moneyEl.style.color = rounded >= 0 ? '#fde047' : '#f87171';
  }

  /** Шкала накопительной педали газа:0..1 → ширина зелёной полоски. */
  public setThrottleLevel(level: number): void {
    const pct = Math.round(Math.max(0, Math.min(1, level)) * 100);
    if (this.throttleBarFill.dataset.pct === String(pct)) return;
    this.throttleBarFill.dataset.pct = String(pct);
    this.throttleBarFill.style.width = `${pct}%`;
  }

  public setCanFinishShift(readyInDepotOrTerminal: boolean): void {
    this.finishShiftBtn.classList.toggle('active', readyInDepotOrTerminal);
  }

  public setMinimapState(open: boolean): void {
    this.minimapBtn.classList.toggle('active', open);
  }

  public setFreeRoamState(enabled: boolean): void {
    this.freeRoamActive = enabled;
    this.freeRoamBtn.classList.toggle('active', enabled);
    this.passengersEl.style.display = enabled ? 'none' : '';
    this.stopRequestLampEl.style.display = enabled ? 'none' : '';
    if (enabled) {
      this.setStopRequestState(false);
      this.scheduleEl.textContent = 'Свободно';
      this.scheduleEl.style.color = '#38bdf8';
    }
  }

  public setStopRequestState(active: boolean): void {
    this.stopRequestLampEl.classList.toggle('active', active);
    this.stopRequestLampEl.textContent = active ? 'СТОП!' : 'СТОП';
  }

  public setScheduleState(text: string, status: 'ahead' | 'on_time' | 'late_warn' | 'late_penalty'): void {
    this.scheduleEl.textContent = text;
    if (status === 'late_penalty') {
      this.scheduleEl.style.color = '#f87171';
    } else if (status === 'late_warn' || status === 'ahead') {
      this.scheduleEl.style.color = '#facc15';
    } else {
      this.scheduleEl.style.color = '#86efac';
    }
  }

  public notifyAlert(message: string, durationMs = 3000): void {
    if (this.inspectMode) return;
    this.bannerEl.textContent = message;
    this.bannerEl.style.display = 'block';
    this.bannerUntilMs = performance.now() + durationMs;
  }

  public setVehicleModelState(model: VehicleModelType): void {
    const labelSpan = this.modelBtn.querySelector('span');
    if (labelSpan) {
      if (model === 'sinara') {
        labelSpan.textContent = 'Синара';
      } else {
        labelSpan.textContent = PARK_MODEL_META[model]?.label ?? 'ЗиУ-682';
      }
    }
  }

  public setVehicleLiveryState(livery: VehicleLiveryType): void {
    if (!this.toggleLiveryBtn) return;
    if (livery === 'modern') {
      this.toggleLiveryBtn.textContent = 'Скин: Модерн';
    } else if (livery === 'eco') {
      this.toggleLiveryBtn.textContent = 'Скин: Эко';
    } else {
      this.toggleLiveryBtn.textContent = 'Скин: Классика';
    }
  }

  public setDayNightState(mode: DayNightMode): void {
    if (this.toggleDayNightBtn) {
      this.toggleDayNightBtn.textContent = mode === 'night' ? 'Время: Ночь' : 'Время: День';
    }
  }

  public setWeatherState(mode: WeatherMode): void {
    if (this.toggleWeatherBtn) {
      this.toggleWeatherBtn.textContent = mode === 'rain' ? 'Погода: Дождь' : 'Погода: Ясно';
    }
  }

  public toggleVisible(): boolean {
    this.visible = !this.visible;
    this.root.style.display = this.visible ? 'flex' : 'none';
    return this.visible;
  }

  public notifyDewired(side: 'left' | 'right', reason: PoleDewireReason): void {
    if (this.inspectMode) return;
    const sideLabel = side === 'left' ? 'Левая' : 'Правая';
    this.bannerEl.textContent = `${sideLabel} штанга сошла (${reason}) — нажмите P`;
    this.bannerEl.style.display = 'block';
    this.bannerUntilMs = performance.now() + 3000;
  }

  public reset(): void {
    this.bannerUntilMs = 0;
    this.bannerEl.style.display = 'none';
    this.roadsideTracker.resetMeasurement();
  }

  public update(snapshot: SimSnapshot, cameraMode: CameraMode, perfInfo?: HudPerfInfo): void {
    const nowMs = performance.now();
    if (this.debugHudEnabled) {
      this.roadsideTracker.recordFrame(nowMs, perfInfo);
      if (this.roadsideMeasureEl && this.roadsideTracker.getState() === 'running') {
        const rem = this.roadsideTracker.getRemainingSec(nowMs);
        this.roadsideMeasureEl.textContent =
          `Roadside Budget Check: ${rem}с | Calls=${perfInfo?.calls ?? 0} | Geo=${perfInfo?.geometries ?? 0}`;
      } else if (this.roadsideMeasureEl && this.roadsideTracker.getState() === 'completed') {
        const summary = this.roadsideTracker.getSummary();
        if (summary) {
          this.roadsideMeasureEl.textContent = formatRoadsideMeasurementSummary(summary);
        }
      }
    }

    this.fpsSamples += 1;
    if (this.fpsLastCheckMs === 0) {
      this.fpsLastCheckMs = nowMs;
    } else if (nowMs - this.fpsLastCheckMs >= 500) {
      this.currentFps = Math.round((this.fpsSamples * 1000) / (nowMs - this.fpsLastCheckMs));
      this.fpsSamples = 0;
      this.fpsLastCheckMs = nowMs;
    }

    if (nowMs - this.lastHudUpdateMs < this.minHudUpdateIntervalMs) {
      return;
    }
    this.lastHudUpdateMs = nowMs;

    if (this.bannerUntilMs > 0 && nowMs > this.bannerUntilMs) {
      this.bannerUntilMs = 0;
      this.bannerEl.style.display = 'none';
    }

    const v = snapshot.vehicle;
    const speedKmh = Math.abs(v.forwardSpeedMps * 3.6);
    const leftPole = snapshot.poles[0];
    const rightPole = snapshot.poles[1];
    const doorsOpen = snapshot.doors.some((d) => d.openRatio > 0.05);

    this.speedEl.textContent = `${speedKmh.toFixed(0)} км/ч`;

    if (v.handbrakeActive) {
      this.gearEl.textContent = 'P';
      this.gearEl.style.background = 'rgba(239, 68, 68, 0.45)';
    } else if (v.reverseGear) {
      this.gearEl.textContent = 'R';
      this.gearEl.style.background = 'rgba(245, 158, 11, 0.45)';
    } else {
      this.gearEl.textContent = 'D';
      this.gearEl.style.background = 'rgba(34, 197, 94, 0.35)';
    }

    if (v.hasTractionPower) {
      this.tractionEl.textContent = '⚡ 600V';
      this.tractionEl.style.color = '#86efac';
    } else {
      this.tractionEl.textContent = '⚡ НЕТ ТЯГИ';
      this.tractionEl.style.color = '#fca5a5';
    }

    const lp = leftPole?.contactState === 'on_wire' ? 'Л✓' : 'Л✕';
    const rp = rightPole?.contactState === 'on_wire' ? 'П✓' : 'П✕';
    this.polesEl.textContent = `${lp} ${rp}`;
    this.polesEl.style.color =
      leftPole?.contactState === 'on_wire' && rightPole?.contactState === 'on_wire'
        ? '#cbd5e1'
        : '#fca5a5';

    const maxPass = snapshot.stopState.maxPassengers ?? 50;
    const ratingVal = Math.max(0, Math.round(snapshot.stopState.ratingScore));
    this.passengersEl.textContent = `Пассажиры: ${snapshot.stopState.passengersOnBoard}/${maxPass}`;
    this.ratingEl.textContent = `Рейт: ${ratingVal}%`;
    this.ratingEl.style.color =
      ratingVal >= 80 ? '#86efac' : ratingVal >= 50 ? '#fde047' : '#fca5a5';

    this.doorsBtn.classList.toggle('active', doorsOpen);

    const camLabelSpan = this.cameraBtn.querySelector('span');
    if (camLabelSpan) {
      camLabelSpan.textContent = CAMERA_MODE_LABELS[cameraMode] ?? cameraMode;
    }
    this.topDownBtn?.classList.toggle('active', cameraMode === 'top-down');
    if (this.inspectMode) {
      const inspectCamSpan = this.inspectCamBtn?.querySelector('span');
      if (inspectCamSpan) {
        inspectCamSpan.textContent = CAMERA_MODE_LABELS[cameraMode] ?? cameraMode;
      }
      this.inspectTopDownBtn?.classList.toggle('active', cameraMode === 'top-down');
      const polesOk =
        leftPole?.contactState === 'on_wire' && rightPole?.contactState === 'on_wire';
      this.inspectPolesBtn?.classList.toggle('active', polesOk);
    }

    const rt = snapshot.route;
    if (this.freeRoamActive) {
      this.routeEl.textContent = 'Свободная езда';
    } else if (rt) {
      this.routeEl.textContent = rt.nextStopName
        ? `→ ${rt.nextStopName} (${rt.distanceToNextStopM.toFixed(0)}м)`
        : `Финиш | ★${snapshot.stopState.ratingScore}`;
    } else {
      this.routeEl.textContent = '';
    }

    // Отладочные метрики (только при ?debug=1)
    if (this.debugHudEnabled && this.detailsEl && this.detailsOpen) {
      const sw = snapshot.switches[0];
      const swStr = sw ? `${sw.id}:${sw.selectedBranch}(${sw.status})` : 'none';
      const memInfo = (
        performance as unknown as {
          memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
        }
      ).memory;
      const heapMb = memInfo ? (memInfo.usedJSHeapSize / (1024 * 1024)).toFixed(1) : 'n/a';
      const callsStr = perfInfo
        ? `FPS:${this.currentFps} | Calls:${perfInfo.calls} | Tris:${perfInfo.triangles ?? 0} | Geo:${perfInfo.geometries} | Tex:${perfInfo.textures} | Heap:${heapMb}MB | Inst:${perfInfo.roadsideInstances ?? 0}`
        : `FPS:${this.currentFps}`;

      this.detailsEl.textContent =
        `${callsStr}\n` +
        `Steer:${(v.steerAngleRad * (180 / Math.PI)).toFixed(1)}° | Pass:${snapshot.stopState.passengersOnBoard} | Switch:${swStr}`;
    }
  }

  public dispose(): void {
    this.root.remove();
  }
}
