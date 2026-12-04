import type { CameraMode } from '@render/index';
import type { PoleDewireReason, PoleSnapshot, Side, SimSnapshot } from '@shared/index';

export interface DebugHudCallbacks {
  readonly onCycleCamera: () => void;
  readonly onTopDownCamera: () => void;
  readonly onToggleDoors: () => void;
  readonly onToggleFullscreen: () => void;
  readonly onToggleTouchControls: () => void;
  readonly onToggleShadows: () => void;
  readonly onToggleSound?: () => void;
  readonly onReattachPoles: () => void;
  readonly onLowerPoles: () => void;
  readonly onResetVehicle: () => void;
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
    return Math.max(0, Math.ceil((ROADSIDE_MEASURE_DURATION_MS - (nowMs - this.measureStartMs)) / 1000));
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
    // 1. Rolling window FPS за последние 60 с (обновление каждые 500 мс)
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

    // 2. Запись 60-секундного замера с шагом 100 мс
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

const DEFAULT_BORDER = '1px solid rgba(148, 163, 184, 0.32)';
const DEFAULT_BG = 'rgba(15, 23, 42, 0.65)';
const ALERT_BORDER = '2px solid #ef4444';
const ALERT_BG = 'rgba(127, 29, 29, 0.86)';

/**
 * Компактный скрываемый HUD (H / F1 — скрыть/показать, F — полный экран).
 * На экране по умолчанию остаётся минимум: скорость, координаты, штанги, тяга, пассажиры и рейтинг;
 * подробности (маршрут, углы, подсказка клавиш, тех. кнопки) — в раскрываемом блоке.
 */
export class DebugHud {
  private readonly root: HTMLDivElement;
  private readonly showBtn: HTMLButtonElement;
  private readonly coreTelemetryEl: HTMLPreElement;
  private readonly comfortBannerEl: HTMLDivElement;
  private readonly detailsTelemetryEl: HTMLPreElement;
  private readonly detailsBox: HTMLDivElement;
  private readonly detailsBtn: HTMLButtonElement;
  private readonly cameraBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly touchBtn: HTMLButtonElement;
  private readonly shadowsBtn: HTMLButtonElement;
  private readonly soundBtn: HTMLButtonElement;
  private readonly roadsideOverlayEl: HTMLDivElement | null = null;
  private readonly roadsideStatsEl: HTMLPreElement | null = null;
  private readonly roadsideMeasureBtn: HTMLButtonElement | null = null;
  private readonly roadsideSummaryOverlayEl: HTMLDivElement | null = null;
  private readonly roadsideSummaryTextEl: HTMLPreElement | null = null;
  private readonly roadsideTracker = new RoadsideMeasurementTracker();
  private dewireAlertUntilMs = 0;
  private hudVisible = true;
  private detailsOpen = false;
  private fpsFrames = 0;
  private fpsLastMs = 0;
  private currentFps = 0;

  public constructor(callbacks: DebugHudCallbacks, options?: DebugHudOptions) {
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'top: max(8px, env(safe-area-inset-top))',
      'left: max(8px, env(safe-area-inset-left))',
      'z-index: 10',
      `background: ${DEFAULT_BG}`,
      `border: ${DEFAULT_BORDER}`,
      'border-radius: 7px',
      'padding: 6px 8px',
      'font-size: 11px',
      'line-height: 1.3',
      'color: #e2e8f0',
      'pointer-events: auto',
      'max-width: 315px',
      'opacity: 1',
      'transition: opacity 180ms ease, background-color 120ms ease, border-color 120ms ease'
    ].join(';');

    const topBar = document.createElement('div');
    topBar.style.cssText =
      'display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px;';

    const header = document.createElement('span');
    header.style.cssText = 'font-weight: 700; color: #38bdf8;';
    header.textContent = 'ЗиУ-682';

    const topActions = document.createElement('div');
    topActions.style.cssText = 'display: flex; gap: 4px;';

    this.fullscreenBtn = document.createElement('button');
    this.fullscreenBtn.textContent = 'На весь экран (F)';
    this.styleButton(this.fullscreenBtn);
    this.fullscreenBtn.addEventListener('click', callbacks.onToggleFullscreen);

    const hideBtn = document.createElement('button');
    hideBtn.textContent = 'Скрыть (H)';
    this.styleButton(hideBtn);
    hideBtn.addEventListener('click', () => this.toggleVisible());

