import type { SimSnapshot } from '@shared/index';

export type TutorialStepId =
  | 'exit_depot'
  | 'first_stop'
  | 'switch_traversal'
  | 'arrival';

export type TutorialTargetControl =
  | 'poles'
  | 'throttle'
  | 'brake'
  | 'wheel'
  | 'doors'
  | 'none';

export interface TutorialStepDescriptor {
  readonly index: number;
  readonly total: number;
  readonly id: TutorialStepId;
  readonly title: string;
  readonly description: string;
  readonly targetControl: TutorialTargetControl;
}

export interface TutorialCallbacks {
  readonly onStartTutorial?: () => void;
  readonly onStopTutorial?: () => void;
  readonly onCompleteTutorial?: () => void;
}

const STEP_META: Record<
  TutorialStepId,
  { readonly index: number; readonly title: string; readonly defaultDesc: string }
> = {
  exit_depot: {
    index: 1,
    title: 'Шаг 1/4: Выезд из депо',
    defaultDesc:
      'Поднимите штанги (кнопка «Штанги» / P) и нажмите Газ (W), чтобы выехать из депо.'
  },
  first_stop: {
    index: 2,
    title: 'Шаг 2/4: Первая остановка',
    defaultDesc:
      'Остановитесь (0 км/ч), откройте двери (E) и посадите пассажиров.'
  },
  switch_traversal: {
    index: 3,
    title: 'Шаг 3/4: Проезд стрелки',
    defaultDesc:
      'На стрелке: Газ (W) — прямо; отпустите Газ (накат) + Руль — на ответвление. Не уроните штанги!'
  },
  arrival: {
    index: 4,
    title: 'Шаг 4/4: Прибытие',
    defaultDesc:
      'Довезите пассажиров до конечной остановки и откройте двери для высадки.'
  }
};

/**
 * Менеджер режима обучения (Фаза 17.2):
 * Независимый сценарий из 4 шагов с полупрозрачными всплывающими облачками
 * и анимированной стрелкой-указателем на нужные элементы интерфейса.
 */
export class TutorialManager {
  private readonly overlayEl: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly descEl: HTMLDivElement;
  private readonly progressEl: HTMLDivElement;
  private readonly finishBtn: HTMLButtonElement;
  private readonly pointerEl: HTMLDivElement;
  private readonly callbacks: TutorialCallbacks;

  private active = false;
  private completed = false;
  private currentStep: TutorialStepId = 'exit_depot';
  private startX = 0;
  private startZ = 0;
  private hasStartPos = false;
  private initialPassengers = 0;
  private stopDwellSec = 0;
  private sawApproachSwitch = false;
  private switchOriginX = 0;
  private switchOriginZ = 0;
  private hasSwitchOrigin = false;
  private currentTarget: TutorialTargetControl = 'poles';
  private highlightedEl: HTMLElement | null = null;

  public constructor(callbacks: TutorialCallbacks = {}, mountToDom = true) {
    this.callbacks = callbacks;

    this.overlayEl = document.createElement('div');
    this.overlayEl.setAttribute('data-tutorial-bubble', 'true');
    Object.assign(this.overlayEl.style, {
      position: 'fixed',
      left: '50%',
      bottom: '124px',
      transform: 'translateX(-50%)',
      zIndex: '46',
      width: 'min(360px, calc(100vw - 24px))',
      padding: '10px 12px',
      borderRadius: '10px',
      background: 'rgba(15, 23, 42, 0.82)',
      border: '1px solid rgba(56, 189, 248, 0.55)',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
      backdropFilter: 'blur(8px)',
      color: '#f8fafc',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      display: 'none',
      pointerEvents: 'auto'
    });

    const topRow = document.createElement('div');
    Object.assign(topRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      marginBottom: '4px'
    });

