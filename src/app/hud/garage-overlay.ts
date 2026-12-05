import type {
  ShiftEconomySnapshot,
  UpgradeId,
  WearComponent,
  WearStateSnapshot
} from '@core/index';

export interface GarageCatalogItem {
  readonly id: UpgradeId;
  readonly title: string;
  readonly description: string;
  readonly priceRub: number;
}

export const GARAGE_UPGRADES: readonly GarageCatalogItem[] = [
  {
    id: 'poleInserts',
    title: 'Штанговые вставки',
    description: 'Углеграфитовые вставки: снижают шанс схода на стрелках и обновляют токосъемник.',
    priceRub: 40
  },
  {
    id: 'powerSteering',
    title: 'Гидроусилитель',
    description: 'Увеличивает скорость поворота и возврата руля в центр.',
    priceRub: 60
  },
  {
    id: 'soundproofing',
    title: 'Шумоизоляция',
    description: 'Приглушает гул подшипников и скрип тормозов в салоне и кабине.',
    priceRub: 50
  }
];

export const REPAIR_PRICES_RUB: Readonly<Record<Exclude<WearComponent, 'poleInserts'>, number>> = {
  bearings: 35,
  brakePads: 25
};

export interface GarageCallbacks {
  readonly onBuyUpgrade: (id: UpgradeId, priceRub: number) => boolean;
  readonly onRepair: (component: Exclude<WearComponent, 'poleInserts'>, priceRub: number) => boolean;
  readonly onClose?: () => void;
}

/**
 * Экран «Гараж» (Фаза 18.3):
 * магазин улучшений (Штанговые вставки, Гидроусилитель, Шумоизоляция) и ТО узлов за заработанные рубли.
 */
export class GarageOverlay {
  private readonly root: HTMLDivElement;
  private readonly balanceEl: HTMLDivElement;
  private readonly wearInfoEl: HTMLDivElement;
  private readonly upgradeBtns = new Map<UpgradeId, HTMLButtonElement>();
  private readonly repairBtns = new Map<Exclude<WearComponent, 'poleInserts'>, HTMLButtonElement>();
  private readonly callbacks: GarageCallbacks;
  private visible = false;

  private lastBalanceRub = 0;
  private lastWear: WearStateSnapshot | null = null;