    topActions.append(this.fullscreenBtn, hideBtn);
    topBar.append(header, topActions);

    this.coreTelemetryEl = document.createElement('pre');
    this.coreTelemetryEl.style.cssText =
      'margin: 0 0 5px 0; font-family: inherit; white-space: pre;';

    this.comfortBannerEl = document.createElement('div');
    this.comfortBannerEl.style.cssText = [
      'display: none',
      'background: rgba(234, 88, 12, 0.9)',
      'color: #ffffff',
      'font-weight: 700',
      'border-radius: 4px',
      'padding: 2px 6px',
      'margin-bottom: 5px'
    ].join(';');

    const quickRow = document.createElement('div');
    quickRow.style.cssText = 'display: flex; gap: 4px; flex-wrap: wrap;';

    this.cameraBtn = document.createElement('button');
    this.cameraBtn.textContent = 'Камера (C)';
    this.styleButton(this.cameraBtn);
    this.cameraBtn.addEventListener('click', callbacks.onCycleCamera);

    const doorBtn = document.createElement('button');
    doorBtn.textContent = 'Двери (E)';
    this.styleButton(doorBtn);
    doorBtn.addEventListener('click', callbacks.onToggleDoors);

    this.detailsBtn = document.createElement('button');
    this.detailsBtn.textContent = 'Подробно ▾';
    this.styleButton(this.detailsBtn);
    this.detailsBtn.addEventListener('click', () => this.toggleDetails());

    quickRow.append(this.cameraBtn, doorBtn, this.detailsBtn);

    // Сворачиваемая часть (скрыта по умолчанию для экономии места)
    this.detailsBox = document.createElement('div');
    this.detailsBox.style.cssText =
      'display: none; margin-top: 6px; padding-top: 5px; border-top: 1px solid rgba(148, 163, 184, 0.25);';

    const orientBanner = document.createElement('div');
    orientBanner.style.cssText = 'color: #facc15; font-weight: 600;';
    orientBanner.textContent = 'LEFT (X<0) ← → RIGHT (X>0) | N(−Z)↑ E(+X)→';

    this.detailsTelemetryEl = document.createElement('pre');
    this.detailsTelemetryEl.style.cssText =
      'margin: 4px 0; font-family: inherit; white-space: pre;';

    const controlsHint = document.createElement('div');
    controlsHint.style.cssText = 'color: #94a3b8; font-size: 10px; margin-bottom: 5px;';
    controlsHint.textContent =
      'W/S: газ/тормоз | A/D: руль | Space: ручник | R: реверс | P/O: штанги | T: вид сверху | H/F1: HUD | F: экран';

    const extraRow = document.createElement('div');
    extraRow.style.cssText = 'display: flex; gap: 4px; flex-wrap: wrap;';

    const topDownBtn = document.createElement('button');
    topDownBtn.textContent = 'Сверху (T)';
    this.styleButton(topDownBtn);
    topDownBtn.addEventListener('click', callbacks.onTopDownCamera);

    const reattachBtn = document.createElement('button');
    reattachBtn.textContent = 'Поставить (P)';
    this.styleButton(reattachBtn);
    reattachBtn.addEventListener('click', callbacks.onReattachPoles);

    const lowerBtn = document.createElement('button');
    lowerBtn.textContent = 'Сложить (O)';
    this.styleButton(lowerBtn);
    lowerBtn.addEventListener('click', callbacks.onLowerPoles);

    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Сброс';
    this.styleButton(resetBtn);
    resetBtn.addEventListener('click', callbacks.onResetVehicle);

    this.touchBtn = document.createElement('button');
    this.touchBtn.textContent = 'Тач-руль: выкл';
    this.styleButton(this.touchBtn);
    this.touchBtn.addEventListener('click', callbacks.onToggleTouchControls);

    this.shadowsBtn = document.createElement('button');
    this.shadowsBtn.textContent = 'Тени: вкл';
    this.styleButton(this.shadowsBtn);
    this.shadowsBtn.addEventListener('click', callbacks.onToggleShadows);

    this.soundBtn = document.createElement('button');
    this.soundBtn.textContent = 'Звук: вкл';
    this.styleButton(this.soundBtn);
    if (callbacks.onToggleSound) {
      this.soundBtn.addEventListener('click', callbacks.onToggleSound);
    }

