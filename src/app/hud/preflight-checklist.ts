import type { SimSnapshot } from '@shared/index';

export interface PreflightCallbacks {
  readonly onToggleMainBreaker: (nextState: boolean) => void;
  readonly onRaisePoles: () => void;
  readonly onCloseDoors: () => void;
  readonly onReleaseHandbrake: () => void;
  readonly onComplete: () => void;
}

export interface PreflightState {
  readonly mainBreakerOn: boolean;
  readonly polesOnWire: boolean;
  readonly doorsClosed: boolean;
  readonly handbrakeReleased: boolean;
  readonly readyConfirmed: boolean;
}

/**
 * Окно «Подготовка к выезду» (Фаза 17.1):
 * - Появляется при старте смены (в депо или на стартовой площадке);
 * - Блокирует педаль газа до выполнения всех 4 шагов и нажатия «Готов к выезду»;
 * - Синхронизируется с физикой (штанги, двери, ручник) и с кнопками внутри окна.
 */
export class PreflightChecklistHud {
  private readonly root: HTMLDivElement;
  private readonly stepEls: Record<'gv' | 'poles' | 'doors' | 'handbrake', HTMLButtonElement>;
  private readonly readyBtn: HTMLButtonElement;
  private readonly statusEl: HTMLDivElement;
  private readonly callbacks: PreflightCallbacks;

  private mainBreakerOn = false;
  private polesOnWire = false;
  private doorsClosed = false;
  private handbrakeReleased = false;
  private readyConfirmed = false;
  private visible = true;

  public constructor(
    callbacks: PreflightCallbacks,
    depotLabel = 'Депо №4 (АМЗ)',
    mountToDom = true
  ) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.setAttribute('data-preflight-panel', 'true');
    Object.assign(this.root.style, {
      position: 'fixed',
      left: '50%',
      top: '64px',
      transform: 'translateX(-50%)',
      zIndex: '48',
      width: 'min(340px, calc(100vw - 24px))',
      padding: '12px 14px',
      borderRadius: '10px',
      background: 'rgba(10, 16, 28, 0.88)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      boxShadow: '0 10px 28px rgba(0, 0, 0, 0.55)',
      backdropFilter: 'blur(8px)',
      color: '#f1f5f9',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '12px',
      pointerEvents: 'auto'
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '6px'
    });

    const title = document.createElement('div');
    title.textContent = 'Подготовка к выезду';
    Object.assign(title.style, {
      fontSize: '13px',
      fontWeight: '700',
      color: '#7dd3fc',
      letterSpacing: '0.02em'
    });

    const badge = document.createElement('div');
    badge.textContent = depotLabel;
    Object.assign(badge.style, {
      fontSize: '10px',
      padding: '2px 6px',
      borderRadius: '4px',
      background: 'rgba(56, 189, 248, 0.16)',
      color: '#bae6fd'
    });

    header.append(title, badge);

    this.statusEl = document.createElement('div');
    this.statusEl.textContent = 'Тяга заблокирована. Выполните шаги 1–4:';
    Object.assign(this.statusEl.style, {
      fontSize: '11px',
      color: '#94a3b8',
      marginBottom: '8px'
    });

