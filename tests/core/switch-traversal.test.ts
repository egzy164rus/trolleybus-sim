import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  type SwitchTraversalConfig,
  type WireGraph,
  validateSimSettingsConfig,
  validateWireGraphConfig
} from '@config/index';
import {
  type PantographDerailEvent,
  SwitchTraversalEvaluator,
  type SwitchTraversalInput
} from '@core/index';
import { describe, expect, it, vi } from 'vitest';

const root = resolve(__dirname, '../..');
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const demoLeftGraph: WireGraph = validateWireGraphConfig(
  JSON.parse(readFileSync(join(root, 'configs/wire-graphs/demo-left-switch.json'), 'utf8'))
);

const traversalConfig: SwitchTraversalConfig = simSettings.switchTraversal!;
const SWITCH_ID = 'n_sw_left_01';

function makeInput(overrides: Partial<SwitchTraversalInput> = {}): SwitchTraversalInput {
  return {
    switchNodeId: SWITCH_ID,
    pantographWorldPos: { x: 0, y: 5.7, z: -80 },
    vehicleForward: { x: 0, y: 0, z: -1 },
    speedMps: 5.0,
    distanceToSwitchM: 10.0, // вне зоны lockDistanceM = 5.0
    nowS: 10.0,
    ...overrides
  };
}

function cloneGraph(): WireGraph {
  return structuredClone(demoLeftGraph);
}

/**
 * Собирает правую стрелку на основе demo-left-switch.json:
 * F = (0, -1), R = (1, 0), vBranch = (+3.5, -12), branchSign = +1.
 */
function makeRightSwitchGraph(): WireGraph {
  const g = cloneGraph() as unknown as {
    nodes: Array<{
      id: string;
      position: { x: number; y: number; z: number };
      switchConfig?: { branchDirection: 'left' | 'right' };
    }>;
    edges: Array<{
      id: string;
      controlPoints?: Array<{ x: number; y: number; z: number }>;
    }>;
  };
  const swNode = g.nodes.find((n) => n.id === SWITCH_ID)!;
  swNode.switchConfig!.branchDirection = 'right';

  const insNode = g.nodes.find((n) => n.id === 'n_sec_insulator_left')!;
  insNode.position.x = 22;

  const endNode = g.nodes.find((n) => n.id === 'n_west_feed_end')!;
  endNode.position.x = 65;

  const brEdge = g.edges.find((e) => e.id === 'e_branch_left')!;
  brEdge.controlPoints = [
    { x: 3.5, y: 5.7, z: -92 },
    { x: 11.0, y: 5.7, z: -100 }
  ];

  return validateWireGraphConfig(g);
}