    extraRow.append(
      topDownBtn,
      reattachBtn,
      lowerBtn,
      this.touchBtn,
      this.shadowsBtn,
      this.soundBtn,
      resetBtn
    );
    this.detailsBox.append(orientBanner, this.detailsTelemetryEl, controlsHint, extraRow);

    this.root.append(topBar, this.coreTelemetryEl, this.comfortBannerEl, quickRow, this.detailsBox);
    document.body.appendChild(this.root);

    // Маленькая кнопка для возврата HUD мышкой/тачем, когда HUD скрыт.
    this.showBtn = document.createElement('button');
    this.showBtn.textContent = 'HUD (H)';
    this.showBtn.style.cssText = [
      'position: fixed',
      'top: max(8px, env(safe-area-inset-top))',
      'left: max(8px, env(safe-area-inset-left))',
      'z-index: 10',
      'display: none',
      'background: rgba(15, 23, 42, 0.5)',
      'color: #e2e8f0',
      'border: 1px solid rgba(148, 163, 184, 0.35)',
      'border-radius: 5px',
      'padding: 3px 7px',
      'font-size: 11px',
      'font-family: inherit',
      'cursor: pointer'
    ].join(';');
    this.showBtn.addEventListener('click', () => this.toggleVisible());
    document.body.appendChild(this.showBtn);

    if (options?.debugHudEnabled === true) {
      this.roadsideOverlayEl = document.createElement('div');
      this.roadsideOverlayEl.style.cssText = [
        'position: fixed',
        'top: max(8px, env(safe-area-inset-top))',
        'right: max(8px, env(safe-area-inset-right))',
        'z-index: 20',
        'background: rgba(15, 23, 42, 0.82)',
        'border: 1px solid rgba(56, 189, 248, 0.55)',
        'border-radius: 7px',
        'padding: 7px 10px',
        'font-size: 11px',
        'line-height: 1.35',
        'color: #e2e8f0',
        'pointer-events: auto',
        'min-width: 195px'
      ].join(';');

      const roadsideTitle = document.createElement('div');
      roadsideTitle.style.cssText = 'font-weight: 700; color: #38bdf8; margin-bottom: 4px;';
      roadsideTitle.textContent = 'Roadside Budget Check';

      this.roadsideStatsEl = document.createElement('pre');
      this.roadsideStatsEl.style.cssText =
        'margin: 0 0 6px 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre;';

      const roadsideActions = document.createElement('div');
      roadsideActions.style.cssText = 'display: flex; gap: 6px;';

      this.roadsideMeasureBtn = document.createElement('button');
      this.roadsideMeasureBtn.textContent = 'Замер 60 сек';
      this.roadsideMeasureBtn.style.cssText = [
        'background: #0284c7',
        'color: #ffffff',
        'border: 1px solid #38bdf8',
        'border-radius: 5px',
        'padding: 5px 9px',
        'font-size: 11px',
        'font-weight: 700',
        'font-family: inherit',
        'cursor: pointer'
      ].join(';');
      this.roadsideMeasureBtn.addEventListener('click', () => {
        if (this.roadsideTracker.getState() !== 'running') {
          this.roadsideTracker.startMeasurement(performance.now());
          this.updateRoadsideOverlay(performance.now(), undefined);
        }
      });

      const resetMeasureBtn = document.createElement('button');
      resetMeasureBtn.textContent = 'Сброс';
      this.styleButton(resetMeasureBtn);
      resetMeasureBtn.addEventListener('click', () => this.resetRoadsideMeasurement());

      roadsideActions.append(this.roadsideMeasureBtn, resetMeasureBtn);
      this.roadsideOverlayEl.append(roadsideTitle, this.roadsideStatsEl, roadsideActions);
      document.body.appendChild(this.roadsideOverlayEl);

      // Крупный итоговый оверлей сводки (остаётся на экране до нажатия «Сброс»)
      this.roadsideSummaryOverlayEl = document.createElement('div');
      this.roadsideSummaryOverlayEl.style.cssText = [
        'position: fixed',
        'top: 50%',
        'left: 50%',
        'transform: translate(-50%, -50%)',
        'z-index: 40',
        'display: none',
        'background: rgba(15, 23, 42, 0.96)',
        'border: 2px solid #38bdf8',
        'border-radius: 10px',
        'padding: 14px 18px',
        'color: #f8fafc',
        'pointer-events: auto',
        'max-width: calc(100vw - 24px)',
        'box-shadow: 0 10px 30px rgba(0, 0, 0, 0.65)'
      ].join(';');

      this.roadsideSummaryTextEl = document.createElement('pre');
      this.roadsideSummaryTextEl.style.cssText = [
        'margin: 0 0 10px 0',
        'font-family: ui-monospace, SFMono-Regular, Menlo, monospace',
        'font-size: 15px',
        'line-height: 1.45',
        'font-weight: 700',
        'white-space: pre'
      ].join(';');

      const summaryResetBtn = document.createElement('button');
      summaryResetBtn.textContent = 'Сброс';
      summaryResetBtn.style.cssText = [
        'background: #dc2626',
        'color: #ffffff',
        'border: 1px solid #f87171',
        'border-radius: 6px',
        'padding: 6px 14px',
        'font-size: 13px',
        'font-weight: 700',
        'font-family: inherit',
        'cursor: pointer'
      ].join(';');
      summaryResetBtn.addEventListener('click', () => this.resetRoadsideMeasurement());

      this.roadsideSummaryOverlayEl.append(this.roadsideSummaryTextEl, summaryResetBtn);
      document.body.appendChild(this.roadsideSummaryOverlayEl);
    }
  }

