import type { SwitchTraversalConfig, WireEdge, WireGraph, WireNode } from '@config/index';
import type {
  PantographDerailEvent,
  SwitchTraversalDiagnostics,
  SwitchTraversalResult,
  Vec3
} from '@shared/index';

export type { SwitchTraversalConfig } from '@config/index';
export type {
  PantographDerailEvent,
  SwitchTraversalDiagnostics,
  SwitchTraversalReason,
  SwitchTraversalResult,
  SwitchTraversalStatus
} from '@shared/index';

/**
 * Входные данные для расчёта прохождения стрелки в simulation core.
 * Не зависит от Three.js — использует только мировые векторы Vec3 из @shared.
 */
export interface SwitchTraversalInput {
  /** Идентификатор узла типа 'switch' в WireGraph. */
  readonly switchNodeId: string;
  /** Мировые координаты башмака/токоприёмника (X, Y, Z). */
  readonly pantographWorldPos: Vec3;
  /**
   * Единичный вектор направления движения ТС в мировой СК (X, Y, Z).
   * Используется только для диагностики и как фолбэк при отсутствии входящего ребра в графе;
   * для классификации ветки и локального смещения всегда берётся касательная F из графа.
   */
  readonly vehicleForward: Vec3;
  /** Текущая продольная скорость ТС, м/с. */
  readonly speedMps: number;
  /**
   * Знаковая продольная дистанция до узла стрелки вдоль F, м:
   * - distanceToSwitchM > 0 — до узла (подъезд к стрелке);
   * - distanceToSwitchM < 0 — после прохождения узла.
   * Блокировка (status: 'locked') активна только при switchConfig.mode === 'currentDraw'
   * и 0 <= distanceToSwitchM <= lockDistanceM; при mode === 'manual', distanceToSwitchM < 0
   * или distanceToSwitchM > lockDistanceM блокировка не применяется.
   */
  readonly distanceToSwitchM: number;
  /** Текущее детерминированное время симуляции в секундах (для учёта derailCooldownS). */
  readonly nowS: number;
}

export interface SwitchTraversalEvalOptions {
  /**
   * Изолированный реестр времени последнего pantograph_derail по switchNodeId (в секундах симуляции).
   * Если не передан, используется внутренний реестр модуля (для сброса в тестах — resetSwitchDerailCooldowns).
   */
  readonly cooldownBySwitch?: Map<string, number>;
  /** Колбэк публикации события pantograph_derail (вызывается только при status === 'derail' и истечении кулдауна). */
  readonly onEvent?: (event: PantographDerailEvent) => void;
}

export type EvaluateSwitchTraversalFn = (
  input: SwitchTraversalInput,
  config: SwitchTraversalConfig,
  graph: WireGraph,
  options?: SwitchTraversalEvalOptions
) => SwitchTraversalResult;

const moduleCooldownBySwitch = new Map<string, number>();

export function resetSwitchDerailCooldowns(): void {
  moduleCooldownBySwitch.clear();
}

function findNode(graph: WireGraph, id: string): WireNode | undefined {
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i]!;
    if (node.id === id) return node;
  }
  return undefined;
}

function findEdge(graph: WireGraph, id: string): WireEdge | undefined {
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    if (edge.id === id) return edge;
  }
  return undefined;
}

function maybeEmitDerailEvent(
  input: SwitchTraversalInput,
  config: SwitchTraversalConfig,
  result: Extract<SwitchTraversalResult, { readonly status: 'derail' }>,
  options?: SwitchTraversalEvalOptions
): void {
  const onEvent = options?.onEvent;
  if (!onEvent) return;

  const cooldownMap = options.cooldownBySwitch ?? moduleCooldownBySwitch;
  const prevTimeS = cooldownMap.get(input.switchNodeId);
  if (prevTimeS !== undefined && input.nowS - prevTimeS < config.derailCooldownS) {
    return;
  }

  cooldownMap.set(input.switchNodeId, input.nowS);
  onEvent({
    type: 'pantograph_derail',
    simTimeSec: input.nowS,
    switchNodeId: input.switchNodeId,
    selectedEdgeId: result.selectedEdgeId,
    reason: result.reason
  });
}

