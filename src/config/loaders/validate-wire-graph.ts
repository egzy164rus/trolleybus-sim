import type {
  WireEdge,
  WireGraph,
  WireNode,
  WorldVec3
} from '../types/wire-graph';
import {
  assertFiniteNonNegative,
  assertFiniteNumber,
  assertFinitePositive,
  assertNonEmptyString,
  ConfigValidationError,
  isRecord
} from './validation-error';

function parseWorldVec3(
  raw: unknown,
  path: string,
  issues: string[]
): WorldVec3 | null {
  if (!isRecord(raw)) {
    issues.push(`${path} должен быть объектом {x, y, z}`);
    return null;
  }
  const okX = assertFiniteNumber(raw['x'], `${path}.x`, issues);
  const okY = assertFiniteNumber(raw['y'], `${path}.y`, issues);
  const okZ = assertFiniteNumber(raw['z'], `${path}.z`, issues);
  if (!okX || !okY || !okZ) return null;
  return {
    x: raw['x'] as number,
    y: raw['y'] as number,
    z: raw['z'] as number
  };
}

export function validateWireGraphConfig(raw: unknown): WireGraph {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('wire-graph', ['Корень конфига должен быть объектом']);
  }

  assertNonEmptyString(raw['id'], 'id', issues);
  if (raw['version'] !== '1.0') {
    issues.push("version должен быть '1.0'");
  }
  assertNonEmptyString(raw['name'], 'name', issues);

  const conv = raw['coordinateConvention'];
  if (!isRecord(conv)) {
    issues.push('coordinateConvention обязателен');
  } else {
    if (conv['northAxis'] !== '-Z') issues.push("coordinateConvention.northAxis должен быть '-Z'");
    if (conv['eastAxis'] !== '+X') issues.push("coordinateConvention.eastAxis должен быть '+X'");
    if (conv['upAxis'] !== '+Y') issues.push("coordinateConvention.upAxis должен быть '+Y'");
    if (conv['rightHandTraffic'] !== true) {
      issues.push('coordinateConvention.rightHandTraffic должен быть true');
    }
  }

  // 1. Зоны питания
  const feedZoneIds = new Set<string>();
  const rawFeedZones = raw['feedZones'];
  if (!Array.isArray(rawFeedZones) || rawFeedZones.length === 0) {
    issues.push('feedZones должен содержать хотя бы 1 зону питания');
  } else {
    rawFeedZones.forEach((fz, i) => {
      if (!isRecord(fz)) {
        issues.push(`feedZones[${i}] должен быть объектом`);
        return;
      }
      if (assertNonEmptyString(fz['id'], `feedZones[${i}].id`, issues)) {
        if (feedZoneIds.has(fz['id'])) {
          issues.push(`Дубликат feedZones.id "${fz['id']}"`);
        } else {
          feedZoneIds.add(fz['id']);
        }
      }
      assertNonEmptyString(fz['substationId'], `feedZones[${i}].substationId`, issues);
      assertFinitePositive(fz['voltageV'], `feedZones[${i}].voltageV`, issues);
      if (typeof fz['active'] !== 'boolean') {
        issues.push(`feedZones[${i}].active должен быть boolean`);
      }
    });
  }

  // 2. Узлы графа
  const nodeMap = new Map<string, WireNode>();
  const rawNodes = raw['nodes'];
  if (!Array.isArray(rawNodes) || rawNodes.length < 2) {
    issues.push('nodes должен содержать минимум 2 узла');
  } else {
    rawNodes.forEach((n, i) => {
      if (!isRecord(n)) {
        issues.push(`nodes[${i}] должен быть объектом`);
        return;
      }
      const hasId = assertNonEmptyString(n['id'], `nodes[${i}].id`, issues);
      const id = hasId ? (n['id'] as string) : `__invalid_node_${i}`;
      if (hasId && nodeMap.has(id)) {
        issues.push(`Дубликат nodes.id "${id}"`);
      }

      const type = n['type'];
      const validType =
        type === 'support' ||
        type === 'switch' ||
        type === 'section_insulator' ||
        type === 'feed' ||
        type === 'anchor';
      if (!validType) {
        issues.push(
          `nodes[${i}].type должен быть 'support' | 'switch' | 'section_insulator' | 'feed' | 'anchor'`
        );
      }

      parseWorldVec3(n['position'], `nodes[${i}].position`, issues);
      const okHeight = assertFinitePositive(
        n['suspensionHeightM'],
        `nodes[${i}].suspensionHeightM`,
        issues
      );
      if (okHeight) {
        const h = n['suspensionHeightM'] as number;
        if (h < 3.5 || h > 8.0) {
          issues.push(`nodes[${i}].suspensionHeightM должен быть в [3.5..8.0]`);
        }
      }

      if (assertNonEmptyString(n['feedZoneId'], `nodes[${i}].feedZoneId`, issues)) {
        if (!feedZoneIds.has(n['feedZoneId'] as string)) {
          issues.push(`nodes[${i}].feedZoneId "${n['feedZoneId']}" не найден в feedZones`);
        }
      }

      const hasSwitchCfg = n['switchConfig'] !== undefined;
      const hasInsulatorCfg = n['insulatorConfig'] !== undefined;
      const hasFeedCfg = n['feedConfig'] !== undefined;

      if (type === 'switch') {
        if (!isRecord(n['switchConfig'])) {
          issues.push(`nodes[${i}] (type='switch') обязан иметь switchConfig`);
        } else {
          const sc = n['switchConfig'];
          if (sc['branchDirection'] !== 'left' && sc['branchDirection'] !== 'right') {
            issues.push(`nodes[${i}].switchConfig.branchDirection должен быть 'left' | 'right'`);
          }
          assertNonEmptyString(sc['incomingEdgeId'], `nodes[${i}].switchConfig.incomingEdgeId`, issues);
          assertNonEmptyString(sc['mainEdgeId'], `nodes[${i}].switchConfig.mainEdgeId`, issues);
          assertNonEmptyString(sc['branchEdgeId'], `nodes[${i}].switchConfig.branchEdgeId`, issues);
          const mode = sc['mode'];
          if (mode !== 'currentDraw' && mode !== 'manual') {
            issues.push(`nodes[${i}].switchConfig.mode должен быть 'currentDraw' | 'manual'`);
          }
          if (mode === 'currentDraw') {
            if (sc['poweredBranch'] !== 'main' && sc['poweredBranch'] !== 'branch') {
              issues.push(
                `nodes[${i}].switchConfig.poweredBranch обязателен при mode='currentDraw' ('main' | 'branch')`
              );
            }
          } else if (
            sc['poweredBranch'] !== undefined &&
            sc['poweredBranch'] !== 'main' &&
            sc['poweredBranch'] !== 'branch'
          ) {
            issues.push(`nodes[${i}].switchConfig.poweredBranch должен быть 'main' | 'branch'`);
          }
          assertFiniteNonNegative(sc['lockDistanceM'], `nodes[${i}].switchConfig.lockDistanceM`, issues);
        }
        if (hasInsulatorCfg || hasFeedCfg) {
          issues.push(`nodes[${i}] (type='switch') не должен содержать insulatorConfig или feedConfig`);
        }
      } else if (type === 'section_insulator') {
        if (!isRecord(n['insulatorConfig'])) {
          issues.push(`nodes[${i}] (type='section_insulator') обязан иметь insulatorConfig`);
        } else {
          const ic = n['insulatorConfig'];
          if (!Array.isArray(ic['isolatedEdgeIds'])) {
            issues.push(`nodes[${i}].insulatorConfig.isolatedEdgeIds должен быть массивом`);
          } else {
            ic['isolatedEdgeIds'].forEach((eid, ei) => {
              assertNonEmptyString(eid, `nodes[${i}].insulatorConfig.isolatedEdgeIds[${ei}]`, issues);
            });
          }
          assertFinitePositive(
            ic['deadSectionLengthM'],
            `nodes[${i}].insulatorConfig.deadSectionLengthM`,
            issues
          );
          if (
            assertNonEmptyString(
              ic['upstreamFeedZoneId'],
              `nodes[${i}].insulatorConfig.upstreamFeedZoneId`,
              issues
            ) &&
            !feedZoneIds.has(ic['upstreamFeedZoneId'] as string)
          ) {
            issues.push(
              `nodes[${i}].insulatorConfig.upstreamFeedZoneId "${ic['upstreamFeedZoneId']}" не найден в feedZones`
            );
          }
          if (
            assertNonEmptyString(
              ic['downstreamFeedZoneId'],
              `nodes[${i}].insulatorConfig.downstreamFeedZoneId`,
              issues
            ) &&
            !feedZoneIds.has(ic['downstreamFeedZoneId'] as string)
          ) {
            issues.push(
              `nodes[${i}].insulatorConfig.downstreamFeedZoneId "${ic['downstreamFeedZoneId']}" не найден в feedZones`
            );
          }
          if (typeof ic['isOpen'] !== 'boolean') {
            issues.push(`nodes[${i}].insulatorConfig.isOpen должен быть boolean`);
          }
        }
        if (hasSwitchCfg || hasFeedCfg) {
          issues.push(
            `nodes[${i}] (type='section_insulator') не должен содержать switchConfig или feedConfig`
          );
        }
      } else if (type === 'feed') {
        if (!isRecord(n['feedConfig'])) {
          issues.push(`nodes[${i}] (type='feed') обязан иметь feedConfig`);
        } else {
          const fc = n['feedConfig'];
          assertNonEmptyString(fc['substationId'], `nodes[${i}].feedConfig.substationId`, issues);
          assertFinitePositive(fc['voltageV'], `nodes[${i}].feedConfig.voltageV`, issues);
          if (typeof fc['active'] !== 'boolean') {
            issues.push(`nodes[${i}].feedConfig.active должен быть boolean`);
          }
        }
        if (hasSwitchCfg || hasInsulatorCfg) {
          issues.push(`nodes[${i}] (type='feed') не должен содержать switchConfig или insulatorConfig`);
        }
      } else if (validType && (hasSwitchCfg || hasInsulatorCfg || hasFeedCfg)) {
        issues.push(`nodes[${i}] (type='${type}') не должен содержать switchConfig/insulatorConfig/feedConfig`);
      }

      if (hasId && !nodeMap.has(id)) {
        nodeMap.set(id, n as unknown as WireNode);
      }
    });
  }

  // 3. Рёбра графа
  const edgeMap = new Map<string, WireEdge>();
  const rawEdges = raw['edges'];
  if (!Array.isArray(rawEdges) || rawEdges.length === 0) {
    issues.push('edges должен содержать минимум 1 ребро');
  } else {
    rawEdges.forEach((e, i) => {
      if (!isRecord(e)) {
        issues.push(`edges[${i}] должен быть объектом`);
        return;
      }
      const hasId = assertNonEmptyString(e['id'], `edges[${i}].id`, issues);
      const id = hasId ? (e['id'] as string) : `__invalid_edge_${i}`;
      if (hasId && edgeMap.has(id)) {
        issues.push(`Дубликат edges.id "${id}"`);
      }

      const okFrom = assertNonEmptyString(e['fromNodeId'], `edges[${i}].fromNodeId`, issues);
      const okTo = assertNonEmptyString(e['toNodeId'], `edges[${i}].toNodeId`, issues);
      if (okFrom && okTo && e['fromNodeId'] === e['toNodeId']) {
        issues.push(`edges[${i}]: петля (fromNodeId === toNodeId "${e['fromNodeId']}") запрещена`);
      }
      if (okFrom && !nodeMap.has(e['fromNodeId'] as string)) {
        issues.push(`edges[${i}].fromNodeId "${e['fromNodeId']}" не найден в nodes`);
      }
      if (okTo && !nodeMap.has(e['toNodeId'] as string)) {
        issues.push(`edges[${i}].toNodeId "${e['toNodeId']}" не найден в nodes`);
      }

      const type = e['type'];
      if (type !== 'contact' && type !== 'carrier' && type !== 'feeder') {
        issues.push(`edges[${i}].type должен быть 'contact' | 'carrier' | 'feeder'`);
      }

      if (assertNonEmptyString(e['feedZoneId'], `edges[${i}].feedZoneId`, issues)) {
        if (!feedZoneIds.has(e['feedZoneId'] as string)) {
          issues.push(`edges[${i}].feedZoneId "${e['feedZoneId']}" не найден в feedZones`);
        }
      }

      assertFiniteNonNegative(e['wireSpacingM'], `edges[${i}].wireSpacingM`, issues);
      const okStartH = assertFinitePositive(e['startHeightM'], `edges[${i}].startHeightM`, issues);
      const okEndH = assertFinitePositive(e['endHeightM'], `edges[${i}].endHeightM`, issues);
      assertFiniteNonNegative(e['sagM'], `edges[${i}].sagM`, issues);

      const zig = e['zigzag'];
      if (!isRecord(zig)) {
        issues.push(`edges[${i}].zigzag обязателен`);
      } else {
        assertFiniteNonNegative(zig['amplitudeM'], `edges[${i}].zigzag.amplitudeM`, issues);
        assertFiniteNonNegative(zig['periodM'], `edges[${i}].zigzag.periodM`, issues);
        assertFiniteNumber(zig['phaseRad'], `edges[${i}].zigzag.phaseRad`, issues);
      }

      if (e['roadSegmentId'] !== undefined) {
        assertNonEmptyString(e['roadSegmentId'], `edges[${i}].roadSegmentId`, issues);
      }
      if (e['controlPoints'] !== undefined) {
        if (!Array.isArray(e['controlPoints'])) {
          issues.push(`edges[${i}].controlPoints должен быть массивом`);
        } else {
          e['controlPoints'].forEach((cp, ci) => {
            parseWorldVec3(cp, `edges[${i}].controlPoints[${ci}]`, issues);
          });
        }
      }

      // Мягкая проверка высот: |startHeightM - fromNode.suspensionHeightM| <= 0.1 и аналогично для endHeightM
      const fromNode = okFrom ? nodeMap.get(e['fromNodeId'] as string) : undefined;
      const toNode = okTo ? nodeMap.get(e['toNodeId'] as string) : undefined;
      if (okStartH && fromNode && typeof fromNode.suspensionHeightM === 'number') {
        if (Math.abs((e['startHeightM'] as number) - fromNode.suspensionHeightM) > 0.1) {
          issues.push(
            `edges[${i}].startHeightM (${e['startHeightM']}) отличается от fromNode.suspensionHeightM (${fromNode.suspensionHeightM}) более чем на 0.1 м`
          );
        }
      }
      if (okEndH && toNode && typeof toNode.suspensionHeightM === 'number') {
        if (Math.abs((e['endHeightM'] as number) - toNode.suspensionHeightM) > 0.1) {
          issues.push(
            `edges[${i}].endHeightM (${e['endHeightM']}) отличается от toNode.suspensionHeightM (${toNode.suspensionHeightM}) более чем на 0.1 м`
          );
        }
      }

      if (hasId && !edgeMap.has(id)) {
        edgeMap.set(id, e as unknown as WireEdge);
      }
    });
  }

  // Если уже есть структурные ошибки — семантику графа проверять рано
  if (issues.length > 0) {
    throw new ConfigValidationError('wire-graph', issues);
  }

  // 4. Семантические инварианты графа контактной сети (type === 'contact')
  const incomingContact = new Map<string, WireEdge[]>();
  const outgoingContact = new Map<string, WireEdge[]>();
  for (const id of nodeMap.keys()) {
    incomingContact.set(id, []);
    outgoingContact.set(id, []);
  }

  for (const edge of edgeMap.values()) {
    if (edge.type === 'contact') {
      outgoingContact.get(edge.fromNodeId)!.push(edge);
      incomingContact.get(edge.toNodeId)!.push(edge);
    }
  }

  for (const node of nodeMap.values()) {
    const inc = incomingContact.get(node.id)!;
    const out = outgoingContact.get(node.id)!;

    // 4a. Отсутствие висячих рёбер (тупики допустимы только для anchor и feed)
    if (node.type === 'support' || node.type === 'section_insulator') {
      if (inc.length === 0 || out.length === 0) {
        issues.push(
          `Узел "${node.id}" (${node.type}) имеет висячее ребро (входящих: ${inc.length}, исходящих: ${out.length}); тупиками могут быть только 'anchor' и 'feed'`
        );
      }
    }

    // 4b. Инвариант стрелки (switch)
    if (node.type === 'switch' && node.switchConfig) {
      const sc = node.switchConfig;
      if (inc.length !== 1) {
        issues.push(
          `Стрелка "${node.id}" должна иметь ровно 1 входящее контактное ребро (получено: ${inc.length})`
        );
      } else if (inc[0]!.id !== sc.incomingEdgeId) {
        issues.push(
          `Стрелка "${node.id}": switchConfig.incomingEdgeId ("${sc.incomingEdgeId}") не совпадает с входящим ребром ("${inc[0]!.id}")`
        );
      }

      if (out.length !== 2) {
        issues.push(
          `Стрелка "${node.id}" должна иметь ровно 2 исходящих контактных ребра (получено: ${out.length})`
        );
      } else {
        if (sc.mainEdgeId === sc.branchEdgeId) {
          issues.push(`Стрелка "${node.id}": mainEdgeId и branchEdgeId не могут совпадать`);
        }
        const outIds = new Set(out.map((e) => e.id));
        if (!outIds.has(sc.mainEdgeId) || !outIds.has(sc.branchEdgeId)) {
          issues.push(
            `Стрелка "${node.id}": исходящие рёбра [${[...outIds].join(', ')}] не соответствуют mainEdgeId="${sc.mainEdgeId}" и branchEdgeId="${sc.branchEdgeId}"`
          );
        }
      }

      const inEdge = edgeMap.get(sc.incomingEdgeId);
      const branchEdge = edgeMap.get(sc.branchEdgeId);
      if (inEdge && branchEdge) {
        const inFromNode = nodeMap.get(inEdge.fromNodeId);
        const branchToNode = nodeMap.get(branchEdge.toNodeId);
        if (inFromNode && branchToNode) {
          // Вектор направления движения F — касательная входящего ребра в точке switch,
          // направленная К узлу switch по ходу движения: F = position(switch) - lastControlPoint
          // (или position(switch) - position(fromNode), если controlPoints пустой/отсутствует).
          const inPrevPt =
            inEdge.controlPoints && inEdge.controlPoints.length > 0
              ? inEdge.controlPoints[inEdge.controlPoints.length - 1]!
              : inFromNode.position;
          const fxRaw = node.position.x - inPrevPt.x;
          const fzRaw = node.position.z - inPrevPt.z;
          const fLen = Math.hypot(fxRaw, fzRaw);

          // Явный расчёт vBranch: первый controlPoint, если он есть, иначе position(toNode) - position(switch)
          const branchTargetPt =
            branchEdge.controlPoints && branchEdge.controlPoints.length > 0
              ? branchEdge.controlPoints[0]!
              : branchToNode.position;
          const vx = branchTargetPt.x - node.position.x;
          const vz = branchTargetPt.z - node.position.z;
          const vLen = Math.hypot(vx, vz);

          if (fLen < 1e-3 || vLen < 1e-3) {
            issues.push(`Стрелка "${node.id}": нулевая длина касательной входа или ответвления`);
          } else {
            const fx = fxRaw / fLen;
            const fz = fzRaw / fLen;
            // Правый локальный орт R = (-fz, fx)
            const rx = -fz;
            const rz = fx;
            const localX = vx * rx + vz * rz;

            if (Math.abs(localX) <= 0.05 * vLen) {
              issues.push(
                `Стрелка "${node.id}": ветка "${branchEdge.id}" коллинеарна основному направлению (localX=${localX.toFixed(3)})`
              );
            } else if (sc.branchDirection === 'left' && localX >= 0) {
              issues.push(
                `Стрелка "${node.id}": заявлено branchDirection='left', но dot(vBranch, R)=${localX.toFixed(3)} >= 0 (ветка уходит вправо)`
              );
            } else if (sc.branchDirection === 'right' && localX <= 0) {
              issues.push(
                `Стрелка "${node.id}": заявлено branchDirection='right', но dot(vBranch, R)=${localX.toFixed(3)} <= 0 (ветка уходит влево)`
              );
            }
          }
        }
      }
    }

    // 4c. Семантика зон питания и секционного изолятора
    if (node.type === 'section_insulator' && node.insulatorConfig) {
      const ic = node.insulatorConfig;
      if (node.feedZoneId !== ic.upstreamFeedZoneId) {
        issues.push(
          `Изолятор "${node.id}": node.feedZoneId ("${node.feedZoneId}") обязан совпадать с upstreamFeedZoneId ("${ic.upstreamFeedZoneId}")`
        );
      }
      for (const e of inc) {
        if (e.feedZoneId !== ic.upstreamFeedZoneId) {
          issues.push(
            `Изолятор "${node.id}": входящее ребро "${e.id}" имеет feedZoneId="${e.feedZoneId}", ожидается upstream="${ic.upstreamFeedZoneId}"`
          );
        }
      }
      for (const e of out) {
        if (e.feedZoneId !== ic.downstreamFeedZoneId) {
          issues.push(
            `Изолятор "${node.id}": исходящее ребро "${e.id}" имеет feedZoneId="${e.feedZoneId}", ожидается downstream="${ic.downstreamFeedZoneId}"`
          );
        }
      }
      for (const eid of ic.isolatedEdgeIds) {
        if (!edgeMap.has(eid)) {
          issues.push(`Изолятор "${node.id}": isolatedEdgeId "${eid}" не найден в edges`);
        }
      }
    } else {
      // На обычном узле (не изоляторе) все инцидентные контактные рёбра должны иметь ту же зону питания
      for (const e of inc) {
        if (e.feedZoneId !== node.feedZoneId) {
          issues.push(
            `Конфликт зон питания на узле "${node.id}" (${node.type}): узел в "${node.feedZoneId}", а входящее ребро "${e.id}" в "${e.feedZoneId}" без section_insulator`
          );
        }
      }
      for (const e of out) {
        if (e.feedZoneId !== node.feedZoneId) {
          issues.push(
            `Конфликт зон питания на узле "${node.id}" (${node.type}): узел в "${node.feedZoneId}", а исходящее ребро "${e.id}" в "${e.feedZoneId}" без section_insulator`
          );
        }
      }
    }
  }

  // 4d. Связность контактного графа: каждая компонента контактных рёбер должна содержать узел 'feed'
  const contactAdj = new Map<string, Set<string>>();
  for (const edge of edgeMap.values()) {
    if (edge.type !== 'contact') continue;
    if (!contactAdj.has(edge.fromNodeId)) contactAdj.set(edge.fromNodeId, new Set());
    if (!contactAdj.has(edge.toNodeId)) contactAdj.set(edge.toNodeId, new Set());
    contactAdj.get(edge.fromNodeId)!.add(edge.toNodeId);
    contactAdj.get(edge.toNodeId)!.add(edge.fromNodeId);
  }

  const visited = new Set<string>();
  for (const startId of contactAdj.keys()) {
    if (visited.has(startId)) continue;
    const queue = [startId];
    visited.add(startId);
    let hasFeed = false;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = nodeMap.get(cur);
      if (node?.type === 'feed') hasFeed = true;
      for (const nxt of contactAdj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    if (!hasFeed) {
      issues.push(
        `Компонента контактной сети (включающая узел "${startId}") не подключена ни к одному узлу 'feed'`
      );
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('wire-graph', issues);
  }

  return raw as unknown as WireGraph;
}