  private styleButton(btn: HTMLButtonElement): void {
    btn.style.cssText = [
      'background: rgba(30, 41, 59, 0.85)',
      'color: #f8fafc',
      'border: 1px solid #475569',
      'border-radius: 4px',
      'padding: 2px 6px',
      'font-size: 10px',
      'font-family: inherit',
      'cursor: pointer'
    ].join(';');
  }

  public toggleVisible(): void {
    this.hudVisible = !this.hudVisible;
    if (this.hudVisible) {
      this.root.style.opacity = '1';
      this.root.style.pointerEvents = 'auto';
      this.showBtn.style.display = 'none';
    } else {
      this.root.style.opacity = '0';
      this.root.style.pointerEvents = 'none';
      this.showBtn.style.display = 'block';
    }
  }

  public setFullscreenState(isFullscreen: boolean): void {
    this.fullscreenBtn.textContent = isFullscreen ? 'Выйти (F)' : 'На весь экран (F)';
  }

  public setTouchControlsState(visible: boolean): void {
    this.touchBtn.textContent = visible ? 'Тач-руль: вкл' : 'Тач-руль: выкл';
  }

  public setShadowsState(enabled: boolean): void {
    this.shadowsBtn.textContent = enabled ? 'Тени: вкл' : 'Тени: выкл';
  }

  public setSoundState(enabled: boolean): void {
    this.soundBtn.textContent = enabled ? 'Звук: вкл' : 'Звук: выкл';
  }

  private toggleDetails(): void {
    this.detailsOpen = !this.detailsOpen;
    this.detailsBox.style.display = this.detailsOpen ? 'block' : 'none';
    this.detailsBtn.textContent = this.detailsOpen ? 'Скрыть дет. ▴' : 'Подробно ▾';
  }

  public notifyDewired(side: Side, reason: PoleDewireReason): void {
    this.dewireAlertUntilMs = performance.now() + 2000;
    const label = side === 'left' ? 'левой' : 'правой';
    console.warn(`[POLE DEWIRED] Причина схода ${label} штанги (${side}): ${reason}`);
  }

  public reset(): void {
    this.dewireAlertUntilMs = 0;
    this.root.style.background = DEFAULT_BG;
    this.root.style.border = DEFAULT_BORDER;
    this.comfortBannerEl.style.display = 'none';
    this.comfortBannerEl.textContent = '';
    this.coreTelemetryEl.textContent = '';
    this.detailsTelemetryEl.textContent = '';
  }

  private formatPoleStatus(pole: PoleSnapshot): string {
    return pole.contactState === 'dewired'
      ? `dewired:${pole.lastDewireReason}`
      : pole.contactState;
  }

  public resetRoadsideMeasurement(): void {
    this.roadsideTracker.resetMeasurement();
    if (this.roadsideMeasureBtn) {
      this.roadsideMeasureBtn.textContent = 'Замер 60 сек';
      this.roadsideMeasureBtn.disabled = false;
    }
    if (this.roadsideSummaryOverlayEl) {
      this.roadsideSummaryOverlayEl.style.display = 'none';
    }
    if (this.roadsideSummaryTextEl) {
      this.roadsideSummaryTextEl.textContent = '';
    }
  }

