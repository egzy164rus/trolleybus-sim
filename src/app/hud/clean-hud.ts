/**
 * Чистый HUD: спидометр + индикатор состояния штанг (иконки).
 * Без отладочных цифр и кнопок — только то, что нужно за рулём.
 * Разметка/стили — в index.html (#clean-hud); здесь — обновление состояния.
 *
 * Показывается всегда, кроме ?debug=1 (там свой DebugHud со спидометром).
 */
export type CleanPoleState = 'on_wire' | 'dewired' | 'stowed' | 'moving' | 'unknown';

export class CleanHud {
  private readonly root: HTMLDivElement;
  private readonly speedValue: HTMLElement;
  private readonly poleLeft: HTMLElement;
  private readonly poleRight: HTMLElement;
  private lastKmh = -1;

  public constructor() {
    this.root = document.getElementById('clean-hud') as HTMLDivElement;
    if (!this.root) throw new Error('CleanHud: нет #clean-hud в index.html');
    this.speedValue = this.root.querySelector('.hud-speed-value') as HTMLElement;
    this.poleLeft = this.root.querySelector('.pole-ind[data-side="left"]') as HTMLElement;
    this.poleRight = this.root.querySelector('.pole-ind[data-side="right"]') as HTMLElement;
    // Видимостью управляет bootstrap: чистый HUD скрыт при ?debug=1.
  }

  public setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  /** Скорость в км/ч; значения ниже0.5 не перерисовываем (шум округления). */
  public setSpeedKmh(kmh: number): void {
    const rounded = Math.max(0, Math.round(kmh));
    if (rounded === this.lastKmh) return;
    this.lastKmh = rounded;
    this.speedValue.textContent = String(rounded);
    this.root.classList.toggle('hud-fast', rounded >= 40);
  }

  public setPoleStates(left: string, right: string): void {
    this.applyPole(this.poleLeft, left);
    this.applyPole(this.poleRight, right);
  }

  /** Шкала накопительной педали газа:0..1 → ширина зелёной полоски. */
  public setThrottleLevel(level: number): void {
    const fill = this.root.querySelector('.hud-throttle-fill') as HTMLElement | null;
    if (!fill) return;
    const pct = Math.round(Math.max(0, Math.min(1, level)) * 100);
    if (fill.dataset.pct === String(pct)) return;
    fill.dataset.pct = String(pct);
    fill.style.width = `${pct}%`;
  }

  private applyPole(node: HTMLElement, state: string): void {
    const mapped: CleanPoleState =
      state === 'on_wire'
        ? 'on_wire'
        : state === 'dewired'
          ? 'dewired'
          : state === 'stowed'
            ? 'stowed'
            : state === 'reattaching'
              ? 'moving'
              : 'unknown';
    if (node.dataset.state === mapped) return;
    node.dataset.state = mapped;
    const label =
      mapped === 'on_wire'
        ? 'на проводе'
        : mapped === 'dewired'
          ? 'сошёл!'
          : mapped === 'stowed'
            ? 'убраны'
            : mapped === 'moving'
              ? 'перестановка'
              : '—';
    node.setAttribute('title', label);
  }
}