  public constructor(callbacks: GarageCallbacks, mountToDom = true) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.setAttribute('data-garage-panel', 'true');
    Object.assign(this.root.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '1015',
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
      padding: '18px 20px',
      maxWidth: '460px',
      width: '100%',
      maxHeight: '90vh',
      overflowY: 'auto',
      boxShadow: '0 24px 48px rgba(0, 0, 0, 0.6)'
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '10px'
    });

    const title = document.createElement('div');
    title.textContent = 'Гараж и улучшения';
    Object.assign(title.style, {
      fontSize: '16px',
      fontWeight: '800',
      color: '#38bdf8'
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-garage-close', 'true');
    closeBtn.textContent = 'Закрыть';
    Object.assign(closeBtn.style, {
      padding: '4px 10px',
      borderRadius: '6px',
      border: '1px solid rgba(148, 163, 184, 0.35)',
      background: 'rgba(30, 41, 59, 0.8)',
      color: '#e2e8f0',
      fontSize: '11px',
      fontWeight: '600',
      cursor: 'pointer'
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hide();
      this.callbacks.onClose?.();
    });

    header.append(title, closeBtn);

    this.balanceEl = document.createElement('div');
    this.balanceEl.setAttribute('data-garage-balance', 'true');
    Object.assign(this.balanceEl.style, {
      fontSize: '14px',
      fontWeight: '700',
      color: '#4ade80',
      marginBottom: '10px'
    });

    this.wearInfoEl = document.createElement('div');
    Object.assign(this.wearInfoEl.style, {
      background: 'rgba(30, 41, 59, 0.65)',
      borderRadius: '8px',
      padding: '8px 10px',
      fontSize: '11px',
      lineHeight: '1.6',
      color: '#cbd5e1',
      marginBottom: '12px',
      whiteSpace: 'pre-line'
    });

    const upgradesTitle = document.createElement('div');
    upgradesTitle.textContent = 'Улучшения троллейбуса';
    Object.assign(upgradesTitle.style, {
      fontSize: '12px',
      fontWeight: '700',
      color: '#94a3b8',
      marginBottom: '6px',
      textTransform: 'uppercase',
      letterSpacing: '0.04em'
    });

    const upgradesList = document.createElement('div');
    Object.assign(upgradesList.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      marginBottom: '12px'
    });

    for (const item of GARAGE_UPGRADES) {
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        padding: '9px 10px',
        borderRadius: '8px',
        background: 'rgba(30, 41, 59, 0.72)',
        border: '1px solid rgba(148, 163, 184, 0.2)'
      });

      const info = document.createElement('div');
      info.style.flex = '1';

      const nameEl = document.createElement('div');
      nameEl.textContent = item.title;
      Object.assign(nameEl.style, {
        fontSize: '13px',
        fontWeight: '700',
        color: '#f8fafc'
      });

      const descEl = document.createElement('div');
      descEl.textContent = item.description;
      Object.assign(descEl.style, {
        fontSize: '11px',
        color: '#94a3b8',
        marginTop: '2px'
      });

      info.append(nameEl, descEl);

      const buyBtn = document.createElement('button');
      buyBtn.type = 'button';
      buyBtn.setAttribute('data-garage-buy', item.id);
      buyBtn.textContent = `${item.priceRub} ₽`;
      Object.assign(buyBtn.style, {
        minWidth: '88px',
        padding: '7px 10px',
        borderRadius: '7px',
        border: 'none',
        background: '#0284c7',
        color: '#ffffff',
        fontSize: '12px',
        fontWeight: '700',
        cursor: 'pointer'
      });
      buyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onBuyUpgrade(item.id, item.priceRub);
      });

      this.upgradeBtns.set(item.id, buyBtn);
      row.append(info, buyBtn);
      upgradesList.appendChild(row);
    }

    const repairTitle = document.createElement('div');
    repairTitle.textContent = 'Техобслуживание (сброс износа)';
    Object.assign(repairTitle.style, {
      fontSize: '12px',
      fontWeight: '700',
      color: '#94a3b8',
      marginBottom: '6px',
      textTransform: 'uppercase',
      letterSpacing: '0.04em'
    });

    const repairRow = document.createElement('div');
    Object.assign(repairRow.style, {
      display: 'flex',
      gap: '8px'
    });

    const makeRepairBtn = (
      comp: Exclude<WearComponent, 'poleInserts'>,
      label: string,
      price: number
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-garage-repair', comp);
      btn.textContent = `${label} (${price} ₽)`;
      Object.assign(btn.style, {
        flex: '1',
        padding: '8px 10px',
        borderRadius: '7px',
        border: '1px solid rgba(56, 189, 248, 0.35)',
        background: 'rgba(30, 41, 59, 0.85)',
        color: '#e2e8f0',
        fontSize: '11px',
        fontWeight: '700',
        cursor: 'pointer'
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.callbacks.onRepair(comp, price);
      });
      return btn;
    };

    const repBearings = makeRepairBtn('bearings', 'Подшипники', REPAIR_PRICES_RUB.bearings);
    const repBrakes = makeRepairBtn('brakePads', 'Колодки', REPAIR_PRICES_RUB.brakePads);
    this.repairBtns.set('bearings', repBearings);
    this.repairBtns.set('brakePads', repBrakes);
    repairRow.append(repBearings, repBrakes);

    card.append(
      header,
      this.balanceEl,
      this.wearInfoEl,
      upgradesTitle,
      upgradesList,
      repairTitle,
      repairRow
    );
    this.root.appendChild(card);

    if (mountToDom && typeof document !== 'undefined') {
      document.body.appendChild(this.root);
    }
  }

  public sync(economy: ShiftEconomySnapshot, wear: WearStateSnapshot): void {
    this.lastBalanceRub = economy.availableTotalRub;
    this.lastWear = wear;

    this.balanceEl.textContent = `Доступный баланс: ${this.lastBalanceRub.toFixed(1)} ₽`;
    this.wearInfoEl.textContent =
      `Износ подшипников: ${Math.round(wear.bearingsWearPct)}% | ` +
      `Тормозные колодки: ${Math.round(wear.brakePadsWearPct)}%\n` +
      `Штанговые вставки (износ): ${Math.round(wear.poleInsertsWearPct)}%`;

    for (const item of GARAGE_UPGRADES) {
      const btn = this.upgradeBtns.get(item.id);
      if (!btn) continue;
      const owned = wear.upgrades[item.id];
      if (owned) {
        btn.textContent = 'Куплено ✓';
        btn.disabled = true;
        btn.style.background = 'rgba(22, 163, 74, 0.55)';
        btn.style.color = '#dcfce7';
        btn.style.cursor = 'default';
      } else if (this.lastBalanceRub >= item.priceRub) {
        btn.textContent = `Купить (${item.priceRub} ₽)`;
        btn.disabled = false;
        btn.style.background = '#0284c7';
        btn.style.color = '#ffffff';
        btn.style.cursor = 'pointer';
      } else {
        btn.textContent = `${item.priceRub} ₽`;
        btn.disabled = true;
        btn.style.background = 'rgba(51, 65, 85, 0.6)';
        btn.style.color = '#94a3b8';
        btn.style.cursor = 'not-allowed';
      }
    }

    for (const [comp, price] of Object.entries(REPAIR_PRICES_RUB) as Array<
      [Exclude<WearComponent, 'poleInserts'>, number]
    >) {
      const btn = this.repairBtns.get(comp);
      if (!btn) continue;
      const wearVal =
        comp === 'bearings' ? wear.bearingsWearPct : wear.brakePadsWearPct;
      const needsRepair = wearVal >= 1;
      const canAfford = this.lastBalanceRub >= price;
      btn.disabled = !needsRepair || !canAfford;
      btn.style.opacity = btn.disabled ? '0.5' : '1';
      btn.style.cursor = btn.disabled ? 'not-allowed' : 'pointer';
    }
  }

  public show(economy?: ShiftEconomySnapshot, wear?: WearStateSnapshot): void {
    this.visible = true;
    if (economy && wear) {
      this.sync(economy, wear);
    }
    this.root.style.display = 'flex';
  }

  public hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public toggle(economy: ShiftEconomySnapshot, wear: WearStateSnapshot): boolean {
    if (this.visible) {
      this.hide();
    } else {
      this.show(economy, wear);
    }
    return this.visible;
  }

  public dispose(): void {
    this.root.remove();
  }
}