  private updateRoadsideOverlay(nowMs: number, perfInfo?: HudPerfInfo): void {
    if (!this.roadsideOverlayEl || !this.roadsideStatsEl) return;

    this.roadsideTracker.recordFrame(nowMs, perfInfo);
    const rolling = this.roadsideTracker.getRollingFps();

    const calls = perfInfo?.calls ?? 0;
    const triangles = perfInfo?.triangles ?? 0;
    const geometries = perfInfo?.geometries ?? 0;
    const textures = perfInfo?.textures ?? 0;
    const programs = perfInfo?.programs ?? 0;
    const roadsideInstances = perfInfo?.roadsideInstances ?? 0;

    this.roadsideStatsEl.textContent =
      `draw calls: ${calls}\n` +
      `triangles: ${triangles}\n` +
      `geometries: ${geometries}\n` +
      `textures: ${textures}\n` +
      `programs: ${programs}\n` +
      `roadside instances: ${roadsideInstances}\n` +
      `FPS: ${Math.round(rolling.avg)} / ${Math.round(rolling.min)} / ${Math.round(rolling.max)}`;

    const state = this.roadsideTracker.getState();
    if (this.roadsideMeasureBtn) {
      if (state === 'running') {
        const rem = this.roadsideTracker.getRemainingSec(nowMs);
        this.roadsideMeasureBtn.textContent = `Замер... ${rem}s`;
        this.roadsideMeasureBtn.disabled = true;
      } else {
        this.roadsideMeasureBtn.textContent = 'Замер 60 сек';
        this.roadsideMeasureBtn.disabled = false;
      }
    }

    if (
      state === 'completed' &&
      this.roadsideSummaryOverlayEl &&
      this.roadsideSummaryTextEl &&
      this.roadsideSummaryOverlayEl.style.display !== 'block'
    ) {
      const summary = this.roadsideTracker.getSummary();
      if (summary) {
        this.roadsideSummaryTextEl.textContent = formatRoadsideMeasurementSummary(summary);
        this.roadsideSummaryOverlayEl.style.display = 'block';
      }
    }
  }

