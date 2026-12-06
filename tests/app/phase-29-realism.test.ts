/**
 * Фаза 29: реализм макета — штанги ровно на нарисованных проводах,
 * тротуары/газоны/кромки с разрывами на перекрёстках, пешеходные переходы
 * (зебры), кусты на газонах и рендер новых объектов в чанках.
 *
 * Ключевая связка: физика штанг берёт wireSpacingM из WireModel,
 * рисованные провода — из wireLines (STATIC_CITY_WIRE_SPACING_M = 0.96).
 * Если конвертация wireGraphToCatenary игнорирует edge.wireSpacingM
 * (старый баг: хардкод 0.6), башмаки висят в воздухе рядом с проводами.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildStaticCityData,
  STATIC_CITY_WIRE_SPACING_M,
  type StaticCityBuildResult
} from '../../src/core/city/static-city';
import type { StaticCityJson } from '../../src/shared';
import type { WireGraph } from '../../src/config/types/wire-graph';
import { wireGraphToCatenaryConfig } from '../../src/core/catenary/wire-graph-to-catenary';
import { StraightWireModel } from '../../src/core/catenary/wire-model';
import { pointToSegmentDistSq } from '../../src/core';
import { StaticCityChunkStreamer } from '../../src/render';
import { createGroundMesh } from '../../src/render/world/ground-mesh';
import { RenderDisposer } from '../../src/render/memory/disposer';
import * as THREE from 'three';

describe('Фаза 29: реализм макета — штанги, тротуары, зебры, кусты', () => {
  let built: StaticCityBuildResult;

  beforeAll(() => {
    const json = JSON.parse(
      readFileSync(join(process.cwd(), 'configs/static-city.json'), 'utf8')
    ) as StaticCityJson;
    built = buildStaticCityData(json);
  });

  it('штанги стоят ровно на нарисованных проводах (spacing графа = spacing рендера)', () => {
    // 1) Сегменты конвертированного катенари наследуют spacing ребер графа.
    expect(built.catenary.defaultWireSpacingM).toBe(STATIC_CITY_WIRE_SPACING_M);
    expect(built.catenary.segments.length).toBeGreaterThan(100);
    for (const seg of built.catenary.segments) {
      expect(seg.wireSpacingM).toBe(STATIC_CITY_WIRE_SPACING_M);
    }
    for (const sw of built.catenary.switches) {
      expect(sw.wireSpacingM).toBe(STATIC_CITY_WIRE_SPACING_M);
    }

    // 2) Рисованные провода и физика говорят на одном языке:
    //    башмак штанги попадает на свою жилу пары (±spacing/2 от оси).
    const graph: WireGraph = {
      id: 'test-graph',
      version: '1.0',
      name: 'test-graph',
      coordinateConvention: {
        northAxis: '-Z',
        eastAxis: '+X',
        upAxis: '+Y',
        rightHandTraffic: true
      },
      feedZones: [],
      nodes: [
        {
          id: 'n0',
          type: 'support',
          position: { x: 0, y: 6, z: 0 },
          suspensionHeightM: 6,
          feedZoneId: 'fz0'
        },
        {
          id: 'n1',
          type: 'support',
          position: { x: 0, y: 6, z: 300 },
          suspensionHeightM: 6,
          feedZoneId: 'fz0'
        }
      ],
      edges: [
        {
          id: 'e0',
          fromNodeId: 'n0',
          toNodeId: 'n1',
          type: 'contact',
          feedZoneId: 'fz0',
          wireSpacingM: 0.7,
          startHeightM: 6,
          endHeightM: 6,
          sagM: 0,
          zigzag: { amplitudeM: 0, periodM: 1, phaseRad: 0 }
        }
      ]
    };
    const cat = wireGraphToCatenaryConfig(graph);
    expect(cat.defaultWireSpacingM).toBe(0.7);
    expect(cat.segments[0]!.wireSpacingM).toBe(0.7);
    const model = new StraightWireModel(cat);
    // Штанга из точки на оси дороги тянется назад вдоль +Z; левый башмак — на левой жиле.
    const hit = model.findTrailingContact(
      { x: 0, y: 0, z: 50 },
      7.5,
      'left',
      { x: 0, y: 0, z: 1 }
    );
    expect(hit).not.toBeNull();
    expect(hit!.shoeWorld.y).toBeCloseTo(6, 1);
    // Башмак обязана лежать на ОДНОЙ из двух нарисованных жил: |x| = spacing/2 = 0.35.
    // Старый баг (spacing 0.6 в конфиге при spacing 0.96 в рендере) даёт |x| = 0.30
    // при жилах на ±0.48 — башмак висит в воздухе рядом с проводом.
    expect(Math.abs(Math.abs(hit!.shoeWorld.x) - 0.35)).toBeLessThan(0.02);
  });

  it('тротуары/газоны/кромки вдоль дорог, разрывы на перекрёстках, зебры и кусты в данных', () => {
    const world = built.world;
    const walks = world.overlays.filter((o) => o.kind === 'walk');
    const grasses = world.overlays.filter((o) => o.kind === 'grass');
    const edges = world.overlays.filter((o) => o.kind === 'edge');
    expect(walks.length).toBeGreaterThan(300);
    expect(grasses.length).toBeGreaterThan(200);
    expect(edges.length).toBeGreaterThan(300);

    // Ширина полос по типам и длина прогонов
    for (const o of world.overlays) {
      if (o.kind === 'walk') expect(o.widthM).toBeCloseTo(1.6, 5);
      else if (o.kind === 'grass') expect(o.widthM).toBeCloseTo(1.5, 5);
      else expect(o.widthM).toBeCloseTo(0.15, 5);
      expect(Math.hypot(o.x2 - o.x1, o.z2 - o.z1)).toBeGreaterThanOrEqual(2.4);
    }

    // Инвариант разрывов: ось тротуара не заходит на чужие дороги (граница 0.4 м).
    // Выборка, не полный перебор — генератор режет по этому же порогу.
    let checked = 0;
    let violations = 0;
    for (let i = 0; i < walks.length; i += Math.max(1, Math.floor(walks.length / 150))) {
      const o = walks[i]!;
      const mx = (o.x1 + o.x2) / 2;
      const mz = (o.z1 + o.z2) / 2;
      let minClear = Infinity;
      for (const r of world.roads) {
        const d = Math.sqrt(pointToSegmentDistSq(mx, mz, r.x1, r.z1, r.x2, r.z2));
        const c = d - r.widthM * 0.5;
        if (c < minClear) minClear = c;
      }
      checked++;
      // своя дорога даёт ≥0.4 (полоса вне её края); чужая — по построению ≥0.4
      if (minClear < 0.3) violations++;
    }
    expect(checked).toBeGreaterThanOrEqual(100);
    expect(violations).toBe(0);

    // Зебры: полосы на подходах к перекрёсткам, всегда на асфальте
    expect(world.crosswalks.length).toBeGreaterThanOrEqual(30);
    for (const cw of world.crosswalks) {
      expect(cw.widthM).toBeGreaterThanOrEqual(4.5);
      expect(cw.depthM).toBeCloseTo(4.0, 5);
      expect(Math.abs(cw.yawRad)).toBeLessThanOrEqual(Math.PI);
    }
    let onRoad = 0;
    for (const cw of world.crosswalks) {
      for (const r of world.roads) {
        const d = Math.sqrt(pointToSegmentDistSq(cw.x, cw.z, r.x1, r.z1, r.x2, r.z2));
        if (d <= r.widthM * 0.5 + 0.2) {
          onRoad++;
          break;
        }
      }
    }
    expect(onRoad).toBe(world.crosswalks.length);

    // Кусты: вне асфальта, вне зданий (AABB с запасом)
    expect(world.bushes.length).toBeGreaterThanOrEqual(200);
    const buildingCount = world.buildings.length;
    expect(buildingCount).toBeGreaterThan(1000);
    let bushOffRoad = 0;
    let bushOffBuilding = 0;
    for (const b of world.bushes) {
      let minClear = Infinity;
      for (const r of world.roads) {
        const d = Math.sqrt(pointToSegmentDistSq(b.x, b.z, r.x1, r.z1, r.x2, r.z2));
        const c = d - r.widthM * 0.5;
        if (c < minClear) minClear = c;
      }
      if (minClear >= 1.25) bushOffRoad++;
      let inside = false;
      for (const bd of world.buildings) {
        const cos = Math.cos(bd.yawRad);
        const sin = Math.sin(bd.yawRad);
        const dx = b.x - bd.x;
        const dz = b.z - bd.z;
        const lx = cos * dx - sin * dz;
        const lz = sin * dx + cos * dz;
        if (
          Math.abs(lx) <= bd.widthM * 0.5 + 0.6 &&
          Math.abs(lz) <= bd.depthM * 0.5 + 0.6
        ) {
          inside = true;
          break;
        }
      }
      if (!inside) bushOffBuilding++;
    }
    expect(bushOffRoad).toBe(world.bushes.length);
    expect(bushOffBuilding).toBe(world.bushes.length);
  });

  it('чанки отдают тротуары/газоны/зебры/кусты рендеру (паритет данных и мешей)', () => {
    const streamer = new StaticCityChunkStreamer(built.world, 0, 1);
    try {
      streamer.update(0, 0, 0, 0);

      const countByName = (name: string): number => {
        let n = 0;
        streamer.group.traverse((o) => {
          if (o.name === name) n++;
        });
        return n;
      };

      // Паритет: каждый чанк в радиусе 1 от (0,0) с элементами данных
      // обязан отдать ровно один соответствующий меш.
      let walkExpected = 0;
      let grassExpected = 0;
      let bushExpected = 0;
      let cwExpected = 0;
      for (let cx = -1; cx <= 1; cx++) {
        for (let cz = -1; cz <= 1; cz++) {
          const bucket = built.world.chunks.get(`${cx},${cz}`);
          if (!bucket) continue;
          if (bucket.overlays.some((o) => o.kind === 'walk')) walkExpected++;
          if (bucket.overlays.some((o) => o.kind === 'grass')) grassExpected++;
          if (bucket.bushes.length > 0) bushExpected++;
          if (bucket.crosswalks.length > 0) cwExpected++;
        }
      }
      expect(walkExpected).toBeGreaterThanOrEqual(1);
      expect(grassExpected).toBeGreaterThanOrEqual(1);
      expect(countByName('chunk-sidewalks')).toBe(walkExpected);
      expect(countByName('chunk-verges')).toBe(grassExpected);
      expect(countByName('chunk-bushes')).toBe(bushExpected);
      expect(countByName('chunk-crosswalks')).toBe(cwExpected);
      // Данные в радиусе действительно есть (а не «0 = 0»)
      expect(built.world.bushes.length).toBeGreaterThan(0);
      expect(built.world.crosswalks.length).toBeGreaterThan(0);
    } finally {
      streamer.dispose();
    }
  });

  it('грунт в статическом городе — натуральная земля (terrain-текстура)', () => {
    const disposer = new RenderDisposer();
    try {
      const group = createGroundMesh(0, disposer, true, 'terrain');
      const plane = group.getObjectByName('ground-plane');
      expect(plane).toBeInstanceOf(THREE.Mesh);
      const material = (plane as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (material.map) {
        // Браузерное окружение: текстура земли создана и тайлится 10 м
        expect(material.map.repeat.x).toBeCloseTo(640, 6);
        expect(material.color.getHex()).toBe(0xffffff);
      } else {
        // Node-окружение без canvas: fallback-цвет грунта — земляной, а не синий «чертёж»
        expect(material.color.getHex()).toBe(0x7f8f5e);
      }
      // Демо-стиль остаётся сеткой (или её синим фолбэком) — обратная совместимость
      const demo = createGroundMesh(0, disposer, false, 'road-grid');
      const demoPlane = demo.getObjectByName('ground-plane')!;
      expect(demoPlane).toBeInstanceOf(THREE.Mesh);
      const demoMat = (demoPlane as THREE.Mesh).material as THREE.MeshStandardMaterial;
      if (demoMat.map) {
        expect(demoMat.map.repeat.x).toBeCloseTo(640, 6);
      } else {
        expect(demoMat.color.getHex()).toBe(0x475261);
      }
      // В статическом режиме осевые полосы демо-трассы закопаны под грунт
      expect(group.getObjectByName('road-lane-markings')).toBeInstanceOf(THREE.Mesh);
      const lanes = group.getObjectByName('road-lane-markings') as THREE.Mesh;
      expect(lanes.position.y).toBeLessThan(0);
    } finally {
      disposer.disposeAll();
    }
  });
});
