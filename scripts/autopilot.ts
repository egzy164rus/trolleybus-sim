/**
 * Автопилот-харнесс: проезд по маршруту новой карты (core.json.gz) с
 * автоматическим учётом сходов штанг (dewire).
 *
 * Зачем: проверить, что после сглаживания проводов (wire-smoothing.ts)
 * штанги проходят перекрёстки без `excessive_lateral_angle` и прочих
 * сходов. Запуск — через scripts/autopilot-run.mjs (vite-node).
 *
 * Конфигурация через env:
 *   AP_CORE       путь к core.json.gz        (default newmap/core.json.gz)
 *   AP_MANIFEST   путь к lod_manifest.json   (default newmap/lod_manifest.json)
 *   AP_TILE       id тайла для выбора маршрута (default tile_6_6)
 *   AP_MARGIN_M   отступ от bbox тайла, м    (default 150)
 *   AP_SPEED      крейсерская скорость, м/с  (default 8)
 *   AP_NO_SMOOTH  '1' — вести провода БЕЗ сглаживания (контрольный прогон)
 *   AP_LOG        путь к логу               (default logs/autopilot-dewire.log)
 *
 * Логика водителя: pure-pursuit по сглаженному пути; при сходе — торможение
 * до ≤0.6 м/с и штатная перепостановка (reattach), затем разгон.
 * Exit code 0 <=> ноль сходов.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseCoreMap, parseLodManifest, type CoreMapData, type LodManifest } from '@core/city/core-map-loader';
import { smoothWirePolyline, type WirePointY } from '@core/catenary/wire-smoothing';
import { wireGraphToCatenaryConfig } from '@core/catenary/wire-graph-to-catenary';
import { StraightWireModel } from '@core/catenary/wire-model';
import { PoleSimulation } from '@core/poles/pole-physics';
import type { MutablePoleSnapshot } from '@core/simulation/snapshot-buffer';
import {
  validateSimSettingsConfig,
  validateTrolleybusConfig,
  type WireGraph
} from '@config/index';

const ROOT = process.cwd();
const CORE_PATH = join(ROOT, process.env.AP_CORE ?? 'newmap/core.json.gz');
const MANIFEST_PATH = join(ROOT, process.env.AP_MANIFEST ?? 'newmap/lod_manifest.json');
const TILE_ID = process.env.AP_TILE ?? 'tile_6_6';
const MARGIN_M = Number(process.env.AP_MARGIN_M ?? 150);
const CRUISE_MPS = Number(process.env.AP_SPEED ?? 8);
const NO_SMOOTH = process.env.AP_NO_SMOOTH === '1';
const LOG_PATH = join(ROOT, process.env.AP_LOG ?? 'logs/autopilot-dewire.log');
const TRACE_S = process.env.AP_TRACE_S ? Number(process.env.AP_TRACE_S) : -1;
const TRACE_W = process.env.AP_TRACE_W ? Number(process.env.AP_TRACE_W) : 10;
const DT = 1 / 60;
const WIRE_Y = 6;
const WIRE_SPACING_M = 0.96; // conductors_offset_m 0.48 × 2

interface Vec2 {
  x: number;
  z: number;
}

interface Event {
  t: number;
  s: number;
  x: number;
  z: number;
  side: string;
  kind: 'dewire' | 'reattach';
  reason: string;
  speed: number;
}

function makeSnapshot(side: 'left' | 'right'): MutablePoleSnapshot {
  return {
    side,
    contactState: 'on_wire',
    lastDewireReason: 'none',
    baseWorld: { x: 0, y: 0, z: 0 },
    shoeWorld: { x: 0, y: 0, z: 0 },
    shoeLocal: { x: 0, y: 0, z: 0 },
    yawOffsetRad: 0,
    pitchRad: 0,
    contactForceN: 0,
    lateralDeviationM: 0,
    wireId: null
  };
}

function fail(msg: string): never {
  console.error(`[autopilot] ERROR: ${msg}`);
  process.exit(2);
}

/** Самая длинная непрерывная цепочка точек, лежащих внутри bbox (+margin). */
function longestRunInside(
  pts: readonly Vec2[],
  bbox: readonly [number, number, number, number],
  margin: number
): { a: number; b: number } | null {
  const [x0, z0, x1, z1] = bbox;
  let bestA = -1;
  let bestB = -1;
  let runA = -1;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const inside =
      p.x >= x0 - margin && p.x <= x1 + margin && p.z >= z0 - margin && p.z <= z1 + margin;
    if (inside && runA < 0) runA = i;
    if ((!inside || i === pts.length - 1) && runA >= 0) {
      const runB = inside ? i : i - 1;
      if (runB - runA > bestB - bestA) {
        bestA = runA;
        bestB = runB;
      }
      runA = -1;
    }
  }
  if (bestA < 0 || bestB - bestA < 3) return null;
  return { a: bestA, b: bestB };
}

