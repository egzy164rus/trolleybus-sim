export interface TouchControlsCallbacks {
  readonly onToggleDoors: () => void;
  readonly onToggleHandbrake: () => void;
  readonly onToggleReverse: () => void;
  readonly onReattachPoles: () => void;
  readonly onHorn: () => void;
  /** Повторно возобновить WebAudio из жеста пользователя (iOS suspend/resume). */
  readonly onAudioUnlock?: () => void;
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

/**
 * Полный выворот виртуального руля = ±720° (2 оборота от центра до упора) —
 * как в кабине (3D-руль ×18.48 от maxSteerAngleRad). Большой диапазон
 * снижает «остроту»: на полный угроз нужно вести пальцем2 оборота,
 * маппинг в [-1..+1] масштабируется автоматически (computeSteerFromWheelAngle).
 * Передние колёса автобуса при этом ≤ maxSteerAngleRad (≈39°) — не выворачиваются.
 */
const MAX_WHEEL_ANGLE_DEG = 720;
const WHEEL_DEADZONE_DEG = 6;
const WHEEL_RETURN_TRANSITION = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
const WHEEL_RETURN_BOOST_TRANSITION = 'transform 95ms cubic-bezier(0.22, 1, 0.36, 1)';
const THROTTLE_RISE_SEC = 0.8;
const THROTTLE_FALL_SEC = 0.3;
const BRAKE_RISE_SEC = 0.65;
const BRAKE_FALL_SEC = 0.25;

const PEDAL_BASE_SHADOW =
  '0 10px 26px rgba(2, 6, 23, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.22)';
const PEDAL_PRESSED_SHADOW =
  '0 3px 10px rgba(2, 6, 23, 0.35), inset 0 2px 6px rgba(0, 0, 0, 0.45)';

const TOUCH_ICON_DOORS =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2"/><line x1="12" y1="3" x2="12" y2="21"/></svg>';
const TOUCH_ICON_POLES =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
const TOUCH_ICON_HANDBRAKE =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M10 15V9h2.5a2 2 0 0 1 0 4H10"/></svg>';
const TOUCH_ICON_GEAR_D =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>';
const TOUCH_ICON_GEAR_R =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m6 13 6 6 6-6"/></svg>';
const TOUCH_ICON_HORN =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
const TOUCH_ICON_GAS =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>';
const TOUCH_ICON_BRAKE =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><line x1="8" y1="12" x2="16" y2="12"/></svg>';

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
  private throttleDisabled = false;
  private steeringReturnBoost = false;
  private brakeValue = 0;
  private throttleValue = 0;

  public constructor(callbacks: TouchControlsCallbacks) {
    this.visible =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    this.root = document.createElement('div');
    this.root.dataset.uiControl = 'true';
    this.root.addEventListener('pointerdown', () => callbacks.onAudioUnlock?.(), true);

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

    // ================= 1. КОМПАКТНЫЙ ВИРТУАЛЬНЫЙ РУЛЬ (СЛЕВА ВНИЗУ) =================
    this.wheelTouchZone = document.createElement('div');
    this.wheelTouchZone.dataset.uiControl = 'true';
    this.wheelTouchZone.dataset.touchControl = 'wheel';
    this.wheelTouchZone.style.cssText = [
      'position: fixed',
      'left: max(10px, env(safe-area-inset-left))',
      'bottom: max(10px, env(safe-area-inset-bottom))',
      'width: 104px',
      'height: 104px',
      'border-radius: 50%',
      'pointer-events: auto',
      'touch-action: none',
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'background: rgba(0, 0, 0, 0.14)',
      'backdrop-filter: blur(6px)',
      '-webkit-backdrop-filter: blur(6px)',
      'border: 1px solid rgba(255, 255, 255, 0.12)'
    ].join(';');

    this.wheelVisual = document.createElement('div');
    this.wheelVisual.style.cssText = [
      'width: 100px',
      'height: 100px',
      'border-radius: 50%',
      'transform: rotate(0deg)',
      `transition: ${WHEEL_RETURN_TRANSITION}`,
      'will-change: transform',
      'position: relative'
    ].join(';');

    // SVG компактного полупрозрачного руля (без лишнего текста)
    this.wheelVisual.innerHTML = `
      <svg viewBox="0 0 200 200" width="100" height="100" aria-hidden="true" style="display:block;pointer-events:none;opacity:0.86;">
        <defs>
          <radialGradient id="sinaraHubGrad" cx="45%" cy="35%" r="65%">
            <stop offset="0%" stop-color="rgba(51,65,85,0.78)"/>
            <stop offset="100%" stop-color="rgba(15,23,42,0.82)"/>
          </radialGradient>
        </defs>
        <circle cx="100" cy="100" r="84" fill="none" stroke="rgba(15,23,42,0.68)" stroke-width="18"/>
        <circle cx="100" cy="100" r="84" fill="none" stroke="rgba(148,163,184,0.45)" stroke-width="10"/>
        <circle cx="100" cy="100" r="89" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
        <rect x="95" y="9" width="10" height="13" rx="2" fill="#38bdf8"/>
        <path d="M 24 93 L 72 96 L 72 108 L 24 105 Z" fill="rgba(30,41,59,0.72)" stroke="rgba(148,163,184,0.3)" stroke-width="1.2"/>
        <path d="M 176 93 L 128 96 L 128 108 L 176 105 Z" fill="rgba(30,41,59,0.72)" stroke="rgba(148,163,184,0.3)" stroke-width="1.2"/>
        <path d="M 80 124 L 62 175 L 77 180 L 94 128 Z" fill="rgba(30,41,59,0.72)" stroke="rgba(148,163,184,0.3)" stroke-width="1.2"/>
        <path d="M 120 124 L 138 175 L 123 180 L 106 128 Z" fill="rgba(30,41,59,0.72)" stroke="rgba(148,163,184,0.3)" stroke-width="1.2"/>
        <circle cx="100" cy="103" r="32" fill="url(#sinaraHubGrad)" stroke="rgba(255,255,255,0.2)" stroke-width="2"/>
      </svg>
    `;

    // Компактная кнопка сигнала на ступице руля (только иконка)
    const hornBtn = document.createElement('button');
    hornBtn.type = 'button';
    hornBtn.dataset.uiControl = 'true';
    hornBtn.innerHTML = TOUCH_ICON_HORN;
    hornBtn.title = 'Сигнал';
    hornBtn.setAttribute('aria-label', 'Сигнал');
    hornBtn.style.cssText = [
      'position: absolute',
      'left: 50%',
      'top: 52%',
      'transform: translate(-50%, -50%)',
      'width: 24px',
      'height: 24px',
      'border-radius: 50%',
      'border: 1px solid rgba(255, 255, 255, 0.2)',
      'background: rgba(0, 0, 0, 0.35)',
      'color: #f8fafc',
      'display: flex',
      'align-items: center',
      'justify-content: center',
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

    // ================= 2. ПРАВАЯ ПАНЕЛЬ: КНОПКИ 46px + ПЕДАЛИ =================
    const rightDock = document.createElement('div');
    rightDock.style.cssText = [
      'position: fixed',
      'right: max(10px, env(safe-area-inset-right))',
      'bottom: max(10px, env(safe-area-inset-bottom))',
      'display: flex',
      'flex-direction: column',
      'align-items: flex-end',
      'gap: 8px',
      'pointer-events: none',
      'touch-action: none'
    ].join(';');

    const auxRow = document.createElement('div');
    auxRow.dataset.uiControl = 'true';
    auxRow.style.cssText = 'display: flex; gap: 8px; pointer-events: auto;';

    const doorsBtn = this.makeAuxButton('Двери', TOUCH_ICON_DOORS, 'rgba(2, 132, 199, 0.24)');
    doorsBtn.dataset.touchControl = 'doors';
    doorsBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onToggleDoors();
    });

    this.handbrakeBtn = this.makeAuxButton('Ручник', TOUCH_ICON_HANDBRAKE, 'rgba(0, 0, 0, 0.22)');
    this.handbrakeBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onToggleHandbrake();
    });

    this.reverseBtn = this.makeAuxButton('Ход (D/R)', TOUCH_ICON_GEAR_D, 'rgba(0, 0, 0, 0.22)');
    this.reverseBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onToggleReverse();
    });

    const polesBtn = this.makeAuxButton('Штанги', TOUCH_ICON_POLES, 'rgba(0, 0, 0, 0.22)');
    polesBtn.dataset.touchControl = 'poles';
    polesBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onReattachPoles();
    });

    auxRow.append(polesBtn, this.reverseBtn, this.handbrakeBtn, doorsBtn);

    const pedalsRow = document.createElement('div');
    pedalsRow.dataset.uiControl = 'true';
    pedalsRow.style.cssText = 'display: flex; align-items: flex-end; gap: 6px; pointer-events: none;';

    // Левая педаль — ТОРМОЗ (аккуратная компактная кнопка)
    const brakeCreated = this.makePedal(
      'Тормоз',
      TOUCH_ICON_BRAKE,
      44,
      54,
      'rgba(0, 0, 0, 0.22)',
      'rgba(248, 113, 113, 0.55)',
      '#f87171'
    );
    this.brakePedal = brakeCreated.pedal;
    this.brakePedal.dataset.touchControl = 'brake';
    this.brakeFill = brakeCreated.fill;

    // Правая педаль — ГАЗ (аккуратная компактная кнопка)
    const throttleCreated = this.makePedal(
      'Газ',
      TOUCH_ICON_GAS,
      44,
      66,
      'rgba(0, 0, 0, 0.22)',
      'rgba(74, 222, 128, 0.55)',
      '#4ade80'
    );
    this.throttlePedal = throttleCreated.pedal;
    this.throttlePedal.dataset.touchControl = 'throttle';
    this.throttleFill = throttleCreated.fill;

    this.bindPedalEvents();
    pedalsRow.append(this.brakePedal, this.throttlePedal);
    rightDock.append(auxRow, pedalsRow);

    this.root.append(this.wheelTouchZone, rightDock);
    document.body.appendChild(this.root);
  }

  private makeAuxButton(label: string, iconSvg: string, bg: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.uiControl = 'true';
    btn.dataset.touchAux = 'true';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = iconSvg;
    btn.style.cssText = [
      `background: ${bg}`,
      'backdrop-filter: blur(6px)',
      '-webkit-backdrop-filter: blur(6px)',
      'color: #f8fafc',
      'border: 1px solid rgba(255, 255, 255, 0.14)',
      'border-radius: 11px',
      'width: 46px',
      'height: 46px',
      'padding: 0',
      'display: inline-flex',
      'align-items: center',
      'justify-content: center',
      'touch-action: none'
    ].join(';');
    return btn;
  }

  private makePedal(
    label: string,
    iconSvg: string,
    width: number,
    height: number,
    bg: string,
    borderColor: string,
    accent: string
  ): { pedal: HTMLDivElement; fill: HTMLDivElement } {
    const pedal = document.createElement('div');
    pedal.dataset.uiControl = 'true';
    pedal.title = label;
    pedal.setAttribute('aria-label', label);
    pedal.style.cssText = [
      'position: relative',
      'overflow: hidden',
      `width: ${width}px`,
      `height: ${height}px`,
      `background: ${bg}`,
      'backdrop-filter: blur(6px)',
      '-webkit-backdrop-filter: blur(6px)',
      `border: 1px solid ${borderColor}`,
      'border-radius: 8px',
      `box-shadow: ${PEDAL_BASE_SHADOW}`,
      'pointer-events: auto',
      'touch-action: none',
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'box-sizing: border-box',
      'transition: transform 60ms ease, box-shadow 60ms ease'
    ].join(';');

    const fill = document.createElement('div');
    fill.style.cssText = [
      'position: absolute',
      'left: 0',
      'right: 0',
      'bottom: 0',
      'height: 0%',
      `background: ${accent}`,
      'opacity: 0.34',
      'pointer-events: none'
    ].join(';');

    const iconWrap = document.createElement('div');
    iconWrap.style.cssText = `position: relative; z-index: 1; color: ${accent}; pointer-events: none;`;
    iconWrap.innerHTML = iconSvg;

    pedal.append(fill, iconWrap);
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
      e.stopPropagation();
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
      this.wheelVisual.style.transition = this.getWheelReturnTransition();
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
      e.stopPropagation();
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
      if (this.throttleDisabled || this.throttlePointerId !== null) return;
      e.preventDefault();
      e.stopPropagation();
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
    this.handbrakeBtn.style.background = handbrakeActive
      ? 'rgba(185, 28, 28, 0.45)'
      : 'rgba(0, 0, 0, 0.22)';
    this.reverseBtn.style.background = reverseGear
      ? 'rgba(217, 119, 6, 0.45)'
      : 'rgba(0, 0, 0, 0.22)';
    const nextGear = reverseGear ? 'R' : 'D';
    if (this.reverseBtn.dataset.gear !== nextGear) {
      this.reverseBtn.dataset.gear = nextGear;
      this.reverseBtn.innerHTML = reverseGear ? TOUCH_ICON_GEAR_R : TOUCH_ICON_GEAR_D;
      this.reverseBtn.title = reverseGear ? 'Задний ход (R)' : 'Вперёд (D)';
    }
    this.brakeFill.style.height = `${Math.round(this.brakeValue * 100)}%`;
    this.throttleFill.style.height = `${Math.round(this.throttleValue * 100)}%`;
  }

  public setSteeringReturnBoost(enabled: boolean): void {
    this.steeringReturnBoost = enabled;
  }

  public getWheelReturnTransition(): string {
    return this.steeringReturnBoost
      ? WHEEL_RETURN_BOOST_TRANSITION
      : WHEEL_RETURN_TRANSITION;
  }

  public setThrottleDisabled(disabled: boolean): void {
    this.throttleDisabled = disabled;
    this.throttlePedal.dataset.disabled = disabled ? 'true' : 'false';
    this.throttlePedal.style.opacity = disabled ? '0.4' : '1';
    this.throttlePedal.style.cursor = disabled ? 'not-allowed' : 'pointer';
    if (disabled) {
      this.throttlePressed = false;
      this.throttlePointerId = null;
      this.throttleValue = 0;
      this.throttleFill.style.height = '0%';
      this.throttlePedal.style.transform = 'translateY(0) scale(1)';
      this.throttlePedal.style.boxShadow = PEDAL_BASE_SHADOW;
    }
  }

  public sampleAxes(dtSec = 1 / 120): TouchAxesSample {
    this.throttleValue = this.throttleDisabled
      ? 0
      : stepAnalogPedal(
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
    this.wheelVisual.style.transition = this.getWheelReturnTransition();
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
