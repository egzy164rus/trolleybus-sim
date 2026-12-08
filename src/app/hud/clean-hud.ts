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
  /** Кнопка «Автономный ход»: скрыта, пока конфиг не даёт hasAutonomousMode. */
  private readonly autoBtn: HTMLElement | null;
  /** Шкала заряда виртуального аккумулятора: видна только в автономном ходе. */
  private readonly batteryEl: HTMLElement | null;
  private readonly batteryFill: HTMLElement | null;
  private autoAvailable = false;
  private autoActive = false;
  private lastBatteryPct = -1;
  private autonomousToggleCb: (() => void) | null = null;

  public constructor() {
    this.root = document.getElementById('clean-hud') as HTMLDivElement;
    if (!this.root) throw new Error('CleanHud: нет #clean-hud в index.html');
    this.speedValue = this.root.querySelector('.hud-speed-value') as HTMLElement;
    this.poleLeft = this.root.querySelector('.pole-ind[data-side="left"]') as HTMLElement;
    this.poleRight = this.root.querySelector('.pole-ind[data-side="right"]') as HTMLElement;
    this.autoBtn = this.root.querySelector('#hud-auto-btn');
    this.batteryEl = this.root.querySelector('#hud-battery');
    this.batteryFill = this.root.querySelector('#hud-battery-fill');
    this.autoBtn?.addEventListener('click', () => {
      this.autonomousToggleCb?.();
    });
    // Видимостью управляет bootstrap: чистый HUD скрыт при ?debug=1.
  }

  /**
   * Доступность режима автономного хода (конфиг hasAutonomousMode).
   * Кнопка остаётся скрытой, пока available=false (все текущие модели).
   */
  public setAutonomousAvailable(available: boolean): void {
    this.autoAvailable = available;
    this.syncAutonomousVisibility();
  }

  /** Активен ли автономный ход сейчас (включает ярлык и шкалу заряда). */
  public setAutonomousActive(active: boolean): void {
    if (this.autoActive === active) return;
    this.autoActive = active;
    this.autoBtn?.classList.toggle('active', active);
    this.syncAutonomousVisibility();
  }

  /** Заряд виртуального аккумулятора, % (перерисовка при изменении ≥1%). */
  public setBatteryPct(pct: number): void {
    const rounded = Math.max(0, Math.min(100, Math.round(pct)));
    if (rounded === this.lastBatteryPct) return;
    this.lastBatteryPct = rounded;
    if (this.batteryFill) {
      this.batteryFill.style.width = `${rounded}%`;
      this.batteryFill.classList.toggle('low', rounded <= 20);
    }
    this.batteryEl?.setAttribute('title', `Аккумулятор: ${rounded}%`);
  }

  /** Колбэк нажатия «Автономный ход» (переключение режима в core). */
  public onAutonomousToggle(cb: () => void): void {
    this.autonomousToggleCb = cb;
  }

  private syncAutonomousVisibility(): void {
    if (this.autoBtn) {
      this.autoBtn.style.display = this.autoAvailable ? '' : 'none';
    }
    if (this.batteryEl) {
      // Шкала заряда имеет смысл только в автономном ходе.
      this.batteryEl.style.display = this.autoActive ? '' : 'none';
    }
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
