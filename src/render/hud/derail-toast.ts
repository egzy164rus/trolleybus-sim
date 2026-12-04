import type { SwitchTraversalReason } from '@shared/index';

export const DERAIL_TOAST_DURATION_S = 3.0;

export const DERAIL_REASON_MESSAGES: Readonly<Record<SwitchTraversalReason, string>> = {
  out_of_tolerance: 'Сход штанг: превышен боковой допуск',
  too_slow: 'Сход штанг: слишком медленно на стрелке',
  too_fast: 'Сход штанг: слишком быстро на стрелке',
  no_edge: 'Сход штанг: нет ветки провода'
};

export function getDerailToastMessage(reason: SwitchTraversalReason): string {
  return DERAIL_REASON_MESSAGES[reason];
}

/**
 * Неблокирующий HUD-тост уведомления о сходе токоприёмников на стрелке.
 * Длительность показа (3 с) отсчитывается строго по детерминированному времени nowS из SimClock.
 */
export class DerailToast {
  private readonly durationS: number;
  private readonly el: HTMLDivElement | null = null;
  private visible = false;
  private text = '';
  private shownAtS = Number.NEGATIVE_INFINITY;

  public constructor(durationS = DERAIL_TOAST_DURATION_S) {
    this.durationS = durationS;
    if (typeof document !== 'undefined') {
      const div = document.createElement('div');
      div.style.cssText = [
        'position: fixed',
        'top: max(16px, env(safe-area-inset-top))',
        'left: 50%',
        'transform: translateX(-50%)',
        'z-index: 30',
        'display: none',
        'pointer-events: none',
        'background: rgba(127, 29, 29, 0.92)',
        'border: 1px solid #ef4444',
        'border-radius: 6px',
        'padding: 8px 14px',
        'color: #fef2f2',
        'font-size: 13px',
        'font-weight: 700',
        'box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35)'
      ].join(';');
      document.body.appendChild(div);
      this.el = div;
    }
  }

  public show(reason: SwitchTraversalReason, nowS: number): void {
    this.text = getDerailToastMessage(reason);
    this.shownAtS = nowS;
    this.visible = true;
    if (this.el) {
      this.el.textContent = this.text;
      this.el.style.display = 'block';
    }
  }

  public update(nowS: number): void {
    if (!this.visible) return;
    if (nowS - this.shownAtS >= this.durationS) {
      this.hide();
    }
  }

  public hide(): void {
    this.visible = false;
    this.shownAtS = Number.NEGATIVE_INFINITY;
    if (this.el) {
      this.el.style.display = 'none';
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public getText(): string {
    return this.text;
  }

  public dispose(): void {
    this.hide();
    this.el?.remove();
  }
}
