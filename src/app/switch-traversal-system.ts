import type { SwitchTraversalConfig, WireGraph } from '@config/index';
import {
  type EvaluateSwitchTraversalFn,
  type PantographDerailEvent,
  type Quat,
  type SimSnapshot,
  SwitchTraversalEvaluator,
  type SwitchTraversalInput,
  type SwitchTraversalResult,
  type Vec3
} from '@core/index';

export interface SimClock {
  readonly nowS: number;
}

/**
 * Детерминированные часы симуляции в слое app, инкрементируемые фиксированным шагом dt.
 */
export class FixedSimClock implements SimClock {
  private elapsedS = 0;

  public get nowS(): number {
    return this.elapsedS;
  }

  public advance(dtSec: number): void {
    if (Number.isFinite(dtSec) && dtSec > 0) {
      this.elapsedS += dtSec;
    }
  }

  public reset(): void {
    this.elapsedS = 0;
  }
}

export interface NextSwitchMatch {
  readonly switchNodeId: string;
  readonly distanceToSwitchM: number;
}

export interface PantographPositionResolution {
  readonly pantographWorldPos: Vec3;
  readonly usedFallback: boolean;
}

export const DEFAULT_SWITCH_LOOKAHEAD_M = 30;
export const DEFAULT_SWITCH_MAX_LATERAL_M = 6;
export const DEFAULT_FALLBACK_SUSPENSION_HEIGHT_M = 5.7;

/**
 * Вычисляет мировой единичный вектор вперёд (локальная ось -Z) по кватерниону ориентации ТС без Three.js.
 */
export function extractVehicleForwardXZ(rotation: Quat): Vec3 {
  const { x, y, z, w } = rotation;
  const rawX = -2 * (x * z + w * y);
  const rawZ = -(1 - 2 * (x * x + y * y));
  const len = Math.hypot(rawX, rawZ);
  if (len <= 1e-6) {
    return { x: 0, y: 0, z: -1 };
  }
  return { x: rawX / len, y: 0, z: rawZ / len };
}

/**
 * Ищет ближайший узел типа 'switch' строго впереди ТС по вектору vehicleForward:
 * - продольная дистанция: 0 < projM <= maxLookaheadM (игнорирует стрелки позади и дальше lookahead);
 * - поперечный фильтр: |dx * (-fz) + dz * fx| <= maxLateralM (отсекает стрелки на параллельных улицах).
 */
export function findNextSwitch(
  graph: WireGraph,
  vehiclePos: Vec3,
  vehicleForward: Vec3,
  maxLookaheadM = DEFAULT_SWITCH_LOOKAHEAD_M,
  maxLateralM = DEFAULT_SWITCH_MAX_LATERAL_M
): NextSwitchMatch | null {
  const fwdLen = Math.hypot(vehicleForward.x, vehicleForward.z);
  if (fwdLen <= 1e-6 || maxLookaheadM <= 0 || maxLateralM < 0) {
    return null;
  }
  const fx = vehicleForward.x / fwdLen;
  const fz = vehicleForward.z / fwdLen;
  const rx = -fz;
  const rz = fx;

  let bestSwitchId: string | null = null;
  let bestDistanceM = Number.POSITIVE_INFINITY;

  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.type !== 'switch') continue;

    const dx = node.position.x - vehiclePos.x;
    const dz = node.position.z - vehiclePos.z;
    const projM = dx * fx + dz * fz;
    const lateralM = Math.abs(dx * rx + dz * rz);

    if (
      projM > 0 &&
      projM <= maxLookaheadM &&
      lateralM <= maxLateralM &&
      projM < bestDistanceM
    ) {
      bestDistanceM = projM;
      bestSwitchId = node.id;
    }
  }

  if (bestSwitchId === null) {
    return null;
  }

  return {
    switchNodeId: bestSwitchId,
    distanceToSwitchM: bestDistanceM
  };
}

/**
 * Явный адаптер извлечения мировой позиции башмака штанги из SimSnapshot.
 * Учитывает только штанги в реальном контакте с проводом (contactState === 'on_wire').
 * Если обе штанги не в контакте (dewired / stowed / reattaching), возвращает временный fallback
 * (vehiclePos + (0, suspensionHeightM, 0)) с флагом usedFallback = true для отладочной диагностики.
 */