/**
 * Оценивает прохождение стрелочного узла контактной сети без мутации входных данных.
 *
 * Антизеркальная локальная система координат стрелочного узла
 * (правосторонняя мировая СК: север = −Z, восток = +X, вверх = +Y):
 *
 * 1. Касательная входящего ребра в точке switch (строго ПО ХОДУ движения К узлу switch):
 *      prevPt = incomingEdge.controlPoints?.at(-1) ?? incomingFromNode.position
 *      rawF   = (switchNode.position.x - prevPt.x, switchNode.position.z - prevPt.z)
 *      F      = normalizeXZ(rawF)
 *    (Всегда из геометрии графа, чтобы совпадать с validate-wire-graph.ts;
 *     при отсутствии входящего ребра — фолбэк на нормализованный XZ vehicleForward.)
 *
 * 2. Единичный правый ортогональный вектор на плоскости XZ:
 *      R = (-F.z, F.x)
 *
 * 3. Локальное поперечное смещение токоприёмника относительно узла switch
 *    (dot по плоскости XZ, координата Y игнорируется):
 *      localX = dotXZ(pantographWorldPos - switchNode.position, R)
 *             = (pantographWorldPos.x - switchNode.position.x) * R.x
 *             + (pantographWorldPos.z - switchNode.position.z) * R.z
 *
 * 4. Выбор ребра (только знак направления ветвления branchSign = Math.sign(dotXZ(vBranch, R))):
 *    - если оба ребра заданы: при |localX| <= config.branchSelectThresholdM → mainEdgeId;
 *      иначе при branchSign !== 0 && localX * branchSign > 0 → branchEdgeId; иначе → mainEdgeId;
 *    - если mainEdge отсутствует → branchEdgeId; если branchEdge отсутствует → mainEdgeId;
 *    - допуск проверяется к абсолютному смещению: |localX| > config.lateralToleranceM → derail / out_of_tolerance.
 */