describe('core/catenary/switch-traversal (evaluateSwitchTraversal & SwitchTraversalEvaluator)', () => {
  it('1. straight traversal with centered pantograph (localX = 0) -> ok, mainEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(makeInput(), traversalConfig, demoLeftGraph, onEvent);
    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_main_straight' });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('2. left switch (branchSign = -1), localX = -0.2 within tolerance -> ok, branchEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: -0.2, y: 5.7, z: -80 } }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );
    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('3. left switch (branchSign = -1), localX = +0.2 opposite to branch -> ok, mainEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: 0.2, y: 5.7, z: -80 } }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );
    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_main_straight' });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('4. left switch, localX = -0.5 exceeds lateralToleranceM -> derail / out_of_tolerance on branchEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: -0.5, y: 5.7, z: -80 }, distanceToSwitchM: 0.2 }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(res).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_branch_left',
      reason: 'out_of_tolerance'
    });
    expect(events).toEqual([
      {
        type: 'pantograph_derail',
        simTimeSec: 10.0,
        switchNodeId: SWITCH_ID,
        selectedEdgeId: 'e_branch_left',
        reason: 'out_of_tolerance'
      }
    ]);
  });

  it('5. left switch, localX = +0.5 exceeds lateralToleranceM -> derail / out_of_tolerance on mainEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: 0.5, y: 5.7, z: -80 }, distanceToSwitchM: 0.2 }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(res).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_main_straight',
      reason: 'out_of_tolerance'
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBe('out_of_tolerance');
  });

  it('6. right switch (branchSign = +1), localX = +0.2 -> ok, branchEdgeId', () => {
    const rightGraph = makeRightSwitchGraph();
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: 0.2, y: 5.7, z: -80 } }),
      traversalConfig,
      rightGraph,
      onEvent
    );
    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('7. right switch (branchSign = +1), localX = -0.2 -> ok, mainEdgeId', () => {
    const rightGraph = makeRightSwitchGraph();
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: -0.2, y: 5.7, z: -80 } }),
      traversalConfig,
      rightGraph,
      onEvent
    );
    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_main_straight' });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('8. speedMps = 0.5 (< minSpeedMps = 1.0) -> derail / too_slow with selectedEdgeId', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        speedMps: 0.5,
        distanceToSwitchM: 0.2
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(res).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_branch_left',
      reason: 'too_slow'
    });
    expect(events[0]?.reason).toBe('too_slow');
  });

  it('9. speedMps = 15 (> maxSpeedMps = 12.0) -> derail / too_fast', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const res = evaluator.evaluate(
      makeInput({ speedMps: 15.0, distanceToSwitchM: 0.2 }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(res).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_main_straight',
      reason: 'too_fast'
    });
    expect(events[0]?.reason).toBe('too_fast');
  });

  it('10. currentDraw within lockDistanceM (0 <= 2.0 <= 5.0) -> locked, selectedEdgeId = poweredBranch, no derail event', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        distanceToSwitchM: 2.0
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );
    // В demo-left-switch.json poweredBranch === 'main' -> e_main_straight
    expect(res).toEqual({ status: 'locked', selectedEdgeId: 'e_main_straight' });
    expect(onEvent).not.toHaveBeenCalled();

    // За пределами lockDistanceM (distanceToSwitchM < 0 после проезда) блокировка НЕ активна
    const afterPass = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        distanceToSwitchM: -0.5
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );
    expect(afterPass).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
  });

  it('11. manual mode inside lockDistanceM (2.0 <= 5.0) -> NOT locked, evaluates ok/derail by tolerance', () => {
    const manualGraph = cloneGraph() as unknown as {
      nodes: Array<{ id: string; switchConfig?: { mode: 'currentDraw' | 'manual' } }>;
    };
    manualGraph.nodes.find((n) => n.id === SWITCH_ID)!.switchConfig!.mode = 'manual';
    const validatedManual = validateWireGraphConfig(manualGraph);

    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const okRes = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        distanceToSwitchM: 2.0
      }),
      traversalConfig,
      validatedManual,
      (e) => events.push(e)
    );
    expect(okRes).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(events).toHaveLength(0);

    const derailRes = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2
      }),
      traversalConfig,
      validatedManual,
      (e) => events.push(e)
    );
    expect(derailRes).toEqual({
      status: 'derail',
      selectedEdgeId: 'e_branch_left',
      reason: 'out_of_tolerance'
    });
    expect(events).toHaveLength(1);
  });

  it('12. anti-mirroring: north F=(0,-1) and rotated 180deg south F=(0,+1) preserve left/right independently of vehicleForward yaw', () => {
    const evaluator = new SwitchTraversalEvaluator();

    // Север F = (0, -1), R = (1, 0): даже если передать искажённый vehicleForward, F из графа доминирует
    const northBranch = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        vehicleForward: { x: 0.7, y: 0, z: 0.7 }
      }),
      traversalConfig,
      demoLeftGraph
    );
    const northMain = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0.2, y: 5.7, z: -80 },
        vehicleForward: { x: -0.7, y: 0, z: 0.7 }
      }),
      traversalConfig,
      demoLeftGraph
    );
    expect(northBranch).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(northMain).toEqual({ status: 'ok', selectedEdgeId: 'e_main_straight' });

    // Разворот графа на 180°: движение на юг (+Z), F = (0, +1), R = (-1, 0).
    // Для движения на юг "левая" ветка X- в локальной СК стрелки идёт в мировой +X (восток)!
    const southGraph = cloneGraph() as unknown as {
      nodes: Array<{ id: string; position: { x: number; y: number; z: number } }>;
      edges: Array<{ id: string; controlPoints?: Array<{ x: number; y: number; z: number }> }>;
    };
    for (const node of southGraph.nodes) {
      node.position.x = -node.position.x;
      node.position.z = -node.position.z;
    }
    for (const edge of southGraph.edges) {
      if (edge.controlPoints) {
        edge.controlPoints = edge.controlPoints.map((cp) => ({
          x: -cp.x,
          y: cp.y,
          z: -cp.z
        }));
      }
    }
    const validatedSouth = validateWireGraphConfig(southGraph);

    // switch на (0, 80); смещение в мировой +X (0.2) соответствует localX = -0.2 (влево по ходу на юг)
    const southBranch = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0.2, y: 5.7, z: 80 },
        vehicleForward: { x: 0, y: 0, z: 1 }
      }),
      traversalConfig,
      validatedSouth
    );
    const southMain = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: 80 },
        vehicleForward: { x: 0, y: 0, z: 1 }
      }),
      traversalConfig,
      validatedSouth
    );
    expect(southBranch).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
    expect(southMain).toEqual({ status: 'ok', selectedEdgeId: 'e_main_straight' });
  });

  it('13. cooldown: two consecutive derails within derailCooldownS (nowS=0, nowS=1.0) emit onEvent once but return derail both times', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const r1 = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2,
        nowS: 0
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    const r2 = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2,
        nowS: 1.0
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );

    expect(r1.status).toBe('derail');
    expect(r2.status).toBe('derail');
    expect(events).toHaveLength(1);
    expect(events[0]?.simTimeSec).toBe(0);
  });

  it('14. cooldown elapsed: third derail at nowS=2.5 (>= derailCooldownS=2.0) emits second event', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2,
        nowS: 0
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2,
        nowS: 1.0
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    const r3 = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 0.2,
        nowS: 2.5
      }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );

    expect(r3.status).toBe('derail');
    expect(events).toHaveLength(2);
    expect(events[1]?.simTimeSec).toBe(2.5);
  });

  it('15. missing incomingEdge triggers vehicleForward fallback with diagnostics.usedVehicleForwardFallback === true', () => {
    // Граф намеренно невалиден (отсутствует incomingEdge); в production отклоняется validateWireGraphConfig;
    // тест проверяет защитную fallback-ветку evaluateSwitchTraversal.
    const noIncomingGraph = cloneGraph() as unknown as {
      edges: Array<{ id: string }>;
    };
    noIncomingGraph.edges = noIncomingGraph.edges.filter((e) => e.id !== 'e_entry_to_switch');

    const evaluator = new SwitchTraversalEvaluator();
    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.2, y: 5.7, z: -80 },
        vehicleForward: { x: 0, y: 0, z: -1 }
      }),
      traversalConfig,
      noIncomingGraph as unknown as WireGraph
    );

    expect(res).toEqual({
      status: 'ok',
      selectedEdgeId: 'e_branch_left',
      diagnostics: { usedVehicleForwardFallback: true }
    });
  });

  it('16. missing or non-switch switchNodeId -> derail / no_edge with selectedEdgeId = null', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const events: PantographDerailEvent[] = [];

    const missingRes = evaluator.evaluate(
      makeInput({ switchNodeId: 'non_existent_switch' }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(missingRes).toEqual({
      status: 'derail',
      selectedEdgeId: null,
      reason: 'no_edge'
    });

    const nonSwitchRes = evaluator.evaluate(
      makeInput({ switchNodeId: 'n_support_entry', nowS: 20 }),
      traversalConfig,
      demoLeftGraph,
      (e) => events.push(e)
    );
    expect(nonSwitchRes).toEqual({
      status: 'derail',
      selectedEdgeId: null,
      reason: 'no_edge'
    });
    expect(events).toHaveLength(2);
  });

  it('17. only branchEdge present (no mainEdge), localX = +0.2 within tolerance -> ok, branchEdgeId (single wire)', () => {
    // Граф намеренно невалиден (отсутствует mainEdge при наличии ссылки в switchConfig);
    // в production отклоняется validateWireGraphConfig; тест проверяет fallback-ветку evaluateSwitchTraversal.
    const branchOnlyGraph = cloneGraph() as unknown as {
      edges: Array<{ id: string }>;
      nodes: Array<{ id: string; switchConfig?: { mode: 'currentDraw' | 'manual' } }>;
    };
    branchOnlyGraph.edges = branchOnlyGraph.edges.filter((e) => e.id !== 'e_main_straight');
    branchOnlyGraph.nodes.find((n) => n.id === SWITCH_ID)!.switchConfig!.mode = 'manual';

    const evaluator = new SwitchTraversalEvaluator();
    const res = evaluator.evaluate(
      makeInput({ pantographWorldPos: { x: 0.2, y: 5.7, z: -80 } }),
      traversalConfig,
      branchOnlyGraph as unknown as WireGraph
    );

    expect(res).toEqual({ status: 'ok', selectedEdgeId: 'e_branch_left' });
  });

  it('stopped before switch (distance 15m, speed 0) returns ok, no derail (user bug fix)', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0, y: 5.7, z: -80 },
        speedMps: 0,
        distanceToSwitchM: 15,
        nowS: 0
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );

    expect(res.status).toBe('ok');
    expect(res.selectedEdgeId).toBe('e_main_straight');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('approaching switch at low speed (distance 10m, speed 0.5) returns ok, no derail', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0, y: 5.7, z: -80 },
        speedMps: 0.5,
        distanceToSwitchM: 10
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );

    expect(res.status).toBe('ok');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('slow crossing at switch (distance 0.2m, speed 0.5) derails too_slow', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0, y: 5.7, z: -80 },
        speedMps: 0.5,
        distanceToSwitchM: 0.2
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );

    expect(res.status).toBe('derail');
    if (res.status === 'derail') {
      expect(res.reason).toBe('too_slow');
    }
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('stopped exactly at switch point (distance 0.0m, speed 0) returns ok/locked, no derail', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: 0, y: 5.7, z: -80 },
        speedMps: 0,
        distanceToSwitchM: 0.0
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );

    expect(res.status).toBe('locked');
    expect(res.status).not.toBe('derail');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('outside crossing zone (distance 10m, localX -0.5) returns ok, no derail (lateral regression)', () => {
    const evaluator = new SwitchTraversalEvaluator();
    const onEvent = vi.fn();

    const res = evaluator.evaluate(
      makeInput({
        pantographWorldPos: { x: -0.5, y: 5.7, z: -80 },
        distanceToSwitchM: 10.0
      }),
      traversalConfig,
      demoLeftGraph,
      onEvent
    );

    expect(res.status).toBe('ok');
    expect(res.selectedEdgeId).toBe('e_branch_left');
    expect(onEvent).not.toHaveBeenCalled();
  });
});
