import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv';
import { ConfigValidationError, validateWireGraphConfig, type WireGraph } from '@config/index';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const schemaJson = JSON.parse(
  readFileSync(join(root, 'configs/schemas/wire-graph.schema.json'), 'utf8')
) as object;
const demoGraphJson = JSON.parse(
  readFileSync(join(root, 'configs/wire-graphs/demo-left-switch.json'), 'utf8')
) as WireGraph;

function cloneDemo(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(demoGraphJson)) as Record<string, unknown>;
}

describe('config/wire-graph (schema + semantic validation)', () => {
  const ajv = new Ajv({ allErrors: true, strict: true });
  const ajvValidate = ajv.compile(schemaJson);

  it('validates the valid left-switch + section_insulator example (including isOpen:false and manual mode)', () => {
    expect(ajvValidate(demoGraphJson), JSON.stringify(ajvValidate.errors)).toBe(true);
    const parsed = validateWireGraphConfig(demoGraphJson);
    expect(parsed.id).toBe('demo-left-switch-graph');

    // Проверяем isOpen: false (перемычка замкнута, зоны питания всё равно строго разделены)
    const closedInsulator = cloneDemo();
    const nodes = closedInsulator['nodes'] as Array<Record<string, unknown>>;
    const ins = nodes.find((n) => n['id'] === 'n_sec_insulator_left')!;
    (ins['insulatorConfig'] as Record<string, unknown>)['isOpen'] = false;

    // И проверяем manual-стрелку без poweredBranch
    const sw = nodes.find((n) => n['id'] === 'n_sw_left_01')!;
    const sc = sw['switchConfig'] as Record<string, unknown>;
    sc['mode'] = 'manual';
    delete sc['poweredBranch'];

    expect(ajvValidate(closedInsulator), JSON.stringify(ajvValidate.errors)).toBe(true);
    expect(() => validateWireGraphConfig(closedInsulator)).not.toThrow();
  });

  it('rejects dangling edge / broken chain on support node (обрыв)', () => {
    const broken = cloneDemo();
    const edges = broken['edges'] as Array<Record<string, unknown>>;
    // Удаляем ребро от n_support_entry к стрелке -> n_support_entry остаётся без выхода
    broken['edges'] = edges.filter((e) => e['id'] !== 'e_entry_to_switch');

    expect(() => validateWireGraphConfig(broken)).toThrow(ConfigValidationError);
  });

  it('rejects switch with wrong branchDirection relative to vBranch and R=(-fz,fx)', () => {
    const wrongDir = cloneDemo();
    const nodes = wrongDir['nodes'] as Array<Record<string, unknown>>;
    const sw = nodes.find((n) => n['id'] === 'n_sw_left_01')!;
    const sc = sw['switchConfig'] as Record<string, unknown>;
    // Ветка по controlPoints[0]=(-3.5, 5.7, -92) уходит в X-, а указано 'right'
    sc['branchDirection'] = 'right';

    expect(() => validateWireGraphConfig(wrongDir)).toThrow(ConfigValidationError);

    // Проверка случая без controlPoints с коллинеарным ответвлением (toNode строго в -Z)
    const collinear = cloneDemo();
    const cEdges = collinear['edges'] as Array<Record<string, unknown>>;
    const branchEdge = cEdges.find((e) => e['id'] === 'e_branch_left')!;
    delete branchEdge['controlPoints'];
    const cNodes = collinear['nodes'] as Array<Record<string, unknown>>;
    const ins = cNodes.find((n) => n['id'] === 'n_sec_insulator_left')!;
    ins['position'] = { x: 0, y: 5.7, z: -120 };

    expect(() => validateWireGraphConfig(collinear)).toThrow(ConfigValidationError);
  });

  it('rejects feed zone conflict on regular nodes and mismatched upstream/downstream on section_insulator (even if isOpen:false)', () => {
    const zoneConflict = cloneDemo();
    const edges = zoneConflict['edges'] as Array<Record<string, unknown>>;
    // На стыке n_support_entry (зона 1) задаём выходящему ребру зону 2 без изолятора
    const entryEdge = edges.find((e) => e['id'] === 'e_entry_to_switch')!;
    entryEdge['feedZoneId'] = 'feed_zone_west_2';

    expect(() => validateWireGraphConfig(zoneConflict)).toThrow(ConfigValidationError);

    // Изолятор с isOpen: false и неверным downstream у выходящего ребра тоже должен падать
    const badInsulator = cloneDemo();
    const bNodes = badInsulator['nodes'] as Array<Record<string, unknown>>;
    const ins = bNodes.find((n) => n['id'] === 'n_sec_insulator_left')!;
    (ins['insulatorConfig'] as Record<string, unknown>)['isOpen'] = false;
    const bEdges = badInsulator['edges'] as Array<Record<string, unknown>>;
    const afterEdge = bEdges.find((e) => e['id'] === 'e_west_after_insulator')!;
    afterEdge['feedZoneId'] = 'feed_zone_north_1';

    expect(() => validateWireGraphConfig(badInsulator)).toThrow(ConfigValidationError);
  });

  it('rejects switch with invalid in/out degree (e.g. 2 inputs or missing input) and enforces schema allOf if/then', () => {
    // 1. Switch с двумя входящими (и двумя исходящими) рёбрами -> нарушение инварианта 1 вход / 2 выхода
    const twoInSwitch = cloneDemo();
    const edges = twoInSwitch['edges'] as Array<Record<string, unknown>>;
    edges.push({
      id: 'e_extra_input_to_switch',
      fromNodeId: 'n_start_feed',
      toNodeId: 'n_sw_left_01',
      type: 'contact',
      feedZoneId: 'feed_zone_north_1',
      wireSpacingM: 0.7,
      startHeightM: 5.7,
      endHeightM: 5.7,
      sagM: 0.04,
      zigzag: { amplitudeM: 0, periodM: 0, phaseRad: 0 }
    });
    expect(() => validateWireGraphConfig(twoInSwitch)).toThrow(ConfigValidationError);

    // 2. Проверка allOf + if/then в JSON Schema: switch без switchConfig и support с чужим switchConfig
    const missingSwitchCfg = cloneDemo();
    const mNodes = missingSwitchCfg['nodes'] as Array<Record<string, unknown>>;
    const sw = mNodes.find((n) => n['id'] === 'n_sw_left_01')!;
    delete sw['switchConfig'];
    expect(ajvValidate(missingSwitchCfg)).toBe(false);

    const wrongNodeCfg = cloneDemo();
    const wNodes = wrongNodeCfg['nodes'] as Array<Record<string, unknown>>;
    const sup = wNodes.find((n) => n['id'] === 'n_support_entry')!;
    sup['switchConfig'] = {
      branchDirection: 'left',
      incomingEdgeId: 'e_feed_to_entry',
      mainEdgeId: 'e_entry_to_switch',
      branchEdgeId: 'e_branch_left',
      mode: 'manual',
      lockDistanceM: 5
    };
    expect(ajvValidate(wrongNodeCfg)).toBe(false);
  });

  it('rejects edge height deviating > 0.1m from node suspensionHeightM', () => {
    const badHeight = cloneDemo();
    const edges = badHeight['edges'] as Array<Record<string, unknown>>;
    edges[0]!['startHeightM'] = 5.95;

    expect(() => validateWireGraphConfig(badHeight)).toThrow(ConfigValidationError);
  });

  it('falls back to position(toNode) - position(switch) when branchEdge.controlPoints is [] (no NaN)', () => {
    const emptyCp = cloneDemo();
    const edges = emptyCp['edges'] as Array<Record<string, unknown>>;
    const branchEdge = edges.find((e) => e['id'] === 'e_branch_left')!;
    branchEdge['controlPoints'] = [];

    expect(ajvValidate(emptyCp), JSON.stringify(ajvValidate.errors)).toBe(true);
    expect(() => validateWireGraphConfig(emptyCp)).not.toThrow();

    // И если при пустом [] поменять направление на 'right', должно упасть (toNode.x = -22 < 0 -> влево)
    const nodes = emptyCp['nodes'] as Array<Record<string, unknown>>;
    const sw = nodes.find((n) => n['id'] === 'n_sw_left_01')!;
    (sw['switchConfig'] as Record<string, unknown>)['branchDirection'] = 'right';
    expect(() => validateWireGraphConfig(emptyCp)).toThrow(ConfigValidationError);
  });

  it('uses incoming edge tangent at switch (last controlPoint) rather than fromNode chord for F', () => {
    const curvedApproach = cloneDemo();
    const nodes = curvedApproach['nodes'] as Array<Record<string, unknown>>;
    const edges = curvedApproach['edges'] as Array<Record<string, unknown>>;

    // Смещаем fromNode так, что хорда (switch - fromNode) = (-30, +30) дала бы противоположный знак R,
    // но последний controlPoint подхода (0, 5.7, -60) задаёт истинную касательную по ходу движения:
    // F = position(switch)(0,-80) - lastControlPoint(0,-60) = (0, -20) -> вектор направлен К стрелке (на север -Z).
    const entryNode = nodes.find((n) => n['id'] === 'n_support_entry')!;
    entryNode['position'] = { x: 30, y: 5.7, z: -110 };

    const inEdge = edges.find((e) => e['id'] === 'e_entry_to_switch')!;
    inEdge['controlPoints'] = [{ x: 0, y: 5.7, z: -60 }];

    expect(ajvValidate(curvedApproach), JSON.stringify(ajvValidate.errors)).toBe(true);
    expect(() => validateWireGraphConfig(curvedApproach)).not.toThrow();

    // При ошибочном 'right' валидатор должен отклонить
    const sw = nodes.find((n) => n['id'] === 'n_sw_left_01')!;
    (sw['switchConfig'] as Record<string, unknown>)['branchDirection'] = 'right';
    expect(() => validateWireGraphConfig(curvedApproach)).toThrow(ConfigValidationError);

    // Если ветка уходит в +X (+3.5, 5.7, -92) при том же F = (0, -20) К стрелке, это правый поворот ('right')
    const branchEdge = edges.find((e) => e['id'] === 'e_branch_left')!;
    branchEdge['controlPoints'] = [{ x: 3.5, y: 5.7, z: -92 }];
    expect(() => validateWireGraphConfig(curvedApproach)).not.toThrow();
  });
});
