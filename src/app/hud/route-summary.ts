import type { ComfortSnapshot, RouteGrade, RouteSnapshot } from '@shared/index';

function formatElapsed(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const mm = Math.floor(total / 60)
    .toString()
    .padStart(2, '0');
  const ss = (total % 60).toString().padStart(2, '0');
  return `${mm}:${ss}`;
}

function gradeColor(grade: RouteGrade): string {
  switch (grade) {
    case 'A':
      return '#22c55e';
    case 'B':
      return '#38bdf8';
    case 'C':
      return '#facc15';
    case 'D':
      return '#ef4444';
  }
}

/**
 * Финальный экран завершения маршрута (ШАГ 10).
 * Появляется с fade-in поверх сцены (position: fixed, z-index: 1000).
 */
export class RouteSummaryOverlay {
  private readonly overlay: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly gradeEl: HTMLDivElement;
  private readonly statsEl: HTMLDivElement;
  private visible = false;

  public constructor(onRestart: () => void) {
    this.overlay = document.createElement('div');
    this.overlay.style.cssText = [
      'position: fixed',
      'inset: 0',
      'z-index: 1000',
      'display: none',
      'align-items: center',
      'justify-content: center',
      'background: rgba(2, 6, 23, 0.84)',
      'backdrop-filter: blur(4px)',
      'opacity: 0',
      'transition: opacity 320ms ease',
      'font-family: inherit',
      'color: #f8fafc',
      'padding: 16px'
    ].join(';');

    const card = document.createElement('div');
    card.style.cssText = [
      'background: rgba(15, 23, 42, 0.96)',
      'border: 1px solid rgba(56, 189, 248, 0.45)',
      'border-radius: 14px',
      'padding: 24px 28px',
      'max-width: 420px',
      'width: 100%',
      'box-shadow: 0 24px 48px rgba(0, 0, 0, 0.55)',
      'text-align: center'
    ].join(';');

    const badge = document.createElement('div');
    badge.style.cssText =
      'font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #38bdf8; margin-bottom: 6px;';
    badge.textContent = 'Рейс завершён';

    this.titleEl = document.createElement('div');
    this.titleEl.style.cssText = 'font-size: 18px; font-weight: 700; margin-bottom: 14px;';

    this.gradeEl = document.createElement('div');
    this.gradeEl.style.cssText =
      'font-size: 56px; font-weight: 800; line-height: 1; margin: 6px 0 16px 0;';

    this.statsEl = document.createElement('div');
    this.statsEl.style.cssText = [
      'text-align: left',
      'background: rgba(30, 41, 59, 0.65)',
      'border-radius: 10px',
      'padding: 12px 14px',
      'margin-bottom: 18px',
      'font-size: 13px',
      'line-height: 1.7',
      'white-space: pre-line'
    ].join(';');

    const restartBtn = document.createElement('button');
    restartBtn.textContent = 'Начать заново';
    restartBtn.style.cssText = [
      'width: 100%',
      'background: #0284c7',
      'color: #ffffff',
      'border: none',
      'border-radius: 8px',
      'padding: 11px 16px',
      'font-size: 14px',
      'font-weight: 700',
      'font-family: inherit',
      'cursor: pointer'
    ].join(';');
    restartBtn.addEventListener('click', onRestart);

    card.append(badge, this.titleEl, this.gradeEl, this.statsEl, restartBtn);
    this.overlay.appendChild(card);
    document.body.appendChild(this.overlay);
  }

  public show(route: RouteSnapshot, comfort: ComfortSnapshot, ratingScore: number): void {
    if (this.visible) return;
    this.visible = true;

    const clampedRating = Math.min(100, Math.max(0, Math.round(ratingScore)));
    this.titleEl.textContent = route.routeName;
    this.gradeEl.textContent = route.finalGrade;
    this.gradeEl.style.color = gradeColor(route.finalGrade);

    this.statsEl.textContent =
      `Оценка: ${route.finalGrade}\n` +
      `Итоговый рейтинг: ${clampedRating} / 100\n` +
      `Индекс комфорта: ${comfort.comfortIndex}% (толчков: ${route.joltCount})\n` +
      `Время в пути: ${formatElapsed(route.elapsedTimeSec)}\n` +
      `Пассажиров перевезено: ${route.totalPassengersServed}\n` +
      `Точных остановок (stop_perfect): ${route.stopsPerfect} из ${route.totalStops}\n` +
      `Сходов штанг: ${route.dewireCount}`;

    this.overlay.style.display = 'flex';
    this.overlay.style.opacity = '0';
    requestAnimationFrame(() => {
      this.overlay.style.opacity = '1';
    });
  }

  public hide(): void {
    this.visible = false;
    this.overlay.style.opacity = '0';
    this.overlay.style.display = 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public dispose(): void {
    this.overlay.remove();
  }
}