  public update(snapshot: SimSnapshot, cameraMode: CameraMode, perfInfo?: HudPerfInfo): void {
    const nowMs = performance.now();
    this.updateRoadsideOverlay(nowMs, perfInfo);
    this.fpsFrames += 1;
    if (this.fpsLastMs === 0) {
      this.fpsLastMs = nowMs;
    } else if (nowMs - this.fpsLastMs >= 500) {
      this.currentFps = (this.fpsFrames * 1000) / (nowMs - this.fpsLastMs);
      this.fpsFrames = 0;
      this.fpsLastMs = nowMs;
    }

    const v = snapshot.vehicle;
    const poleL = snapshot.poles[0];
    const poleR = snapshot.poles[1];
    const speedKmh = v.forwardSpeedMps * 3.6;
    const yawDeg = (v.yawRad * 180) / Math.PI;
    const steerDeg = (v.steerAngleRad * 180) / Math.PI;
    const gear = v.reverseGear ? 'R' : 'D';
    const park = v.handbrakeActive ? ' [PARK]' : '';

    const poleLStatus = this.formatPoleStatus(poleL);
    const poleRStatus = this.formatPoleStatus(poleR);
    const tractionLabel = v.hasTractionPower ? 'TRUE' : 'FALSE';

    const alertActive = performance.now() < this.dewireAlertUntilMs;
    this.root.style.background = alertActive ? ALERT_BG : DEFAULT_BG;
    this.root.style.border = alertActive ? ALERT_BORDER : DEFAULT_BORDER;

    this.cameraBtn.textContent = `Камера: ${cameraMode} (C)`;

    let switchHint = '';
    let switchLine = 'Switch: —';
    for (let i = 0; i < snapshot.switches.length; i++) {
      const sw = snapshot.switches[i]!;
      if (sw.inApproachZone || sw.status !== 'approaching') {
        const statusText =
          sw.status === 'ok' ? 'OK' : sw.status === 'fail' ? 'FAIL' : 'APPROACH';
        if (sw.inApproachZone) {
          switchHint = '\nСтрелка: Газ = прямо, Без газа = направо';
        }
        switchLine = `Switch: [${sw.id}] -> [${sw.selectedBranch}] [${statusText}]`;
        if (sw.inApproachZone) break;
      }
    }

    const firstDoor = snapshot.doors[0];
    const doorRatio = firstDoor ? firstDoor.openRatio : 0;
    const doorLabel =
      doorRatio >= 0.99 ? 'Open' : doorRatio <= 0.01 ? 'Closed' : `${(doorRatio * 100).toFixed(0)}%`;
    const st = snapshot.stopState;
    const cm = snapshot.comfort;
    const rt = snapshot.route;
    const interlockTag = st.doorInterlockActive ? ' [БЛОК ТЯГИ]' : '';
    const blockNote = st.doorBlockReason ? `\n! ${st.doorBlockReason}` : '';
    const stopZoneLabel = st.inStopZone ? ' [В ЗОНЕ]' : '';
    const clampedRating = Math.min(100, Math.max(0, st.ratingScore));
    const nextDist = rt.nextStopName
      ? `${rt.nextStopName} (${rt.distanceToNextStopM.toFixed(0)}m)`
      : 'Финиш';

    if (cm.lastAlertMessage) {
      this.comfortBannerEl.textContent = cm.lastAlertMessage;
      this.comfortBannerEl.style.display = 'block';
    } else {
      this.comfortBannerEl.style.display = 'none';
    }

    // Компактная основная сводка: только ключевое.
    this.coreTelemetryEl.textContent =
      `speed: ${speedKmh.toFixed(1)} km/h [${gear}]${park} | Тяга: ${tractionLabel}\n` +
      `pos: (${v.position.x.toFixed(1)}, ${v.position.y.toFixed(1)}, ${v.position.z.toFixed(1)}) yaw=${yawDeg.toFixed(0)}°\n` +
      `Pole L: [${poleLStatus}] | R: [${poleRStatus}]\n` +
      `Двери: ${doorLabel}${interlockTag} | Пасс: ${st.passengersOnBoard} | Рейт: ${clampedRating} | Комф: ${cm.comfortIndex}%\n` +
      `След: ${nextDist}${blockNote}${switchHint}`;

    if (this.detailsOpen) {
      const elapsedMin = Math.floor(rt.elapsedTimeSec / 60)
        .toString()
        .padStart(2, '0');
      const elapsedSec = Math.floor(rt.elapsedTimeSec % 60)
        .toString()
        .padStart(2, '0');
      const deltaSign = rt.scheduleDeltaSec >= 0 ? '+' : '';

      const perfMem = (
        performance as unknown as {
          memory?: { usedJSHeapSize?: number; totalJSHeapSize?: number };
        }
      ).memory;
      const memText =
        perfMem && typeof perfMem.usedJSHeapSize === 'number'
          ? `${(perfMem.usedJSHeapSize / 1048576).toFixed(1)}/${((perfMem.totalJSHeapSize ?? 0) / 1048576).toFixed(0)} MB`
          : 'N/A (Safari)';
      const gpuText = perfInfo
        ? `Shadows=${perfInfo.shadowsEnabled ? 'ON' : 'OFF'} | Calls=${perfInfo.calls} | Geo=${perfInfo.geometries} Tex=${perfInfo.textures}`
        : '';

      this.detailsTelemetryEl.textContent =
        `Маршрут: ${rt.routeName} [${elapsedMin}:${elapsedSec}] (${deltaSign}${rt.scheduleDeltaSec.toFixed(0)}s)\n` +
        `steer: ${steerDeg.toFixed(1)}° | brake: ${v.pneumaticBrakePressureBar.toFixed(1)} bar | мас: ${st.passengerMassKg.toFixed(0)} kg\n` +
        `Ост: ${st.activeStopName ?? '—'}${stopZoneLabel} (ожидают ${st.waitingPassengers}) | Итог: ${st.lastStopResult} (${st.bumperErrorM.toFixed(2)}m)\n` +
        `Толчков: ${cm.joltCount} (торм: ${cm.hardBrakeCount}, пов: ${cm.hardTurnCount}) | Оценка: ${rt.finalGrade}\n` +
        `FPS: ${this.currentFps.toFixed(0)} | Mem: ${memText} | ${gpuText}\n` +
        switchLine;
    }
  }

  public dispose(): void {
    this.root.remove();
    this.showBtn.remove();
    this.roadsideOverlayEl?.remove();
    this.roadsideSummaryOverlayEl?.remove();
  }
}
