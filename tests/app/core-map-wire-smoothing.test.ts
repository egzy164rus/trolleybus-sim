/**
 * Интеграционный тест новой схемы данных карты:
 *  1) сглаживание углов проводов перед загрузкой в физику
 *     (90° изломы → дуга, порог excessive_lateral_angle не триггерится);
 *  2) загрузчик core.json.gz / тайлов (pako, gzip на лету).
 *
 * Блок с реальными файлами (newmap/) выполняется только если они есть
 * в воркспейсе (локальный прогон); в CI — синтетические проверки.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cornerTurnDeg,
  smoothWirePolyline,
  smoothWireSegments,
  type WirePointY
} from '../../src/core/catenary/wire-smoothing';
import { parseCoreMap, parseTile } from '../../src/core/city/core-map-loader';

const root = process.cwd();
const coreGzPath = join(root, 'newmap/core.json.gz');
const tileGzPath = join(root, 'newmap/tile_6_6.json.gz');
const hasRealData = existsSync(coreGzPath) && existsSync(tileGzPath);

/** Максимальный излом в цепочке (0 = прямая). */
function maxTurnDeg(points: readonly WirePointY[]): number {
  let max = 0;
  for (let i = 1; i < points.length - 1; i++) {
    max = Math.max(max, cornerTurnDeg(points[i - 1]!, points[i]!, points[i + 1]!));
  }
  return max;
}

describe('wire-smoothing: скругление углов проводов для физики', () => {
  it('90° излом → дуга: излом на шаг < 12°, концы сохранены бит-в-бит', () => {
    const pts: WirePointY[] = [
      { x: 0, z: 0, y: 6 },
      { x: 30, z: 0, y: 6 }, // вершина угла 90°
      { x: 30, z: 40, y: 6 }
    ];
    expect(cornerTurnDeg(pts[0]!, pts[1]!, pts[2]!)).toBeCloseTo(90, 3);

    const out = smoothWirePolyline(pts, { radiusM: 12, stepM: 1.5 });
    // Исходные концы — точно те же координаты (физика не имеет snap-радиуса)
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[2]);
    // Вершина угла в выход не попала
    expect(out.some((p) => p.x === 30 && p.z === 0)).toBe(false);
    // Плавность: каждый излом ≤ 12° (цель ~6°, запуск на узких окнах)
    expect(maxTurnDeg(out)).toBeLessThan(12);
    // Достаточно точек, чтобы физика «видела» дугу
    expect(out.length).toBeGreaterThanOrEqual(10);
    // Дуга не ушла далеко от исходной L-образной линии: смещение ≈ 0.35·R ≈ 4.2 м
    const distToSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number): number => {
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
      return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
    };
    let maxDev = 0;
    for (const p of out) {
      const dev = Math.min(
        distToSeg(p.x, p.z, 0, 0, 30, 0),
        distToSeg(p.x, p.z, 30, 0, 30, 40)
      );
      maxDev = Math.max(maxDev, dev);
    }
    expect(maxDev).toBeLessThan(5);
  });

  it('прямой участок не трогается (без лишних сегментов)', () => {
    const pts: WirePointY[] = [
      { x: 0, z: 0, y: 6 },
      { x: 50, z: 0, y: 6 },
      { x: 100, z: 0, y: 6 }
    ];
    const out = smoothWirePolyline(pts);
    expect(out).toHaveLength(3);
    expect(out).toEqual(pts);
  });

  it('смежние углы на общем отрезке не пересекаются (вычитание заняты)', () => {
    // Отрезок 20 м между двумя 90°-углами: каждый займёт ≤ 0.45·20 = 9 м
    const pts: WirePointY[] = [
      { x: 0, z: 0, y: 6 },
      { x: 20, z: 0, y: 6 },
      { x: 20, z: 20, y: 6 },
      { x: 40, z: 20, y: 6 }
    ];
    const out = smoothWirePolyline(pts, { radiusM: 12, stepM: 1.5 });
    expect(maxTurnDeg(out)).toBeLessThan(12);
    // Порядок точек монотонен вдоль маршрута (нет возвратов)
    for (let i = 1; i < out.length; i++) {
      expect(out[i]!.x + out[i]!.z).toBeGreaterThanOrEqual(out[i - 1]!.x + out[i - 1]!.z - 1e-9);
    }
  });

  it('smoothWireSegments: сцепляет цепочки и сглаживает их', () => {
    const segs = [
      { x1: 0, z1: 0, x2: 30, z2: 0, y: 6, side: 'left', kind: 'k' },
      { x1: 30, z1: 0, x2: 30, z2: 40, y: 6, side: 'left', kind: 'k' },
      // чужой side — не должен склеиться с левой цепочкой
      { x1: 30, z1: 0.96, x2: 30, z2: 40.96, y: 6, side: 'right', kind: 'k' }
    ];
    const out = smoothWireSegments(segs, { radiusM: 12, stepM: 1.5 });
    const left = out.filter((s) => s.side === 'left');
    const right = out.filter((s) => s.side === 'right');
    expect(left.length).toBeGreaterThan(4);
    // Правая цепочка не тронулась (прямая) — ровно 1 сегмент
    expect(right).toHaveLength(1);
    // Общие концы у соседних сегментов левой цепочки (нет зазоров!)
    for (let i = 1; i < left.length; i++) {
      expect(left[i]!.start.x).toBeCloseTo(left[i - 1]!.end.x, 9);
      expect(left[i]!.start.z).toBeCloseTo(left[i - 1]!.end.z, 9);
    }
  });
});

