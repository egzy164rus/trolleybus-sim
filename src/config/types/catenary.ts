import type { Side, Vec3 } from '@shared/index';

/**
 * Упрощённый конфиг контактной сети для этапов разработки до ШАГА 12 (полигон и тестовый маршрут).
 * Полный граф контактной сети (WireGraph для города) будет отдельным форматом на ШАГЕ 13+.
 */
export type SwitchMode = 'positionPole' | 'currentDraw' | 'manual';

export interface CatenarySegmentConfig {
  readonly id: string;
  /** Начало осевой линии пары проводов (по центру между левым и правым проводом). */
  readonly start: Vec3;
  /** Конец осевой линии пары проводов. */
  readonly end: Vec3;
  /** Расстояние между левым (X-) и правым (X+) проводами, м. */
  readonly wireSpacingM: number;
  /** Амплитуда зигзага провода (0 для прямой без зигзага на ШАГЕ 6), м. */
  readonly zigzagAmplitudeM: number;
  /** Период зигзага по длине пролёта, м. */
  readonly zigzagPeriodM: number;
}

export interface CatenarySwitchConfig {
  readonly id: string;
  /** По умолчанию 'positionPole' (основной геймплейный режим). */
  readonly switchMode: SwitchMode;
  /** Сторона ответвления строго по ходу движения (inputNode -> splitNode): 'left' (X-) или 'right' (X+). */
  readonly branchSide: Side;
  readonly inputNode: Vec3;
  readonly splitNode: Vec3;
  readonly mainBranchEnd: Vec3;
  readonly branchEnd: Vec3;
  readonly wireSpacingM: number;
  /** Максимально допустимая скорость проезда стрелки, км/ч. */
  readonly maxPassSpeedKmh: number;
  /** Боковое смещение штанги/ТС от оси для срабатывания ответвления в режиме 'positionPole', м. */
  readonly lateralSelectThresholdM: number;
  /** Какие провода разветвляются на ветку ('left' | 'right'); по умолчанию оба. */
  readonly branchSides?: readonly Side[];
}

export interface CatenaryConfig {
  readonly id: string;
  readonly nominalWireHeightM: number;
  readonly defaultWireSpacingM: number;
  /** Амплитуда зигзага по умолчанию (м), напр. 0.3 м (ШАГ 7). */
  readonly zigzagAmplitudeM?: number;
  /** Период зигзага по умолчанию (м), напр. 30 м (ШАГ 7). */
  readonly zigzagPeriodM?: number;
  readonly segments: readonly CatenarySegmentConfig[];
  readonly switches: readonly CatenarySwitchConfig[];
}
