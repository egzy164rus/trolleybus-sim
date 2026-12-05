import type { ShiftEconomySnapshot } from '@core/index';

export interface ShiftSummaryCallbacks {
  readonly onOpenGarage: () => void;
  readonly onStartNewShift: () => void;
}

/**
 * Итоговый экран завершения смены (Фаза 18.2):
 * показывает формулу баланса (пассажиры × 5 ₽, штрафы, энергия × 0.5 ₽)
 * и переводит в гараж или на новую смену в депо.
 */
export class ShiftSummaryOverlay {
  private readonly root: HTMLDivElement;
  private readonly detailsEl: HTMLDivElement;
  private readonly totalEl: HTMLDivElement;
  private readonly walletEl: HTMLDivElement;
  private visible = false;

  public constructor(callbacks: ShiftSummaryCallbacks, mountToDom = true) {
    this.root = document.createElement('div');
    this.root.setAttribute('data-shift-summary', 'true');
    Object.assign(this.root.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '1010',
      display: 'none',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'rgba(2, 6, 23, 0.84)',
      backdropFilter: 'blur(6px)',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      color: '#f8fafc',
      padding: '16px'
    });

    const card = document.createElement('div');
    Object.assign(card.style, {
      background: 'rgba(15, 23, 42, 0.96)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      borderRadius: '14px',
      padding: '20px 22px',
      maxWidth: '400px',
      width: '100%',
      boxShadow: '0 22px 44px rgba(0, 0, 0, 0.58)'
    });

    const title = document.createElement('div');
    title.textContent = 'Итоги смены';
    Object.assign(title.style, {
      fontSize: '18px',
      fontWeight: '800',
      color: '#38bdf8',
      marginBottom: '12px',
      textAlign: 'center'
    });

    this.detailsEl = document.createElement('div');
    Object.assign(this.detailsEl.style, {
      background: 'rgba(30, 41, 59, 0.68)',
      borderRadius: '10px',
      padding: '12px 14px',
      fontSize: '13px',
      lineHeight: '1.75',
      whiteSpace: 'pre-line',
      marginBottom: '12px'
    });

    this.totalEl = document.createElement('div');
    Object.assign(this.totalEl.style, {
      fontSize: '22px',
      fontWeight: '800',
      textAlign: 'center',
      marginBottom: '4px'
    });

    this.walletEl = document.createElement('div');
    Object.assign(this.walletEl.style, {
      fontSize: '12px',
      color: '#cbd5e1',
      textAlign: 'center',
      marginBottom: '16px'
    });

    const actions = document.createElement('div');
    Object.assign(actions.style, {
      display: 'flex',
      gap: '8px'
    });

    const garageBtn = document.createElement('button');
    garageBtn.type = 'button';
    garageBtn.setAttribute('data-shift-action', 'garage');
    garageBtn.textContent = 'Открыть Гараж';
    Object.assign(garageBtn.style, {
      flex: '1',
      padding: '10px 12px',
      borderRadius: '8px',
      border: '1px solid rgba(56, 189, 248, 0.55)',
      background: 'rgba(14, 116, 144, 0.72)',
      color: '#ffffff',
      fontSize: '13px',
      fontWeight: '700',
      cursor: 'pointer'
    });
    garageBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
      callbacks.onOpenGarage();
    });

    const nextShiftBtn = document.createElement('button');
    nextShiftBtn.type = 'button';
    nextShiftBtn.setAttribute('data-shift-action', 'new-shift');
    nextShiftBtn.textContent = 'Новая смена';
    Object.assign(nextShiftBtn.style, {
      flex: '1',
      padding: '10px 12px',
      borderRadius: '8px',
      border: 'none',
      background: '#16a34a',
      color: '#ffffff',
      fontSize: '13px',
      fontWeight: '700',
      cursor: 'pointer'
    });
    nextShiftBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
      callbacks.onStartNewShift();
    });

    actions.append(garageBtn, nextShiftBtn);
    card.append(title, this.detailsEl, this.totalEl, this.walletEl, actions);
    this.root.appendChild(card);

    if (mountToDom && typeof document !== 'undefined') {
      document.body.appendChild(this.root);
    }
  }

  public show(snapshot: ShiftEconomySnapshot): void {
    this.visible = true;
    this.detailsEl.textContent =
      `Пассажиров перевезено: ${snapshot.passengersServed} × 5 ₽ = +${snapshot.passengerRevenueRub.toFixed(0)} ₽\n` +
      `Штрафы (сходы: ${snapshot.dewireFinesCount}, двери: ${snapshot.doorFinesCount}, проезды: ${snapshot.stopMissedFinesCount}): -${snapshot.finesRub.toFixed(0)} ₽\n` +
      `Расход энергии: ${snapshot.energyConsumedKwh.toFixed(2)} кВт·ч × 0.5 ₽ = -${snapshot.energyCostRub.toFixed(2)} ₽`;

    const netSign = snapshot.netShiftEarningsRub >= 0 ? '+' : '';
    this.totalEl.textContent = `Итог смены: ${netSign}${snapshot.netShiftEarningsRub.toFixed(1)} ₽`;
    this.totalEl.style.color =
      snapshot.netShiftEarningsRub >= 0 ? '#4ade80' : '#f87171';
    this.walletEl.textContent = `Баланс в кассе: ${snapshot.walletBalanceRub.toFixed(1)} ₽`;

    this.root.style.display = 'flex';
  }

  public hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public dispose(): void {
    this.root.remove();
  }
}
