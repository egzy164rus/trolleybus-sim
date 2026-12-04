/**
 * Базовые математические типы в правой системе координат Three.js:
 * - X+ = вправо (по ходу движения)
 * - Y+ = вверх (Y = 0 на уровне дороги)
 * - Z- = вперёд (при yaw = 0 — Север), Z+ = назад (Юг)
 */

export interface Vec2XZ {
  readonly x: number;
  readonly z: number;
}

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/**
 * Сторона строго по ходу движения ТС:
 * - 'left'  => локальный X < 0
 * - 'right' => локальный X > 0
 */
export type Side = 'left' | 'right';

/**
 * Ось шасси относительно локального (0, 0, 0) = CoM_XZ:
 * - 'front' => локальный Z < 0
 * - 'rear'  => локальный Z > 0
 */
export type AxleType = 'front' | 'rear';
