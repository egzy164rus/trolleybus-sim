import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { validateSimSettingsConfig } from '../../src/config';
import { buildStaticCityData } from '../../src/core';
import { sunElevToDayFactor } from '../../src/render/world/environment-system';
import { StaticCityChunkStreamer } from '../../src/render/world/static-city-chunks';
import type { StaticCityJson, StaticRoadSegment } from '../../src/shared';

const root = process.cwd();
const staticCityRaw = JSON.parse(
  readFileSync(join(root, 'configs/static-city.json'), 'utf8')
) as StaticCityJson;
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);

const built = buildStaticCityData(staticCityRaw);

/** Пространственная сетка дорог для проверки просвета от кромки асфальта. */
const ROAD_GRID_CELL = 100;
const roadGrid = new Map<string, StaticRoadSegment[]>();
for (const r of built.world.roads) {
  const minGx = Math.floor(Math.min(r.x1, r.x2) / ROAD_GRID_CELL);
  const maxGx = Math.floor(Math.max(r.x1, r.x2) / ROAD_GRID_CELL);
  const minGz = Math.floor(Math.min(r.z1, r.z2) / ROAD_GRID_CELL);
  const maxGz = Math.floor(Math.max(r.z1, r.z2) / ROAD_GRID_CELL);
  for (let gx = minGx; gx <= maxGx; gx++) {
    for (let gz = minGz; gz <= maxGz; gz++) {
      const k = `${gx},${gz}`;
      const list = roadGrid.get(k);
      if (list) list.push(r);
      else roadGrid.set(k, [r]);
    }
  }
}

function pointToSegmentDist(px: number, pz: number, r: StaticRoadSegment): number {
  const dx = r.x2 - r.x1;
  const dz = r.z2 - r.z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return Math.hypot(px - r.x1, pz - r.z1);
  const t = Math.max(0, Math.min(1, ((px - r.x1) * dx + (pz - r.z1) * dz) / lenSq));
  return Math.hypot(px - (r.x1 + dx * t), pz - (r.z1 + dz * t));
}

/** Просвет от точки до ближейшей кромки асфальта (отрицательный — внутри дороги). */
function roadClearance(px: number, pz: number): number {
  const gx = Math.floor(px / ROAD_GRID_CELL);
  const gz = Math.floor(pz / ROAD_GRID_CELL);
  let min = Infinity;
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = roadGrid.get(`${gx + ox},${gz + oz}`);
      if (!list) continue;
      for (const r of list) {
        const c = pointToSegmentDist(px, pz, r) - r.widthM * 0.5;
        if (c < min) min = c;
      }
    }
  }
  return min;
}