    const list = document.createElement('div');
    Object.assign(list.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
      marginBottom: '10px'
    });

    const makeStepBtn = (
      stepKey: 'gv' | 'poles' | 'doors' | 'handbrake',
      num: number,
      label: string,
      hint: string,
      onClick: () => void
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-preflight-step', stepKey);
      Object.assign(btn.style, {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        padding: '7px 10px',
        borderRadius: '7px',
        border: '1px solid rgba(148, 163, 184, 0.25)',
        background: 'rgba(30, 41, 59, 0.72)',
        color: '#e2e8f0',
        fontSize: '11px',
        fontWeight: '600',
        cursor: 'pointer',
        textAlign: 'left',
        transition: 'background 0.15s, border-color 0.15s'
      });

      const leftSpan = document.createElement('span');
      leftSpan.textContent = `${num}. ${label}`;

      const rightSpan = document.createElement('span');
      rightSpan.setAttribute('data-preflight-badge', 'true');
      rightSpan.textContent = hint;
      Object.assign(rightSpan.style, {
        fontSize: '10px',
        color: '#94a3b8',
        fontWeight: '500'
      });

      btn.append(leftSpan, rightSpan);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return btn;
    };

    this.stepEls = {
      gv: makeStepBtn('gv', 1, 'Включить ГВ (600В)', 'Нажать', () => {
        if (!this.mainBreakerOn) {
          this.mainBreakerOn = true;
          this.callbacks.onToggleMainBreaker(true);
          this.refreshStyles();
        }
      }),
      poles: makeStepBtn('poles', 2, 'Поднять штанги', 'P / Нажать', () => {
        if (!this.mainBreakerOn) return;
        this.callbacks.onRaisePoles();
      }),
      doors: makeStepBtn('doors', 3, 'Закрыть двери', 'E / Нажать', () => {
        if (!this.mainBreakerOn || !this.polesOnWire) return;
        this.callbacks.onCloseDoors();
      }),
      handbrake: makeStepBtn('handbrake', 4, 'Отпустить ручник', 'Space / Нажать', () => {
        if (!this.mainBreakerOn || !this.polesOnWire || !this.doorsClosed) return;
        this.callbacks.onReleaseHandbrake();
      })
    };

    list.append(
      this.stepEls.gv,
      this.stepEls.poles,
      this.stepEls.doors,
      this.stepEls.handbrake
    );

    this.readyBtn = document.createElement('button');
    this.readyBtn.type = 'button';
    this.readyBtn.setAttribute('data-preflight-ready', 'true');
    this.readyBtn.textContent = 'Готов к выезду';
    this.readyBtn.disabled = true;
    Object.assign(this.readyBtn.style, {
      width: '100%',
      padding: '8px 12px',
      borderRadius: '7px',
      border: '1px solid rgba(100, 116, 139, 0.35)',
      background: 'rgba(51, 65, 85, 0.5)',
      color: '#64748b',
      fontSize: '12px',
      fontWeight: '700',
      cursor: 'not-allowed',
      transition: 'all 0.15s'
    });
    this.readyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!this.allStepsDone()) return;
      this.readyConfirmed = true;
      this.setVisible(false);
      this.callbacks.onComplete();
    });

    this.root.append(header, this.statusEl, list, this.readyBtn);
    if (mountToDom && typeof document !== 'undefined') {
      document.body.appendChild(this.root);
    }
    this.refreshStyles();
  }

  public allStepsDone(): boolean {
    return (
      this.mainBreakerOn &&
      this.polesOnWire &&
      this.doorsClosed &&
      this.handbrakeReleased
    );
  }

  public isThrottleBlocked(): boolean {
    return !this.readyConfirmed || !this.mainBreakerOn;
  }

  public getState(): PreflightState {
    return {
      mainBreakerOn: this.mainBreakerOn,
      polesOnWire: this.polesOnWire,
      doorsClosed: this.doorsClosed,
      handbrakeReleased: this.handbrakeReleased,
      readyConfirmed: this.readyConfirmed
    };
  }

  public setMainBreaker(on: boolean): void {
    this.mainBreakerOn = on;
    this.refreshStyles();
  }

  public reset(): void {
    this.mainBreakerOn = false;
    this.polesOnWire = false;
    this.doorsClosed = false;
    this.handbrakeReleased = false;
    this.readyConfirmed = false;
    this.setVisible(true);
    this.refreshStyles();
  }

  public completeImmediately(): void {
    this.mainBreakerOn = true;
    this.polesOnWire = true;
    this.doorsClosed = true;
    this.handbrakeReleased = true;
    this.readyConfirmed = true;
    this.setVisible(false);
    this.refreshStyles();
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.root.style.display = visible ? 'block' : 'none';
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public updateFromSnapshot(snapshot: SimSnapshot, handbrakeActive: boolean): void {
    const polesOk =
      snapshot.poles.length >= 2 &&
      snapshot.poles[0]!.contactState === 'on_wire' &&
      snapshot.poles[1]!.contactState === 'on_wire';
    const doorsOk = snapshot.doors.every((d) => d.openRatio < 0.05);
    const handbrakeOk = !handbrakeActive;

    const changed =
      this.polesOnWire !== polesOk ||
      this.doorsClosed !== doorsOk ||
      this.handbrakeReleased !== handbrakeOk;

    this.polesOnWire = polesOk;
    this.doorsClosed = doorsOk;
    this.handbrakeReleased = handbrakeOk;

    if (changed) {
      this.refreshStyles();
    }
  }

  private refreshStyles(): void {
    const applyStep = (
      btn: HTMLButtonElement,
      done: boolean,
      unlocked: boolean,
      idleHint: string
    ) => {
      const badge = btn.querySelector('[data-preflight-badge="true"]') as HTMLElement | null;
      if (done) {
        btn.style.background = 'rgba(22, 101, 52, 0.55)';
        btn.style.borderColor = 'rgba(74, 222, 128, 0.65)';
        btn.style.color = '#dcfce7';
        btn.style.cursor = 'default';
        if (badge) {
          badge.textContent = '✓ Готово';
          badge.style.color = '#4ade80';
        }
      } else if (unlocked) {
        btn.style.background = 'rgba(14, 116, 144, 0.48)';
        btn.style.borderColor = 'rgba(56, 189, 248, 0.8)';
        btn.style.color = '#f8fafc';
        btn.style.cursor = 'pointer';
        if (badge) {
          badge.textContent = idleHint;
          badge.style.color = '#7dd3fc';
        }
      } else {
        btn.style.background = 'rgba(15, 23, 42, 0.5)';
        btn.style.borderColor = 'rgba(100, 116, 139, 0.25)';
        btn.style.color = '#64748b';
        btn.style.cursor = 'not-allowed';
        if (badge) {
          badge.textContent = 'Ожидание';
          badge.style.color = '#64748b';
        }
      }
    };

    applyStep(this.stepEls.gv, this.mainBreakerOn, true, 'Нажать');
    applyStep(this.stepEls.poles, this.polesOnWire, this.mainBreakerOn, 'P / Нажать');
    applyStep(
      this.stepEls.doors,
      this.doorsClosed,
      this.mainBreakerOn && this.polesOnWire,
      'E / Нажать'
    );
    applyStep(
      this.stepEls.handbrake,
      this.handbrakeReleased,
      this.mainBreakerOn && this.polesOnWire && this.doorsClosed,
      'Space / Нажать'
    );

    const allDone = this.allStepsDone();
    this.readyBtn.disabled = !allDone;
    if (allDone) {
      this.readyBtn.style.background = 'linear-gradient(135deg, #0284c7, #16a34a)';
      this.readyBtn.style.borderColor = 'rgba(74, 222, 128, 0.8)';
      this.readyBtn.style.color = '#ffffff';
      this.readyBtn.style.cursor = 'pointer';
      this.statusEl.textContent = 'Все системы готовы! Нажмите «Готов к выезду».';
      this.statusEl.style.color = '#86efac';
    } else {
      this.readyBtn.style.background = 'rgba(51, 65, 85, 0.5)';
      this.readyBtn.style.borderColor = 'rgba(100, 116, 139, 0.35)';
      this.readyBtn.style.color = '#64748b';
      this.readyBtn.style.cursor = 'not-allowed';
      this.statusEl.textContent = 'Тяга заблокирована. Выполните шаги 1–4:';
      this.statusEl.style.color = '#94a3b8';
    }
  }

  public dispose(): void {
    this.root.remove();
  }
}