function polylineLength(pts: readonly Vec2[]): { cum: number[]; total: number } {
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z));
  }
  return { cum, total: cum[cum.length - 1]! };
}

function main(): void {
  if (!existsSync(CORE_PATH)) fail(`нет файла ${CORE_PATH} (скачайте core.json.gz)`);
  if (!existsSync(MANIFEST_PATH)) fail(`нет файла ${MANIFEST_PATH}`);

  const core: CoreMapData = parseCoreMap(new Uint8Array(readFileSync(CORE_PATH)));
  const manifest: LodManifest = parseLodManifest(readFileSync(MANIFEST_PATH, 'utf8'));
  const tile = manifest.tiles.find((t) => t.tile_id === TILE_ID);
  if (!tile) fail(`тайл ${TILE_ID} не найден в манифесте`);

  // 1. Маршрут с максимальным числом точек пути внутри тайла
  interface VpBlock {
    blocks: number[][][];
  }
  const scored = Object.entries(core.vehicle_paths)
    .map(([routeId, vp]) => {
      const blocks = (vp as unknown as VpBlock).blocks ?? [];
      const pts = blocks[0] ?? [];
      let inside = 0;
      for (const p of pts) {
        const x = p[0]!;
        const z = p[1]!;
        if (
          x >= tile.bbox_m[0] &&
          x <= tile.bbox_m[2] &&
          z >= tile.bbox_m[1] &&
          z <= tile.bbox_m[3]
        ) {
          inside++;
        }
      }
      return { routeId, pts: pts.map((p) => ({ x: p[0]!, z: p[1]! })), inside };
    })
    .filter((r) => r.inside > 0)
    .sort((a, b) => b.inside - a.inside);
  if (scored.length === 0) fail(`ни один маршрут не проходит через ${TILE_ID}`);

  // 2. Кусок пути внутри bbox тайла (+ margin) — «прогон на тайле»
  let routeId = '';
  let portion: WirePointY[] = [];
  let pathRaw: Vec2[] = [];
  for (const cand of scored) {
    const run = longestRunInside(cand.pts, tile.bbox_m, MARGIN_M);
    if (!run) continue;
    routeId = cand.routeId;
    pathRaw = cand.pts.slice(run.a, run.b + 1);
    portion = pathRaw.map((p) => ({ x: p.x, z: p.z, y: 0 }));
    break;
  }
  if (!routeId || portion.length < 4) fail('не удалось вырезать кусок пути из тайла');

  // 3. Провода маршрута: центр пары (contact_pair left/right) → сглаживание
  const pl = core.contact_polylines.filter((p) => p.route_id === routeId);
  const plL = pl.find((p) => p.side === 'left');
  const plR = pl.find((p) => p.side === 'right');
  if (!plL || !plR) fail(`нет contact_polylines для ${routeId}`);

  const n = Math.min(plL.points.length, plR.points.length);
  if (n < 4) fail('слишком мало точек у контактной пары');
  const center: WirePointY[] = [];
  for (let i = 0; i < n; i++) {
    // индексное попарное усреднение (left/right имеют одинаковую дискретизацию)
    const li = Math.round((i * (plL.points.length - 1)) / (n - 1));
    const ri = Math.round((i * (plR.points.length - 1)) / (n - 1));
    const l = plL.points[li]!;
    const r = plR.points[ri]!;
    center.push({ x: (l[0] + r[0]) / 2, z: (l[1] + r[1]) / 2, y: plL.height_m });
  }
  const wirePts = NO_SMOOTH ? center : smoothWirePolyline(center);

  // 4. Путь: сглаживаем всегда — это модель водителя (реальный ТС не доворачивает на 90° мгновенно)
  const pathPts = smoothWirePolyline(portion);

  // 5. WireGraph (пара ±0.48 от центра) → катенари → модель физики
  const graph: WireGraph = {
    id: 'autopilot',
    version: '1.0',
    name: 'autopilot',
    coordinateConvention: {
      northAxis: '-Z',
      eastAxis: '+X',
      upAxis: '+Y',
      rightHandTraffic: true
    },
    feedZones: [],
    nodes: [
      {
        id: 'w0',
        type: 'support',
        position: { x: wirePts[0]!.x, y: WIRE_Y, z: wirePts[0]!.z },
        suspensionHeightM: WIRE_Y,
        feedZoneId: 'fz0'
      },
      {
        id: 'w1',
        type: 'support',
        position: {
          x: wirePts[wirePts.length - 1]!.x,
          y: WIRE_Y,
          z: wirePts[wirePts.length - 1]!.z
        },
        suspensionHeightM: WIRE_Y,
        feedZoneId: 'fz0'
      }
    ],
    edges: [
      {
        id: 'e0',
        fromNodeId: 'w0',
        toNodeId: 'w1',
        type: 'contact',
        feedZoneId: 'fz0',
        wireSpacingM: WIRE_SPACING_M,
        startHeightM: WIRE_Y,
        endHeightM: WIRE_Y,
        sagM: 0,
        zigzag: { amplitudeM: 0, periodM: 1, phaseRad: 0 },
        controlPoints: wirePts.slice(1, -1).map((p) => ({ x: p.x, y: WIRE_Y, z: p.z }))
      }
    ]
  };
  const catenary = wireGraphToCatenaryConfig(graph);
  const model = new StraightWireModel(catenary);

  // 6. Загрузка конфигов ТС/настроек
  const ziu9 = validateTrolleybusConfig(
    JSON.parse(readFileSync(join(ROOT, 'configs/vehicles/ziu9.example.json'), 'utf8'))
  );
  const simSettings = validateSimSettingsConfig(
    JSON.parse(readFileSync(join(ROOT, 'configs/sim-settings.json'), 'utf8'))
  );

  const poleL = new PoleSimulation('left', ziu9.poles, simSettings.poleReverseRule, 'on_wire');
  const poleR = new PoleSimulation('right', ziu9.poles, simSettings.poleReverseRule, 'on_wire');
  const snapL = makeSnapshot('left');
  const snapR = makeSnapshot('right');

  // 7. Дуговая параметризация пути (по СГЛАЖЕННОМУ массиву — он и есть «дорога»)
  const { cum, total } = polylineLength(pathPts);
  let segIdx = 0;
  const sampleAt = (s: number): { pos: Vec2; dir: Vec2 } => {
    const sc = Math.min(Math.max(s, 0), total);
    while (segIdx < cum.length - 2 && cum[segIdx + 1]! < sc) segIdx++;
    while (segIdx > 0 && cum[segIdx]! > sc) segIdx--;
    const a = pathPts[segIdx]!;
    const b = pathPts[Math.min(segIdx + 1, pathPts.length - 1)]!;
    const segLen = Math.max(1e-9, cum[segIdx + 1]! - cum[segIdx]!);
    const t = (sc - cum[segIdx]!) / segLen;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l = Math.max(1e-9, Math.hypot(dx, dz));
    return {
      pos: { x: a.x + dx * t, z: a.z + dz * t },
      dir: { x: dx / l, z: dz / l }
    };
  };

  // 8. Лог
  mkdirSync(dirname(LOG_PATH), { recursive: true });
  const header =
    `# autopilot run ${new Date().toISOString()}\n` +
    `# route=${routeId} tile=${TILE_ID} speed=${CRUISE_MPS}m/s smooth=${NO_SMOOTH ? 'OFF' : 'ON'} ` +
    `path_pts=${pathPts.length} wire_pts=${wirePts.length} len=${total.toFixed(1)}m\n` +
    `# fields: t s x z side kind reason speed\n`;
  writeFileSync(LOG_PATH, header);

  const events: Event[] = [];
  let dewireCount = 0;
  let reattachCount = 0;
  let maxLat = 0;
  let maxYaw = 0;
  let stuck = false;

  // 9. Цикл: водитель + физика обеих штанг
  let s = 0;
  let v = 0; // старт с места → плавный разгон
  let t = 0;
  let downSince = -1;
  const maxTicks = Math.ceil((total / 0.3) / DT) + 60_000;
  let tick = 0;

  while (s < total - 0.05 && tick < maxTicks) {
    tick++;
    const downL = poleL.getState() !== 'on_wire';
    const downR = poleR.getState() !== 'on_wire';
    const anyDown = downL || downR;

    // Водитель: тормозит до 0.5 м/с при сходе, иначе крейсер
    // (ограничения: разгон 2.5, торможение 3 м/с²)
    const target = anyDown ? 0.5 : CRUISE_MPS;
    v += Math.max(-3 * DT, Math.min(2.5 * DT, target - v));
    if (v < 0) v = 0;

    // Перепостановка на ≤0.6 м/с (штатное условие reattach)
    const doReattach = anyDown && v <= 0.6;

    s += v * DT;
    if (s > total) s = total;
    const { pos, dir } = sampleAt(s);
    // Кватернион рыска: forward = -Z локально → θ = atan2(-dx, -dz)
    const yaw = Math.atan2(-dir.x, -dir.z);
    const quat = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const vehPos = { x: pos.x, y: 0, z: pos.z };
    const isDrawingCurrent = poleL.isOnWire() && poleR.isOnWire() && v > 0.8;

    for (const [pole, snap] of [
      [poleL, snapL],
      [poleR, snapR]
    ] as const) {
      const res = pole.step(
        DT,
        vehPos,
        quat,
        v,
        0,
        model,
        doReattach,
        false,
        snap,
        isDrawingCurrent
      );
      if (res.stateChangedToDewired) {
        dewireCount++;
        const ev: Event = {
          t,
          s,
          x: pos.x,
          z: pos.z,
          side: pole.side,
          kind: 'dewire',
          reason: res.stateChangedToDewired,
          speed: v
        };
        events.push(ev);
        appendFileSync(
          LOG_PATH,
          `${ev.t.toFixed(2)} ${ev.s.toFixed(1)} ${ev.x.toFixed(1)} ${ev.z.toFixed(1)} ${ev.side} dewire ${ev.reason} ${ev.speed.toFixed(1)}\n`
        );
        console.log(
          `[autopilot] DEWIRE t=${t.toFixed(1)}s s=${s.toFixed(0)}m ${pole.side} reason=${res.stateChangedToDewired} v=${v.toFixed(1)} @(${pos.x.toFixed(0)},${pos.z.toFixed(0)})`
        );
      }
      if (res.stateChangedToReattached) {
        reattachCount++;
        const ev: Event = {
          t,
          s,
          x: pos.x,
          z: pos.z,
          side: pole.side,
          kind: 'reattach',
          reason: 'ok',
          speed: v
        };
        events.push(ev);
        appendFileSync(
          LOG_PATH,
          `${ev.t.toFixed(2)} ${ev.s.toFixed(1)} ${ev.x.toFixed(1)} ${ev.z.toFixed(1)} ${ev.side} reattach ok ${ev.speed.toFixed(1)}\n`
        );
        console.log(`[autopilot] REATTACH t=${t.toFixed(1)}s ${pole.side}`);
      }

      if (snap.contactState === 'on_wire') {
        maxLat = Math.max(maxLat, Math.abs(snap.lateralDeviationM));
        maxYaw = Math.max(maxYaw, Math.abs(snap.yawOffsetRad));
      }

      // Пошаговая трассировка окна (AP_TRACE_S / AP_TRACE_W)
      if (TRACE_S >= 0 && Math.abs(s - TRACE_S) <= TRACE_W) {
        appendFileSync(
          LOG_PATH,
          `TRACE ${t.toFixed(3)} s=${s.toFixed(2)} ${pole.side} st=${snap.contactState} lat=${snap.lateralDeviationM.toFixed(3)} yaw=${snap.yawOffsetRad.toFixed(3)} shoe=(${snap.shoeWorld.x.toFixed(2)},${snap.shoeWorld.z.toFixed(2)}) base=(${snap.baseWorld.x.toFixed(2)},${snap.baseWorld.z.toFixed(2)}) vehYaw=${((Math.atan2(-dir.x, -dir.z) * 180) / Math.PI).toFixed(1)} dir=(${dir.x.toFixed(3)},${dir.z.toFixed(3)})\n`
        );
      }
    }

    // Контроль зависания: штанги не встали > 30 с
    const downNow = poleL.getState() !== 'on_wire' || poleR.getState() !== 'on_wire';
    if (downNow && downSince < 0) downSince = t;
    if (!downNow) downSince = -1;
    if (downSince >= 0 && t - downSince > 30) {
      stuck = true;
      console.log(`[autopilot] STUCK: штанги не встали >30 с на s=${s.toFixed(0)}m`);
      break;
    }

    t += DT;
  }

  // 10. Итог
  const summary =
    `route=${routeId} tile=${TILE_ID} smooth=${NO_SMOOTH ? 'OFF' : 'ON'} speed=${CRUISE_MPS}m/s\n` +
    `distance=${total.toFixed(1)}m path_pts=${pathPts.length} wire_pts=${wirePts.length} ticks=${tick} time=${t.toFixed(1)}s\n` +
    `DEWIRES=${dewireCount} REATTACHES=${reattachCount} stuck=${stuck}\n` +
    `max|lateralDeviation|=${maxLat.toFixed(3)}m (limit ${ziu9.poles.maxLateralDisplacementM}m) ` +
    `max|yawOffset|=${maxYaw.toFixed(3)}rad (limit ${ziu9.poles.maxYawDeviationRad}rad)\n`;
  appendFileSync(LOG_PATH, `# summary\n${summary}`);
  console.log('========== AUTOPILOT SUMMARY ==========');
  console.log(summary);
  console.log(`log: ${LOG_PATH}`);

  if (dewireCount > 0 || stuck) {
    const byReason = new Map<string, number>();
    for (const e of events) {
      if (e.kind !== 'dewire') continue;
      byReason.set(e.reason, (byReason.get(e.reason) ?? 0) + 1);
    }
    console.log('dewire reasons:', Object.fromEntries(byReason));
    process.exit(1);
  }
  process.exit(0);
}

main();