describe('Phase 28: visual polish — no objects on roads, textures, catenary, slow day/night', () => {
  it('keeps poles, stop shelters and trees strictly off the asphalt', () => {
    // Опоры: после выталкивания с проезжей части ни одна не стоит на асфальте
    let minPole = Infinity;
    let badYaw = 0;
    for (const p of built.world.poles) {
      minPole = Math.min(minPole, roadClearance(p.x, p.z));
      if (!Number.isFinite(p.yawRad)) badYaw++;
    }
    expect(built.world.poles.length).toBeGreaterThanOrEqual(1020);
    expect(minPole).toBeGreaterThanOrEqual(0.25);
    expect(badYaw).toBe(0);

    // Павильоны остановок сдвинуты за кромку (полуширина платформы 1.2 м)
    let minShelter = Infinity;
    let tooClose = 0;
    for (const st of built.world.stops) {
      const c = roadClearance(st.shelterX, st.shelterZ);
      minShelter = Math.min(minShelter, c);
      if (c < 0.9) tooClose++;
    }
    expect(built.world.stops.length).toBe(208);
    expect(minShelter).toBeGreaterThanOrEqual(0.35);
    // Тесные участки (параллельные дороги вплотную) — редкие исключения
    expect(tooClose).toBeLessThanOrEqual(8);

    // Деревья: не ближе 2 м к асфальту и не внутри зданий
    let treeOnRoad = 0;
    let treeInBuilding = 0;
    for (const t of built.world.trees) {
      if (roadClearance(t.x, t.z) < 2.0) treeOnRoad++;
      for (const b of built.world.buildings) {
        const dx = t.x - b.x;
        const dz = t.z - b.z;
        const c = Math.cos(b.yawRad);
        const s = Math.sin(b.yawRad);
        const hx = c * dx - s * dz;
        const hz = s * dx + c * dz;
        if (Math.abs(hx) < b.widthM * 0.5 && Math.abs(hz) < b.depthM * 0.5) {
          treeInBuilding++;
          break;
        }
      }
    }
    expect(built.world.trees.length).toBeGreaterThan(500);
    expect(treeOnRoad).toBe(0);
    expect(treeInBuilding).toBe(0);
  });

  it('renders roads with world-projected UVs, window facade belts and pole arms in chunks', () => {
    // Ищем чанк с дорогами, зданиями, опорами и проводами одновременно
    let sampleKey: string | null = null;
    for (const [k, b] of built.world.chunks) {
      if (
        b.roads.length > 0 &&
        b.buildings.length > 0 &&
        b.poles.length > 0 &&
        b.wires.length > 0
      ) {
        sampleKey = k;
        break;
      }
    }
    expect(sampleKey).toBeTruthy();
    const [cxRaw, czRaw] = sampleKey!.split(',').map(Number);
    const cx = cxRaw!;
    const cz = czRaw!;
    const size = built.world.chunkSizeM;
    const vx = (cx + 0.5) * size;
    const vz = (cz + 0.5) * size;

    const streamer = new StaticCityChunkStreamer(built.world, 0, 1);
    try {
      streamer.update(vx, vz, 0, 0);
      expect(streamer.getActiveChunkCount()).toBe(9);

      // Дороги: UV в мировых метрах для непрерывной текстуры асфальта
      const roads = streamer.group.getObjectByName('chunk-roads') as THREE.Mesh;
      expect(roads).toBeTruthy();
      expect(roads.geometry.getAttribute('uv')).toBeTruthy();

      // Оконный пояс: текстурная геометрия с alphaTest-вырезом
      const windows = streamer.group.getObjectByName('chunk-building-windows') as THREE.Mesh;
      expect(windows).toBeTruthy();
      expect(windows.geometry.getAttribute('uv')).toBeTruthy();
      expect((windows.material as THREE.MeshStandardMaterial).alphaTest).toBeGreaterThan(0);

      // Опоры: кронштейны над проезжей частью
      const arms = streamer.group.getObjectByName('chunk-pole-arms');
      expect(arms).toBeTruthy();

      // Контактная сеть: провода — MeshStandardMaterial (реагируют на свет),
      // в геометрии есть и контактная пара, и несущий провод с подвесами
      const wires = streamer.group.getObjectByName('chunk-wires') as THREE.Mesh;
      expect(wires).toBeTruthy();
      expect((wires.material as THREE.MeshStandardMaterial).type).toBe('MeshStandardMaterial');
      const wireVerts = wires.geometry.getAttribute('position').count;
      expect(wireVerts).toBeGreaterThan(500);
    } finally {
      streamer.dispose();
    }
  });

  it('uses a slow (~50 min) day cycle with a wide, smooth day/night transition', () => {
    // Полный цикл суток = 1440 с (1 мин реального = 1 час игрового);
    // timeScale — масштаб относительно штатного 0.0018
    const timeScale = simSettings.environment?.timeScale ?? 1;
    expect(timeScale).toBeLessThanOrEqual(0.002);
    expect(timeScale).toBeGreaterThan(0);

    // Широкая полоса перехода: на горизонте фактор дня не «прыгает»
    expect(sunElevToDayFactor(-0.3)).toBeLessThan(0.01);
    expect(sunElevToDayFactor(0.42)).toBeGreaterThan(0.99);
    const transitionSpan = sunElevToDayFactor(0.2) - sunElevToDayFactor(-0.1);
    expect(transitionSpan).toBeLessThan(0.7);
    // Монотонность по высоте солнца
    let prev = -1;
    for (let e = -0.5; e <= 0.5; e += 0.05) {
      const f = sunElevToDayFactor(e);
      expect(f).toBeGreaterThanOrEqual(prev);
      prev = f;
    }
  });
});