export function extractPantographWorldPos(
  snapshot: SimSnapshot,
  fallbackSuspensionHeightM = DEFAULT_FALLBACK_SUSPENSION_HEIGHT_M
): PantographPositionResolution {
  const left = snapshot.poles[0];
  const right = snapshot.poles[1];
  const leftOnWire = left.contactState === 'on_wire';
  const rightOnWire = right.contactState === 'on_wire';

  if (leftOnWire && rightOnWire) {
    if (snapshot.vehicle.pantographWorldPos) {
      return {
        pantographWorldPos: snapshot.vehicle.pantographWorldPos,
        usedFallback: false
      };
    }
    return {
      pantographWorldPos: {
        x: (left.shoeWorld.x + right.shoeWorld.x) * 0.5,
        y: (left.shoeWorld.y + right.shoeWorld.y) * 0.5,
        z: (left.shoeWorld.z + right.shoeWorld.z) * 0.5
      },
      usedFallback: false
    };
  }
  if (leftOnWire) {
    return { pantographWorldPos: left.shoeWorld, usedFallback: false };
  }
  if (rightOnWire) {
    return { pantographWorldPos: right.shoeWorld, usedFallback: false };
  }

  return {
    pantographWorldPos: {
      x: snapshot.vehicle.position.x,
      y: snapshot.vehicle.position.y + fallbackSuspensionHeightM,
      z: snapshot.vehicle.position.z
    },
    usedFallback: true
  };
}

export interface SwitchTraversalSystemOptions {
  readonly graph: WireGraph;
  readonly config: SwitchTraversalConfig;
  readonly clock: SimClock;
  readonly maxLookaheadM?: number;
  readonly maxLateralM?: number;
  readonly fallbackSuspensionHeightM?: number;
  readonly evaluator?: SwitchTraversalEvaluator;
  /** Опциональная функция оценки (передаётся в SwitchTraversalEvaluator без дублирования cooldownBySwitch). */
  readonly evaluateFn?: EvaluateSwitchTraversalFn;
}

/**
 * Система интеграции оценки прохождения стрелок (слой app, без импорта Three.js).
 * Вызывается один раз на тик симуляции (onStep), является единственным мутатором
 * поля SimSnapshot.switchTraversal и накапливает события pantograph_derail в pendingDerailEvents.
 */
export class SwitchTraversalSystem {
  private readonly graph: WireGraph;
  private readonly config: SwitchTraversalConfig;
  private readonly clock: SimClock;
  private readonly maxLookaheadM: number;
  private readonly maxLateralM: number;
  private readonly fallbackSuspensionHeightM: number;
  private readonly evaluator: SwitchTraversalEvaluator;
  private readonly pendingDerailEvents: PantographDerailEvent[] = [];
  private loggedFallbackOnce = false;

  public constructor(options: SwitchTraversalSystemOptions) {
    this.graph = options.graph;
    this.config = options.config;
    this.clock = options.clock;
    this.maxLookaheadM = options.maxLookaheadM ?? DEFAULT_SWITCH_LOOKAHEAD_M;
    this.maxLateralM = options.maxLateralM ?? DEFAULT_SWITCH_MAX_LATERAL_M;
    this.fallbackSuspensionHeightM =
      options.fallbackSuspensionHeightM ?? DEFAULT_FALLBACK_SUSPENSION_HEIGHT_M;
    this.evaluator = options.evaluator ?? new SwitchTraversalEvaluator(options.evaluateFn);
  }

  /**
   * Единственный мутатор SimSnapshot.switchTraversal в цикле симуляции.
   */
  public step(snapshot: SimSnapshot): SwitchTraversalResult | null {
    const vehicleForward = extractVehicleForwardXZ(snapshot.vehicle.rotation);
    const nextSwitch = findNextSwitch(
      this.graph,
      snapshot.vehicle.position,
      vehicleForward,
      this.maxLookaheadM,
      this.maxLateralM
    );

    const mutableSnapshot = snapshot as { switchTraversal?: SwitchTraversalResult | null };
    if (!nextSwitch) {
      mutableSnapshot.switchTraversal = null;
      return null;
    }

    const { pantographWorldPos, usedFallback } = extractPantographWorldPos(
      snapshot,
      this.fallbackSuspensionHeightM
    );
    if (usedFallback && !this.loggedFallbackOnce) {
      this.loggedFallbackOnce = true;
      console.debug(
        `[SwitchTraversalSystem] diagnostics: использован fallback позиции токоприёмника (нет контакта 'on_wire') для узла ${nextSwitch.switchNodeId}`
      );
    }

    const input: SwitchTraversalInput = {
      switchNodeId: nextSwitch.switchNodeId,
      pantographWorldPos,
      vehicleForward,
      speedMps: snapshot.vehicle.forwardSpeedMps,
      distanceToSwitchM: nextSwitch.distanceToSwitchM,
      nowS: this.clock.nowS
    };

    const result = this.evaluator.evaluate(input, this.config, this.graph, (ev) => {
      this.pendingDerailEvents.push(ev);
    });

    mutableSnapshot.switchTraversal = result;
    return result;
  }

  public getPendingDerailEvents(): readonly PantographDerailEvent[] {
    return this.pendingDerailEvents;
  }

  public drainPendingDerailEvents(): PantographDerailEvent[] {
    if (this.pendingDerailEvents.length === 0) return [];
    const copy = this.pendingDerailEvents.slice();
    this.pendingDerailEvents.length = 0;
    return copy;
  }

  public reset(): void {
    this.evaluator.reset();
    this.pendingDerailEvents.length = 0;
    this.loggedFallbackOnce = false;
  }
}
