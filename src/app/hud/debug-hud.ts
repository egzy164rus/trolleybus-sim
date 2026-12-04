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
  private dewireAlertUntilMs = 0;
  private hudVisible = true;
  private detailsOpen = false;
  private fpsFrames = 0;
  private fpsLastMs = 0;
  private currentFps = 0;

  public constructor(callbacks: DebugHudCallbacks) {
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

  public update(snapshot: SimSnapshot, cameraMode: CameraMode, perfInfo?: HudPerfInfo): void {
    const nowMs = performance.now();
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
  }
}
