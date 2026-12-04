export interface TouchControlsCallbacks {
  readonly onToggleDoors: () => void;
  readonly onToggleHandbrake: () => void;
  readonly onToggleReverse: () => void;
  readonly onReattachPoles: () => void;
  readonly onHorn: () => void;
}

export interface TouchAxesSample {
  readonly steer: number;
  readonly throttle: number;
  readonly brake: number;
}

function clamp(val: number, min: number, max: number): number {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

/**
 * Кратчайшая угловая дельта (-PI, +PI] для бесшовного вращения руля через 6 часов.
 */
export function shortestAngleDeltaRad(prevRad: number, currRad: number): number {
  return Math.atan2(Math.sin(currRad - prevRad), Math.cos(currRad - prevRad));
}

/**
 * Маппинг угла виртуального руля [-maxAngleDeg .. +maxAngleDeg] в raw.steer [-1 .. +1]
 * с центральной мёртвой зоной deadzoneDeg.
 * Отрицательный угол (против часовой) = влево (-1), положительный = вправо (+1).
 */
export function computeSteerFromWheelAngle(
  angleDeg: number,
  maxAngleDeg = 120,
  deadzoneDeg = 6
): number {
  const clamped = clamp(angleDeg, -maxAngleDeg, maxAngleDeg);
  const absAngle = Math.abs(clamped);
  if (absAngle <= deadzoneDeg) return 0;
  const span = Math.max(1, maxAngleDeg - deadzoneDeg);
  const norm = (absAngle - deadzoneDeg) / span;
  return clamped < 0 ? -norm : norm;
}

/**
 * Плавная линейная аппроксимация аналоговой педали для сенсорного экрана.
 */
export function stepAnalogPedal(
  current: number,
  pressed: boolean,
  dtSec: number,
  riseSec = 0.8,
  fallSec = 0.28
): number {
  if (dtSec <= 0) return clamp(current, 0, 1);
  if (pressed) {
    const rate = riseSec > 0 ? 1 / riseSec : 100;
    return clamp(current + rate * dtSec, 0, 1);
  }
  const rate = fallSec > 0 ? 1 / fallSec : 100;
  return clamp(current - rate * dtSec, 0, 1);
}

const MAX_WHEEL_ANGLE_DEG = 120;
const WHEEL_DEADZONE_DEG = 6;
const WHEEL_RETURN_TRANSITION = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
const THROTTLE_RISE_SEC = 0.8;
const THROTTLE_FALL_SEC = 0.3;
const BRAKE_RISE_SEC = 0.65;
const BRAKE_FALL_SEC = 0.25;

const PEDAL_BASE_SHADOW = '0 7px 0 #0f172a, 0 12px 20px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255,255,255,0.22)';
const PEDAL_PRESSED_SHADOW = '0 2px 0 #0f172a, 0 4px 8px rgba(0, 0, 0, 0.45), inset 0 2px 4px rgba(0,0,0,0.45)';

/**
 * Мобильное тач-управление (ШАГ 12):
 * - слева внизу: виртуальный руль троллейбуса Синара (±120°, мёртвая зона ±6°, автовозврат, сигнал)
 * - справа внизу: объёмные педали ТОРМОЗ (левее) и ГАЗ (правее) + быстрые кнопки
 * - полноценный мультитач через независимые pointerId и setPointerCapture
 * - автоматический показ на сенсорных экранах (pointer: coarse) или вручную из HUD
 */
export class TouchControls {
  private readonly root: HTMLDivElement;
  private readonly wheelTouchZone: HTMLDivElement;
  private readonly wheelVisual: HTMLDivElement;
  private readonly brakePedal: HTMLDivElement;
  private readonly throttlePedal: HTMLDivElement;
  private readonly brakeFill: HTMLDivElement;
  private readonly throttleFill: HTMLDivElement;
  private readonly handbrakeBtn: HTMLButtonElement;
  private readonly reverseBtn: HTMLButtonElement;

  private visible: boolean;
  private wheelAngleDeg = 0;
  private steerPointerId: number | null = null;
  private prevPointerAngleRad = 0;

  private brakePointerId: number | null = null;
  private throttlePointerId: number | null = null;
  private brakePressed = false;
  private throttlePressed = false;
  private brakeValue = 0;
  private throttleValue = 0;

  public constructor(callbacks: TouchControlsCallbacks) {
    this.visible =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    this.root = document.createElement('div');
    this.root.style.cssText = [
      'position: fixed',
      'inset: 0',
      'z-index: 20',
      'pointer-events: none',
      'touch-action: none',
      'user-select: none',
      '-webkit-user-select: none',
      `display: ${this.visible ? 'block' : 'none'}`
    ].join(';');

    // ================= 1. ВИРТУАЛЬНЫЙ РУЛЬ СИНАРА (СЛЕВА ВНИЗУ) =================
    this.wheelTouchZone = document.createElement('div');
    this.wheelTouchZone.style.cssText = [
      'position: fixed',
      'left: max(14px, env(safe-area-inset-left))',
      'bottom: max(14px, env(safe-area-inset-bottom))',
      'width: 158px',
      'height: 158px',
      'border-radius: 50%',
      'pointer-events: auto',
      'touch-action: none',
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'filter: drop-shadow(0 8px 18px rgba(0, 0, 0, 0.55))'
    ].join(';');

    this.wheelVisual = document.createElement('div');
    this.wheelVisual.style.cssText = [
      'width: 154px',
      'height: 154px',
      'border-radius: 50%',
      'transform: rotate(0deg)',
      `transition: ${WHEEL_RETURN_TRANSITION}`,
      'will-change: transform',
      'position: relative'
    ].join(';');

    // SVG руля в стиле троллейбуса Синара: тёмный обод, метка 12ч, 4 спицы, массивная ступица
    this.wheelVisual.innerHTML = `
      <svg viewBox="0 0 200 200" width="154" height="154" aria-hidden="true" style="display:block;pointer-events:none;">
        <defs>
          <radialGradient id="sinaraHubGrad" cx="45%" cy="35%" r="65%">
            <stop offset="0%" stop-color="#334155"/>
            <stop offset="100%" stop-color="#0f172a"/>
          </radialGradient>
        </defs>
        <!-- Обод -->
        <circle cx="100" cy="100" r="84" fill="none" stroke="#0f172a" stroke-width="22"/>
        <circle cx="100" cy="100" r="84" fill="none" stroke="#334155" stroke-width="14"/>
        <circle cx="100" cy="100" r="89" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="1.5"/>
        <!-- Нулевая метка сверху (12 часов) -->
        <rect x="95" y="9" width="10" height="14" rx="2" fill="#38bdf8"/>
        <!-- Спицы (левая, правая, нижние) -->
        <path d="M 24 92 L 72 95 L 72 110 L 24 106 Z" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>
        <path d="M 176 92 L 128 95 L 128 110 L 176 106 Z" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>
        <path d="M 80 124 L 62 175 L 77 180 L 94 128 Z" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>
        <path d="M 120 124 L 138 175 L 123 180 L 106 128 Z" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>
        <!-- Массивная центральная ступица -->
        <circle cx="100" cy="103" r="36" fill="url(#sinaraHubGrad)" stroke="#475569" stroke-width="2.5"/>
        <circle cx="100" cy="103" r="26" fill="none" stroke="rgba(56,189,248,0.35)" stroke-width="1.5"/>
        <text x="100" y="96" text-anchor="middle" fill="#94a3b8" font-size="9" font-weight="700" font-family="sans-serif" letter-spacing="1">СИНАРА</text>
      </svg>
    `;

    // Кнопка сигнала на ступице руля
    const hornBtn = document.createElement('button');
    hornBtn.type = 'button';
    hornBtn.textContent = '📢';
    hornBtn.title = 'Сигнал';
    hornBtn.style.cssText = [
      'position: absolute',
      'left: 50%',
      'top: 56%',
      'transform: translate(-50%, -50%)',
      'width: 34px',
      'height: 24px',
      'border-radius: 6px',
      'border: 1px solid #64748b',
      'background: rgba(30, 41, 59, 0.9)',
      'color: #f8fafc',
      'font-size: 12px',
      'line-height: 1',
      'padding: 0',
      'cursor: pointer',
      'touch-action: none'
    ].join(';');
    hornBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      callbacks.onHorn();
    });

    this.wheelVisual.appendChild(hornBtn);
    this.wheelTouchZone.appendChild(this.wheelVisual);
    this.bindWheelEvents();

    // ================= 2. ПРАВАЯ ПАНЕЛЬ: ВСПОМОГАТЕЛЬНЫЕ КНОПКИ + ПЕДАЛИ =================
    const rightDock = document.createElement('div');
    rightDock.style.cssText = [
      'position: fixed',
      'right: max(14px, env(safe-area-inset-right))',
      'bottom: max(14px, env(safe-area-inset-bottom))',
      'display: flex',
      'flex-direction: column',
      'align-items: flex-end',
      'gap: 10px',
      'pointer-events: none',
      'touch-action: none'
    ].join(';');

    const auxRow = document.createElement('div');
    auxRow.style.cssText = 'display: flex; gap: 6px; pointer-events: auto;';

    const doorsBtn = this.makeAuxButton('Двери', '#0284c7');
    doorsBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      callbacks.onToggleDoors();
    });

    this.handbrakeBtn = this.makeAuxButton('Ручник', '#334155');
    this.handbrakeBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      callbacks.onToggleHandbrake();
    });

    this.reverseBtn = this.makeAuxButton('D / R', '#334155');
    this.reverseBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      callbacks.onToggleReverse();
    });

    const polesBtn = this.makeAuxButton('Штанги', '#334155');
    polesBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      callbacks.onReattachPoles();
    });

    auxRow.append(polesBtn, this.reverseBtn, this.handbrakeBtn, doorsBtn);

    const pedalsRow = document.createElement('div');
    pedalsRow.style.cssText = 'display: flex; align-items: flex-end; gap: 12px; pointer-events: none;';

    // Левая педаль — ТОРМОЗ (красно-серая)
    const brakeCreated = this.makePedal(
      'ТОРМОЗ',
      68,
      96,
      'linear-gradient(180deg, #475569 0%, #334155 45%, #7f1d1d 100%)',
      '#ef4444'
    );
    this.brakePedal = brakeCreated.pedal;
    this.brakeFill = brakeCreated.fill;

    // Правая педаль — ГАЗ (зелёно-серая)
    const throttleCreated = this.makePedal(
      'ГАЗ',
      68,
      118,
      'linear-gradient(180deg, #475569 0%, #334155 45%, #14532d 100%)',
      '#22c55e'
    );
    this.throttlePedal = throttleCreated.pedal;
    this.throttleFill = throttleCreated.fill;

    this.bindPedalEvents();
    pedalsRow.append(this.brakePedal, this.throttlePedal);
    rightDock.append(auxRow, pedalsRow);

    this.root.append(this.wheelTouchZone, rightDock);
    document.body.appendChild(this.root);
  }

  private makeAuxButton(label: string, bg: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.style.cssText = [
      `background: ${bg}`,
      'color: #f8fafc',
      'border: 1px solid rgba(148, 163, 184, 0.45)',
      'border-radius: 7px',
      'padding: 7px 10px',
      'font-size: 11px',
      'font-weight: 700',
      'font-family: inherit',
      'touch-action: none',
      'opacity: 0.9'
    ].join(';');
    return btn;
  }

  private makePedal(
    label: string,
    width: number,
    height: number,
    gradient: string,
    accent: string
  ): { pedal: HTMLDivElement; fill: HTMLDivElement } {
    const pedal = document.createElement('div');
    pedal.style.cssText = [
      'position: relative',
      'overflow: hidden',
      `width: ${width}px`,
      `height: ${height}px`,
      `background: ${gradient}`,
      `border: 2px solid ${accent}`,
      'border-radius: 10px 10px 6px 6px',
      `box-shadow: ${PEDAL_BASE_SHADOW}`,
      'pointer-events: auto',
      'touch-action: none',
      'display: flex',
      'flex-direction: column',
      'align-items: center',
      'justify-content: space-between',
      'padding: 10px 4px',
      'box-sizing: border-box',
      'transition: transform 60ms ease, box-shadow 60ms ease',
      'background-image: repeating-linear-gradient(0deg, rgba(255,255,255,0.06) 0px, rgba(255,255,255,0.06) 3px, transparent 3px, transparent 9px), ' +
        gradient
    ].join(';');

    const fill = document.createElement('div');
    fill.style.cssText = [
      'position: absolute',
      'left: 0',
      'right: 0',
      'bottom: 0',
      'height: 0%',
      `background: ${accent}`,
      'opacity: 0.32',
      'pointer-events: none'
    ].join(';');

    const bar = document.createElement('div');
    bar.style.cssText = `position: relative; z-index: 1; width: 72%; height: 4px; border-radius: 2px; background: ${accent};`;

    const text = document.createElement('div');
    text.textContent = label;
    text.style.cssText =
      'position: relative; z-index: 1; font-size: 10px; font-weight: 800; letter-spacing: 0.04em; color: #f8fafc; pointer-events: none;';

    pedal.append(fill, bar, text);
    return { pedal, fill };
  }

  private getPointerAngleFromWheelCenter(clientX: number, clientY: number): number {
    const rect = this.wheelTouchZone.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.5;
    return Math.atan2(clientX - cx, -(clientY - cy));
  }

  private bindWheelEvents(): void {
    const zone = this.wheelTouchZone;

    zone.addEventListener('pointerdown', (e) => {
      if (this.steerPointerId !== null) return;
      e.preventDefault();
      this.steerPointerId = e.pointerId;
      if (typeof zone.setPointerCapture === 'function') {
        zone.setPointerCapture(e.pointerId);
      }
      this.wheelVisual.style.transition = 'none';
      this.prevPointerAngleRad = this.getPointerAngleFromWheelCenter(e.clientX, e.clientY);
    });

    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.steerPointerId) return;
      e.preventDefault();
      const currAngleRad = this.getPointerAngleFromWheelCenter(e.clientX, e.clientY);
      const deltaDeg = (shortestAngleDeltaRad(this.prevPointerAngleRad, currAngleRad) * 180) / Math.PI;
      this.prevPointerAngleRad = currAngleRad;
      this.wheelAngleDeg = clamp(
        this.wheelAngleDeg + deltaDeg,
        -MAX_WHEEL_ANGLE_DEG,
        MAX_WHEEL_ANGLE_DEG
      );
      this.wheelVisual.style.transform = `rotate(${this.wheelAngleDeg.toFixed(1)}deg)`;
    });

    const releaseWheel = (e: PointerEvent): void => {
      if (e.pointerId !== this.steerPointerId) return;
      this.steerPointerId = null;
      this.wheelAngleDeg = 0;
      this.wheelVisual.style.transition = WHEEL_RETURN_TRANSITION;
      this.wheelVisual.style.transform = 'rotate(0deg)';
    };

    zone.addEventListener('pointerup', releaseWheel);
    zone.addEventListener('pointercancel', releaseWheel);
  }

  private bindPedalEvents(): void {
    const setPedalPressed = (el: HTMLDivElement, pressed: boolean): void => {
      el.style.transform = pressed ? 'translateY(5px) scale(0.96)' : 'translateY(0) scale(1)';
      el.style.boxShadow = pressed ? PEDAL_PRESSED_SHADOW : PEDAL_BASE_SHADOW;
    };

    // Педаль ТОРМОЗ
    this.brakePedal.addEventListener('pointerdown', (e) => {
      if (this.brakePointerId !== null) return;
      e.preventDefault();
      this.brakePointerId = e.pointerId;
      if (typeof this.brakePedal.setPointerCapture === 'function') {
        this.brakePedal.setPointerCapture(e.pointerId);
      }
      this.brakePressed = true;
      setPedalPressed(this.brakePedal, true);
    });

    const releaseBrake = (e: PointerEvent): void => {
      if (e.pointerId !== this.brakePointerId) return;
      this.brakePointerId = null;
      this.brakePressed = false;
      setPedalPressed(this.brakePedal, false);
    };
    this.brakePedal.addEventListener('pointerup', releaseBrake);
    this.brakePedal.addEventListener('pointercancel', releaseBrake);

    // Педаль ГАЗ
    this.throttlePedal.addEventListener('pointerdown', (e) => {
      if (this.throttlePointerId !== null) return;
      e.preventDefault();
      this.throttlePointerId = e.pointerId;
      if (typeof this.throttlePedal.setPointerCapture === 'function') {
        this.throttlePedal.setPointerCapture(e.pointerId);
      }
      this.throttlePressed = true;
      setPedalPressed(this.throttlePedal, true);
    });

    const releaseThrottle = (e: PointerEvent): void => {
      if (e.pointerId !== this.throttlePointerId) return;
      this.throttlePointerId = null;
      this.throttlePressed = false;
      setPedalPressed(this.throttlePedal, false);
    };
    this.throttlePedal.addEventListener('pointerup', releaseThrottle);
    this.throttlePedal.addEventListener('pointercancel', releaseThrottle);
  }

  public syncStates(handbrakeActive: boolean, reverseGear: boolean): void {
    this.handbrakeBtn.style.background = handbrakeActive ? '#b91c1c' : '#334155';
    this.reverseBtn.style.background = reverseGear ? '#d97706' : '#334155';
    this.reverseBtn.textContent = reverseGear ? 'Задний (R)' : 'Вперёд (D)';
    this.brakeFill.style.height = `${Math.round(this.brakeValue * 100)}%`;
    this.throttleFill.style.height = `${Math.round(this.throttleValue * 100)}%`;
  }

  public sampleAxes(dtSec = 1 / 120): TouchAxesSample {
    this.throttleValue = stepAnalogPedal(
      this.throttleValue,
      this.throttlePressed,
      dtSec,
      THROTTLE_RISE_SEC,
      THROTTLE_FALL_SEC
    );
    this.brakeValue = stepAnalogPedal(
      this.brakeValue,
      this.brakePressed,
      dtSec,
      BRAKE_RISE_SEC,
      BRAKE_FALL_SEC
    );
    return {
      steer: computeSteerFromWheelAngle(
        this.wheelAngleDeg,
        MAX_WHEEL_ANGLE_DEG,
        WHEEL_DEADZONE_DEG
      ),
      throttle: this.throttleValue,
      brake: this.brakeValue
    };
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.style.display = visible ? 'block' : 'none';
    if (!visible) {
      this.reset();
    }
  }

  public toggleVisible(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  public reset(): void {
    this.steerPointerId = null;
    this.brakePointerId = null;
    this.throttlePointerId = null;
    this.brakePressed = false;
    this.throttlePressed = false;
    this.wheelAngleDeg = 0;
    this.brakeValue = 0;
    this.throttleValue = 0;
    this.brakeFill.style.height = '0%';
    this.throttleFill.style.height = '0%';
    this.wheelVisual.style.transition = WHEEL_RETURN_TRANSITION;
    this.wheelVisual.style.transform = 'rotate(0deg)';
    this.brakePedal.style.transform = 'translateY(0) scale(1)';
    this.brakePedal.style.boxShadow = PEDAL_BASE_SHADOW;
    this.throttlePedal.style.transform = 'translateY(0) scale(1)';
    this.throttlePedal.style.boxShadow = PEDAL_BASE_SHADOW;
  }

  public dispose(): void {
    this.root.remove();
  }
}
