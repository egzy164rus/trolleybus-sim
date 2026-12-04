import type { CameraRig } from './camera-rig';

export interface CameraControllerOptions {
  readonly element: HTMLElement;
  readonly rig: CameraRig;
  readonly yawSensitivityRadPerPx?: number;
  readonly pitchSensitivityRadPerPx?: number;
  readonly wheelZoomSensitivity?: number;
}

/**
 * Проверяет, принадлежит ли событие UI-элементу (кнопки, педали, руль, оверлеи),
 * по которому свайпы/нажатия НЕ должны вращать камеру.
 */
export function isUiControlEventTarget(
  target: EventTarget | null,
  canvasElement: HTMLElement | null
): boolean {
  if (!target) return false;
  if (canvasElement && target === canvasElement) return false;

  const el = target as {
    tagName?: string;
    closest?: (selector: string) => unknown;
    getAttribute?: (name: string) => string | null;
  };
  if (typeof el.closest === 'function') {
    if (
      el.closest(
        'button, input, select, textarea, a, [data-ui-control="true"], [role="dialog"]'
      ) !== null
    ) {
      return true;
    }
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SVG' || tag === 'PATH') {
    return true;
  }
  return canvasElement !== null && target !== canvasElement;
}

/**
 * Контроллер свободной камеры:
 * - 1 палец / ЛКМ по свободной области canvas -> вращение орбиты (Yaw + Pitch);
 * - 2 пальца (pinch) / колесо мыши -> зум (5..40 м);
 * - События поверх кнопок HUD / педалей / руля игнорируются.
 */
export class CameraController {
  private readonly element: HTMLElement;
  private readonly rig: CameraRig;
  private readonly yawSens: number;
  private readonly pitchSens: number;
  private readonly wheelSens: number;

  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private prevPinchDist: number | null = null;
  private disposed = false;

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.disposed) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (isUiControlEventTarget(e.target, this.element)) return;

    this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.activePointers.size === 2) {
      this.prevPinchDist = this.computePinchDistance();
    } else {
      this.prevPinchDist = null;
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.disposed) return;
    const prev = this.activePointers.get(e.pointerId);
    if (!prev) return;

    const currX = e.clientX;
    const currY = e.clientY;
    const dx = currX - prev.x;
    const dy = currY - prev.y;
    prev.x = currX;
    prev.y = currY;

    if (this.activePointers.size === 1) {
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        this.rig.applyOrbitDelta(-dx * this.yawSens, dy * this.pitchSens);
      }
    } else if (this.activePointers.size === 2) {
      const dist = this.computePinchDistance();
      if (this.prevPinchDist !== null && dist !== null && this.prevPinchDist > 0) {
        const deltaDist = this.prevPinchDist - dist;
        this.rig.applyZoomDelta(deltaDist * 0.045);
      }
      this.prevPinchDist = dist;
    }
  };

  private readonly onPointerUpOrCancel = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size < 2) {
      this.prevPinchDist = null;
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.disposed) return;
    if (isUiControlEventTarget(e.target, this.element)) return;
    e.preventDefault();
    this.rig.applyZoomDelta(e.deltaY * this.wheelSens);
  };

  public constructor(options: CameraControllerOptions) {
    this.element = options.element;
    this.rig = options.rig;
    this.yawSens = options.yawSensitivityRadPerPx ?? 0.0055;
    this.pitchSens = options.pitchSensitivityRadPerPx ?? 0.0045;
    this.wheelSens = options.wheelZoomSensitivity ?? 0.014;

    this.element.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUpOrCancel);
    window.addEventListener('pointercancel', this.onPointerUpOrCancel);
    this.element.addEventListener('wheel', this.onWheel, { passive: false });
  }

  public getActivePointerCount(): number {
    return this.activePointers.size;
  }

  private computePinchDistance(): number | null {
    if (this.activePointers.size < 2) return null;
    const iter = this.activePointers.values();
    const p1 = iter.next().value as { x: number; y: number } | undefined;
    const p2 = iter.next().value as { x: number; y: number } | undefined;
    if (!p1 || !p2) return null;
    return Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  public dispose(): void {
    this.disposed = true;
    this.activePointers.clear();
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUpOrCancel);
    window.removeEventListener('pointercancel', this.onPointerUpOrCancel);
    this.element.removeEventListener('wheel', this.onWheel);
  }
}