export function evaluateSwitchTraversal(
  input: SwitchTraversalInput,
  config: SwitchTraversalConfig,
  graph: WireGraph,
  options?: SwitchTraversalEvalOptions
): SwitchTraversalResult {
  const switchNode = findNode(graph, input.switchNodeId);
  if (!switchNode || switchNode.type !== 'switch' || !switchNode.switchConfig) {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId: null,
      reason: 'no_edge'
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  const swCfg = switchNode.switchConfig;
  const mainEdge = findEdge(graph, swCfg.mainEdgeId);
  const branchEdge = findEdge(graph, swCfg.branchEdgeId);
  if (!mainEdge && !branchEdge) {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId: null,
      reason: 'no_edge'
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  // 1. Вычисляем F (касательная входящего ребра в точке switch) и R = (-F.z, F.x)
  let fx = 0;
  let fz = 0;
  let usedVehicleForwardFallback = false;

  const incomingEdge = findEdge(graph, swCfg.incomingEdgeId);
  if (incomingEdge) {
    const cps = incomingEdge.controlPoints;
    const prevPt =
      cps && cps.length > 0
        ? cps[cps.length - 1]!
        : findNode(graph, incomingEdge.fromNodeId)?.position;

    if (prevPt) {
      const rawFx = switchNode.position.x - prevPt.x;
      const rawFz = switchNode.position.z - prevPt.z;
      const len = Math.hypot(rawFx, rawFz);
      if (len > 1e-6) {
        fx = rawFx / len;
        fz = rawFz / len;
      }
    }
  }

  if (fx === 0 && fz === 0) {
    // Фолбэк на нормализованный по XZ vehicleForward при отсутствии incomingEdge в графе
    const fwdLen = Math.hypot(input.vehicleForward.x, input.vehicleForward.z);
    if (fwdLen <= 1e-6) {
      const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
        status: 'derail',
        selectedEdgeId: null,
        reason: 'no_edge',
        diagnostics: { usedVehicleForwardFallback: true }
      };
      maybeEmitDerailEvent(input, config, derail, options);
      return derail;
    }
    fx = input.vehicleForward.x / fwdLen;
    fz = input.vehicleForward.z / fwdLen;
    usedVehicleForwardFallback = true;
  }

  const rx = -fz;
  const rz = fx;
  const diagnostics: SwitchTraversalDiagnostics | undefined = usedVehicleForwardFallback
    ? { usedVehicleForwardFallback: true }
    : undefined;

  // 2. Поперечное смещение штанги localX по плоскости XZ (Y игнорируется)
  const localX =
    (input.pantographWorldPos.x - switchNode.position.x) * rx +
    (input.pantographWorldPos.z - switchNode.position.z) * rz;

  const inCrossingZone = Math.abs(input.distanceToSwitchM) <= config.crossingZoneM;
  const isMoving = input.speedMps > 0.01;

  // 3. Проверка блокировки: только для currentDraw и 0 <= distanceToSwitchM <= lockDistanceM;
  //    если штанга фактически пересекает узел на ходу (inCrossingZone && isMoving), пропускаем блокировку к полной оценке.
  const lockDistanceM = swCfg.lockDistanceM ?? config.lockDistanceM ?? 0;
  if (
    !(inCrossingZone && isMoving) &&
    swCfg.mode === 'currentDraw' &&
    input.distanceToSwitchM >= 0 &&
    input.distanceToSwitchM <= lockDistanceM
  ) {
    const lockedEdgeId =
      swCfg.poweredBranch === 'branch' ? swCfg.branchEdgeId : swCfg.mainEdgeId;
    if (!findEdge(graph, lockedEdgeId)) {
      const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
        status: 'derail',
        selectedEdgeId: null,
        reason: 'no_edge',
        ...(diagnostics ? { diagnostics } : {})
      };
      maybeEmitDerailEvent(input, config, derail, options);
      return derail;
    }
    return {
      status: 'locked',
      selectedEdgeId: lockedEdgeId,
      ...(diagnostics ? { diagnostics } : {})
    };
  }

  // 4. Выбор исходящего ребра (mainEdgeId vs branchEdgeId) через branchSign и порог branchSelectThresholdM
  let branchSign = 0;
  if (branchEdge) {
    const firstBranchPt =
      branchEdge.controlPoints && branchEdge.controlPoints.length > 0
        ? branchEdge.controlPoints[0]!
        : findNode(graph, branchEdge.toNodeId)?.position;

    if (firstBranchPt) {
      const vBranchX = firstBranchPt.x - switchNode.position.x;
      const vBranchZ = firstBranchPt.z - switchNode.position.z;
      branchSign = Math.sign(vBranchX * rx + vBranchZ * rz);
    }
  }

  let selectedEdgeId: string;
  if (mainEdge && branchEdge) {
    if (Math.abs(localX) <= config.branchSelectThresholdM) {
      selectedEdgeId = mainEdge.id;
    } else if (branchSign !== 0 && localX * branchSign > 0) {
      selectedEdgeId = branchEdge.id;
    } else {
      selectedEdgeId = mainEdge.id;
    }
  } else if (branchEdge) {
    selectedEdgeId = branchEdge.id;
  } else if (mainEdge) {
    selectedEdgeId = mainEdge.id;
  } else {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId: null,
      reason: 'no_edge',
      ...(diagnostics ? { diagnostics } : {})
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  // 5. Вне зоны пересечения стрелки или на месте (speedMps <= 0.01) — сход не происходит
  if (!inCrossingZone || !isMoving) {
    return {
      status: 'ok',
      selectedEdgeId,
      ...(diagnostics ? { diagnostics } : {})
    };
  }

  // 6. В зоне пересечения и движемся — полная проверка скорости и бокового допуска
  if (input.speedMps < config.minSpeedMps) {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId,
      reason: 'too_slow',
      ...(diagnostics ? { diagnostics } : {})
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  if (input.speedMps > config.maxSpeedMps) {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId,
      reason: 'too_fast',
      ...(diagnostics ? { diagnostics } : {})
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  // 7. Проверка допуска к абсолютному смещению штанги |localX|
  if (Math.abs(localX) > config.lateralToleranceM) {
    const derail: Extract<SwitchTraversalResult, { readonly status: 'derail' }> = {
      status: 'derail',
      selectedEdgeId,
      reason: 'out_of_tolerance',
      ...(diagnostics ? { diagnostics } : {})
    };
    maybeEmitDerailEvent(input, config, derail, options);
    return derail;
  }

  return {
    status: 'ok',
    selectedEdgeId,
    ...(diagnostics ? { diagnostics } : {})
  };
}

/**
 * Изолированный обработчик прохождения стрелок со своим Map кулдауна (без глобального состояния).
 */
export class SwitchTraversalEvaluator {
  private readonly cooldownBySwitch = new Map<string, number>();
  private readonly evaluateFn: EvaluateSwitchTraversalFn;

  public constructor(evaluateFn: EvaluateSwitchTraversalFn = evaluateSwitchTraversal) {
    this.evaluateFn = evaluateFn;
  }

  public evaluate(
    input: SwitchTraversalInput,
    config: SwitchTraversalConfig,
    graph: WireGraph,
    onEvent?: (event: PantographDerailEvent) => void
  ): SwitchTraversalResult {
    if (this.evaluateFn === evaluateSwitchTraversal) {
      return evaluateSwitchTraversal(input, config, graph, {
        cooldownBySwitch: this.cooldownBySwitch,
        ...(onEvent ? { onEvent } : {})
      });
    }

    let emitted = false;
    const wrappedOnEvent = onEvent
      ? (event: PantographDerailEvent): void => {
          emitted = true;
          onEvent(event);
        }
      : undefined;

    const result = this.evaluateFn(input, config, graph, {
      cooldownBySwitch: this.cooldownBySwitch,
      ...(wrappedOnEvent ? { onEvent: wrappedOnEvent } : {})
    });

    if (result.status === 'derail' && !emitted && onEvent) {
      maybeEmitDerailEvent(input, config, result, {
        cooldownBySwitch: this.cooldownBySwitch,
        onEvent
      });
    }

    return result;
  }

  public reset(): void {
    this.cooldownBySwitch.clear();
  }
}