    this.titleEl = document.createElement('div');
    Object.assign(this.titleEl.style, {
      fontSize: '12px',
      fontWeight: '700',
      color: '#38bdf8'
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-tutorial-close', 'true');
    closeBtn.textContent = '✕';
    closeBtn.title = 'Выйти из обучения';
    Object.assign(closeBtn.style, {
      width: '20px',
      height: '20px',
      borderRadius: '50%',
      border: '1px solid rgba(148,163,184,0.35)',
      background: 'rgba(30,41,59,0.75)',
      color: '#cbd5e1',
      fontSize: '11px',
      lineHeight: '18px',
      cursor: 'pointer',
      padding: '0'
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stop();
    });

    topRow.append(this.titleEl, closeBtn);

    this.descEl = document.createElement('div');
    Object.assign(this.descEl.style, {
      fontSize: '11px',
      lineHeight: '1.4',
      color: '#e2e8f0',
      marginBottom: '8px'
    });

    const bottomRow = document.createElement('div');
    Object.assign(bottomRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px'
    });

    this.progressEl = document.createElement('div');
    Object.assign(this.progressEl.style, {
      display: 'flex',
      gap: '4px',
      flex: '1'
    });

    this.finishBtn = document.createElement('button');
    this.finishBtn.type = 'button';
    this.finishBtn.setAttribute('data-tutorial-finish', 'true');
    this.finishBtn.textContent = 'Завершить';
    Object.assign(this.finishBtn.style, {
      display: 'none',
      padding: '4px 10px',
      borderRadius: '6px',
      border: '1px solid rgba(74, 222, 128, 0.7)',
      background: 'rgba(22, 163, 74, 0.85)',
      color: '#ffffff',
      fontSize: '11px',
      fontWeight: '700',
      cursor: 'pointer'
    });
    this.finishBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stop();
    });

    bottomRow.append(this.progressEl, this.finishBtn);
    this.overlayEl.append(topRow, this.descEl, bottomRow);

    // Стрелка-указатель на элементы HUD/тач-управления
    this.pointerEl = document.createElement('div');
    this.pointerEl.setAttribute('data-tutorial-pointer', 'true');
    this.pointerEl.innerHTML = '⬇';
    Object.assign(this.pointerEl.style, {
      position: 'fixed',
      zIndex: '47',
      fontSize: '20px',
      lineHeight: '1',
      color: '#38bdf8',
      textShadow: '0 2px 10px rgba(56, 189, 248, 0.9)',
      pointerEvents: 'none',
      display: 'none',
      transform: 'translate(-50%, -100%)'
    });

    if (mountToDom && typeof document !== 'undefined') {
      document.body.append(this.overlayEl, this.pointerEl);
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public isCompleted(): boolean {
    return this.completed;
  }

  public getCurrentStep(): TutorialStepDescriptor {
    const meta = STEP_META[this.currentStep];
    return {
      index: meta.index,
      total: 4,
      id: this.currentStep,
      title: meta.title,
      description: this.descEl.textContent || meta.defaultDesc,
      targetControl: this.currentTarget
    };
  }

  public start(): void {
    this.active = true;
    this.completed = false;
    this.currentStep = 'exit_depot';
    this.hasStartPos = false;
    this.stopDwellSec = 0;
    this.sawApproachSwitch = false;
    this.hasSwitchOrigin = false;
    this.currentTarget = 'poles';
    this.overlayEl.style.display = 'block';
    this.finishBtn.style.display = 'none';
    this.callbacks.onStartTutorial?.();
    this.renderBubble(STEP_META.exit_depot.title, STEP_META.exit_depot.defaultDesc);
  }

  public stop(): void {
    if (!this.active) return;
    this.active = false;
    this.overlayEl.style.display = 'none';
    this.pointerEl.style.display = 'none';
    this.clearHighlight();
    this.callbacks.onStopTutorial?.();
  }

  public toggle(): boolean {
    if (this.active) {
      this.stop();
    } else {
      this.start();
    }
    return this.active;
  }

  public update(snapshot: SimSnapshot, dtSec: number): void {
    if (!this.active) return;

    const pos = snapshot.vehicle.position;
    if (!this.hasStartPos) {
      this.startX = pos.x;
      this.startZ = pos.z;
      this.hasStartPos = true;
      this.initialPassengers = snapshot.stopState.passengersOnBoard;
    }

    const polesOnWire =
      snapshot.poles.length >= 2 &&
      snapshot.poles[0]!.contactState === 'on_wire' &&
      snapshot.poles[1]!.contactState === 'on_wire';
    const speedAbs = Math.abs(snapshot.vehicle.forwardSpeedMps);
    const doorsOpen = snapshot.doors.some((d) => d.openRatio > 0.65);

    if (this.currentStep === 'exit_depot') {
      const dist = Math.hypot(pos.x - this.startX, pos.z - this.startZ);
      if (!polesOnWire) {
        this.currentTarget = 'poles';
        this.renderBubble(
          STEP_META.exit_depot.title,
          'Сначала поднимите штанги на контактную сеть (кнопка «Штанги» / клавиша P).'
        );
      } else if (dist < 28) {
        this.currentTarget = 'throttle';
        this.renderBubble(
          STEP_META.exit_depot.title,
          `Отлично! Нажмите Газ (W) и выезжайте из депо (${Math.round(dist)}/28 м).`
        );
      } else {
        this.currentStep = 'first_stop';
        this.stopDwellSec = 0;
        this.initialPassengers = snapshot.stopState.passengersOnBoard;
        this.currentTarget = 'brake';
        this.renderBubble(STEP_META.first_stop.title, STEP_META.first_stop.defaultDesc);
      }
    } else if (this.currentStep === 'first_stop') {
      if (speedAbs >= 0.35) {
        this.stopDwellSec = 0;
        this.currentTarget = 'brake';
        this.renderBubble(
          STEP_META.first_stop.title,
          'Подъезжайте к остановке и полностью остановитесь (нажмите Тормоз / S).'
        );
      } else if (!doorsOpen) {
        this.currentTarget = 'doors';
        this.renderBubble(
          STEP_META.first_stop.title,
          'Скорость 0! Откройте двери (E / кнопка «Двери»), чтобы впустить пассажиров.'
        );
      } else {
        this.stopDwellSec += dtSec;
        this.currentTarget = 'doors';
        const boarded =
          snapshot.stopState.passengersOnBoard > this.initialPassengers ||
          this.stopDwellSec >= 1.5;
        if (boarded) {
          this.currentStep = 'switch_traversal';
          this.sawApproachSwitch = false;
          this.hasSwitchOrigin = false;
          this.currentTarget = 'throttle';
          this.renderBubble(
            STEP_META.switch_traversal.title,
            STEP_META.switch_traversal.defaultDesc
          );
        } else {
          this.renderBubble(
            STEP_META.first_stop.title,
            'Идёт посадка пассажиров... Подождите 1 секунду.'
          );
        }
      }
    } else if (this.currentStep === 'switch_traversal') {
      const hasDewire = !polesOnWire;
      if (hasDewire) {
        this.currentTarget = 'poles';
        this.renderBubble(
          STEP_META.switch_traversal.title,
          'Сход штанг! Остановитесь и нажмите «Штанги» (P), чтобы вернуть их на провода.'
        );
      } else {
        const inApproach = snapshot.switches.some((s) => s.inApproachZone);
        if (inApproach) {
          this.sawApproachSwitch = true;
          this.currentTarget = 'wheel';
          this.renderBubble(
            STEP_META.switch_traversal.title,
            'Стрелка рядом! Удерживайте Газ (прямо) или отпустите Газ + поверните Руль (на ветку).'
          );
        } else {
          this.currentTarget = 'throttle';
        }

        const switchPassedOk = snapshot.events.some(
          (ev) => ev.type === 'switch_passed' && ev.success
        );
        if (!this.hasSwitchOrigin) {
          this.switchOriginX = pos.x;
          this.switchOriginZ = pos.z;
          this.hasSwitchOrigin = true;
        }
        const distSinceSwitchStep = Math.hypot(
          pos.x - this.switchOriginX,
          pos.z - this.switchOriginZ
        );

        const passedApproach =
          this.sawApproachSwitch && !inApproach && polesOnWire;

        if (switchPassedOk || passedApproach || (distSinceSwitchStep >= 45 && polesOnWire)) {
          this.currentStep = 'arrival';
          this.switchOriginX = pos.x;
          this.switchOriginZ = pos.z;
          this.currentTarget = 'throttle';
          this.renderBubble(STEP_META.arrival.title, STEP_META.arrival.defaultDesc);
        }
      }
    } else if (this.currentStep === 'arrival') {
      const distAfterSwitch = Math.hypot(
        pos.x - this.switchOriginX,
        pos.z - this.switchOriginZ
      );
      const arrivedAtTerminal =
        snapshot.route.status === 'completed' ||
        (distAfterSwitch >= 35 && speedAbs < 0.4 && doorsOpen);

      if (arrivedAtTerminal && !this.completed) {
        this.completed = true;
        this.currentTarget = 'none';
        this.finishBtn.style.display = 'inline-block';
        this.renderBubble(
          'Обучение завершено!',
          'Пассажиры доставлены! Вы освоили выезд, посадку, стрелки и прибытие.'
        );
        this.callbacks.onCompleteTutorial?.();
      } else if (!this.completed) {
        this.currentTarget = speedAbs < 0.4 ? 'doors' : 'throttle';
      }
    }

    this.updatePointerPosition();
  }

  private renderBubble(title: string, desc: string): void {
    this.titleEl.textContent = title;
    this.descEl.textContent = desc;

    const stepNum = this.completed ? 4 : STEP_META[this.currentStep].index;
    this.progressEl.innerHTML = '';
    for (let i = 1; i <= 4; i++) {
      const seg = document.createElement('div');
      Object.assign(seg.style, {
        height: '4px',
        flex: '1',
        borderRadius: '2px',
        background:
          i <= stepNum ? '#38bdf8' : 'rgba(148, 163, 184, 0.28)'
      });
      this.progressEl.appendChild(seg);
    }
  }

  private clearHighlight(): void {
    if (this.highlightedEl) {
      this.highlightedEl.style.outline = '';
      this.highlightedEl.style.outlineOffset = '';
      this.highlightedEl = null;
    }
  }

  private updatePointerPosition(): void {
    if (typeof document === 'undefined' || this.currentTarget === 'none') {
      this.pointerEl.style.display = 'none';
      this.clearHighlight();
      return;
    }

    const selectorMap: Record<Exclude<TutorialTargetControl, 'none'>, string[]> = {
      poles: ['[data-touch-control="poles"]', '[data-hud-control="poles"]'],
      throttle: ['[data-touch-control="throttle"]'],
      brake: ['[data-touch-control="brake"]'],
      wheel: ['[data-touch-control="wheel"]'],
      doors: ['[data-touch-control="doors"]', '[data-hud-control="doors"]']
    };

    const selectors = selectorMap[this.currentTarget];
    let targetEl: HTMLElement | null = null;
    for (const sel of selectors) {
      const found = document.querySelector(sel) as HTMLElement | null;
      if (found && found.offsetParent !== null) {
        targetEl = found;
        break;
      }
    }

    if (!targetEl) {
      this.pointerEl.style.display = 'none';
      this.clearHighlight();
      return;
    }

    if (this.highlightedEl !== targetEl) {
      this.clearHighlight();
      this.highlightedEl = targetEl;
      targetEl.style.outline = '2px solid #38bdf8';
      targetEl.style.outlineOffset = '2px';
    }

    const rect = targetEl.getBoundingClientRect();
    const cx = rect.left + rect.width * 0.5;
    const isNearTop = rect.top < 60;
    this.pointerEl.innerHTML = isNearTop ? '⬆' : '⬇';
    this.pointerEl.style.left = `${Math.round(cx)}px`;
    this.pointerEl.style.top = isNearTop
      ? `${Math.round(rect.bottom + 24)}px`
      : `${Math.round(rect.top - 6)}px`;
    this.pointerEl.style.display = 'block';
  }

  public dispose(): void {
    this.clearHighlight();
    this.overlayEl.remove();
    this.pointerEl.remove();
  }
}