describe.runIf(hasRealData)('реальные данные (newmap/): core.json.gz + tile_6_6', () => {
  it('core.json парсится через pako, изломы >75° присутствуют ДО сглаживания', () => {
    const core = parseCoreMap(new Uint8Array(readFileSync(coreGzPath)));
    expect(core.wire_segments.length).toBeGreaterThan(1000);
    expect(core.contact_polylines.length).toBeGreaterThan(0);

    // Худшие изломы контактных полилиний (по данным: до 134°)
    let worst = 0;
    for (const pl of core.contact_polylines) {
      const pts: WirePointY[] = pl.points.map(([x, z]) => ({ x, z, y: pl.height_m }));
      worst = Math.max(worst, maxTurnDeg(pts));
    }
    expect(worst).toBeGreaterThan(75);
  });

  it('ПОСЛЕ сглаживания все изломы < 12°, концы полилиний сохранены', () => {
    const core = parseCoreMap(new Uint8Array(readFileSync(coreGzPath)));
    for (const pl of core.contact_polylines) {
      const pts: WirePointY[] = pl.points.map(([x, z]) => ({ x, z, y: pl.height_m }));
      const out = smoothWirePolyline(pts, { radiusM: 12, stepM: 1.5 });
      expect(out[0]).toEqual(pts[0]);
      expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
      expect(maxTurnDeg(out)).toBeLessThan(12);
    }
    // wire_segments: общий прогон без взрывов числа сегментов
    const smoothed = smoothWireSegments(core.wire_segments, { radiusM: 12, stepM: 1.5 });
    expect(smoothed.length).toBeGreaterThan(core.wire_segments.length);
    expect(smoothed.length).toBeLessThan(core.wire_segments.length * 4);
  });

  it('тайл tile_6_6.json.gz парсится, содержит дороги и перекрёсток', () => {
    const tile = parseTile(new Uint8Array(readFileSync(tileGzPath)));
    expect(tile.tile_id).toBe('tile_6_6');
    expect(tile.layers['roads']!.length).toBeGreaterThan(50);
    expect(tile.bbox_m[2] - tile.bbox_m[0]).toBeCloseTo(500, 3);
  });
});
