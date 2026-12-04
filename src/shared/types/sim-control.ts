/**
 * Команда управления, поступающая в simulation core из слоя input.
 * Все оси уже приведены к математической конвенции core:
 * - steerNorm > 0  => поворот руля/колёс ВЛЕВО (+Δyaw, против часовой стрелки сверху)
 * - steerNorm < 0  => поворот руля/колёс ВПРАВО (-Δyaw, по часовой стрелке сверху)
 * - throttle       => правая педаль (тяга), [0..1]
 * - brake          => левая педаль (рабочий тормоз), [0..1]
 */
export type DoorCommand = 'none' | 'open' | 'close' | 'toggle';

export interface SimControlCommand {
  readonly throttle: number;
  readonly brake: number;
  /** Нормализованный угол руля в системе core: [-1..+1], где +1 = ВЛЕВО, -1 = ВПРАВО. */
  readonly steerNorm: number;
  readonly reverseGear: boolean;
  readonly handbrake: boolean;
  readonly doorCommand: DoorCommand;
  /** Запрос на постановку сошедших/сложенных штанг на контактный провод. */
  readonly reattachPoles: boolean;
  /** Запрос на складывание штанг (для штатного заднего хода или отключения от КС). */
  readonly lowerPoles: boolean;
}
