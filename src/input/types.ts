import type { DoorCommand } from '@shared/index';

/**
 * Сырой пользовательский ввод в человеческой конвенции:
 * - steer: -1 = влево, +1 = вправо
 * - throttle: правая педаль тяги, [0..1]
 * - brake: левая педаль тормоза, [0..1]
 */
export interface RawPlayerInput {
  readonly steer: number;
  readonly throttle: number;
  readonly brake: number;
  readonly reverseGear: boolean;
  readonly handbrake: boolean;
  readonly doorCommand: DoorCommand;
  readonly reattachPoles: boolean;
  readonly lowerPoles: boolean;
}
