import type { CityMapConfig, CityMapZoneType } from '@config/index';

export type CityRenderLayer = 'zone' | 'depot' | 'asphalt' | 'median' | 'sidewalk' | 'marking';

export interface CityQuadDescriptor {
  readonly layer: CityRenderLayer;
  readonly colorHex: number;
  readonly zoneType?: CityMapZoneType;
  readonly depotId?: string;
  readonly isDepotLoop?: boolean;
  readonly position: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly size: {
    readonly width: number;
    readonly height: number;
    readonly depth: number;
  };
  readonly yawRad: number;
}

const COLOR_ASPHALT = 0x2d3643;
const COLOR_MEDIAN_LAWN = 0x3f7d45;
const COLOR_SIDEWALK = 0x94a3b8;
const COLOR_MARKING = 0xf8fafc;
const COLOR_DEPOT_CONCRETE = 0x6b7280;
const COLOR_DEPOT_LOOP = 0xfacc15;
const COLOR_ZONE_LAKE = 0x2563eb;
const COLOR_ZONE_PARK = 0x22c55e;

function getZoneColor(type: CityMapZoneType): number {
  return type === 'lake' ? COLOR_ZONE_LAKE : COLOR_ZONE_PARK;
}

/**
 * Детерминированно преобразует city-map.json в плоские геометрические дескрипторы:
 * - зоны (синие озёра, зелёные парки);
 * - депо (серый бетонный асфальт двора + визуализация разворотного кольца);
 * - широкие проспекты (асфальт, разделительный газон, серые тротуары, разметка двух полос).
 * Без Three.js.
 */
export function buildCityRenderDescriptors(cityMap: CityMapConfig): CityQuadDescriptor[] {
  const out: CityQuadDescriptor[] = [];
  const groundY = cityMap.groundY;

  // 1. Плоские зоны (синие озёра, зелёные парки)
  for (const z of cityMap.zones) {
    out.push({
      layer: 'zone',
      zoneType: z.type,
      colorHex: getZoneColor(z.type),
      position: { x: z.x, y: groundY + 0.002, z: z.z },
      size: { width: z.width, height: 0.01, depth: z.depth },
      yawRad: 0
    });
  }

  // 2. Территории депо: бетонный асфальт двора + сегменты разворотного кольца
  const loopSegments = 16;
  for (const depot of cityMap.depots) {
    const yardSize = depot.radius * 2;
    out.push({
      layer: 'depot',
      depotId: depot.id,
      colorHex: COLOR_DEPOT_CONCRETE,
      position: { x: depot.position.x, y: groundY + 0.003, z: depot.position.z },
      size: { width: yardSize, height: 0.01, depth: yardSize },
      yawRad: 0
    });

    const loopR = Math.max(18, depot.radius * 0.52);
    const segChord = 2 * loopR * Math.sin(Math.PI / loopSegments) + 0.6;
    for (let s = 0; s < loopSegments; s++) {
      const a0 = (s / loopSegments) * Math.PI * 2;
      const a1 = ((s + 1) / loopSegments) * Math.PI * 2;
      const midA = (a0 + a1) * 0.5;
      const mx = depot.position.x + Math.cos(midA) * loopR;
      const mz = depot.position.z + Math.sin(midA) * loopR;
      // Касательная по окружности: (-sin(midA), cos(midA))
      const tx = -Math.sin(midA);
      const tz = Math.cos(midA);
      out.push({
        layer: 'marking',
        depotId: depot.id,
        isDepotLoop: true,
        colorHex: COLOR_DEPOT_LOOP,
        position: { x: mx, y: groundY + 0.014, z: mz },
        size: { width: 1.2, height: 0.01, depth: segChord },
        yawRad: Math.atan2(-tx, -tz)
      });
    }
  }

  // 3. Широкие проспекты (асфальт, разделительный газон, тротуары, разметка двух полос)
  const sidewalkW = 3.0;
  const sidewalkH = 0.14;
  const medianW = 2.2;

  for (const road of cityMap.roads) {
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i]!;
      const b = road.points[i + 1]!;
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len <= 0.5) continue;

      const dirX = dx / len;
      const dirZ = dz / len;
      const rightX = -dirZ;
      const rightZ = dirX;
      const yawRad = Math.atan2(-dirX, -dirZ);
      const midX = (a[0] + b[0]) * 0.5;
      const midZ = (a[1] + b[1]) * 0.5;

      // Асфальтовое полотно
      out.push({
        layer: 'asphalt',
        colorHex: COLOR_ASPHALT,
        position: { x: midX, y: groundY + 0.005, z: midZ },
        size: { width: road.widthM, height: 0.01, depth: len + road.widthM * 0.4 },
        yawRad
      });

      // Серые тротуары с обеих сторон проспекта
      const swOffset = road.widthM * 0.5 + sidewalkW * 0.5;
      out.push(
        {
          layer: 'sidewalk',
          colorHex: COLOR_SIDEWALK,
          position: { x: midX + rightX * swOffset, y: groundY, z: midZ + rightZ * swOffset },
          size: { width: sidewalkW, height: sidewalkH, depth: len },
          yawRad
        },
        {
          layer: 'sidewalk',
          colorHex: COLOR_SIDEWALK,
          position: { x: midX - rightX * swOffset, y: groundY, z: midZ - rightZ * swOffset },
          size: { width: sidewalkW, height: sidewalkH, depth: len },
          yawRad
        }
      );

      // Разделительная полоса (газон) и разметка двух полос
      if (road.twoWay && len > 12) {
        const medianLen = Math.max(4, len - road.widthM * 0.9);
        out.push({
          layer: 'median',
          colorHex: COLOR_MEDIAN_LAWN,
          position: { x: midX, y: groundY + 0.009, z: midZ },
          size: { width: medianW, height: 0.01, depth: medianLen },
          yawRad
        });

        const carriageCenterOffset = (road.widthM * 0.5 + medianW * 0.5) * 0.5;
        const laneLineOffsetRight = carriageCenterOffset;
        const laneLineOffsetLeft = -carriageCenterOffset;

        // Осевая разметка для каждой из двух проезжих половин (2 полосы на направление)
        out.push(
          {
            layer: 'marking',
            colorHex: COLOR_MARKING,
            position: {
              x: midX + rightX * laneLineOffsetRight,
              y: groundY + 0.013,
              z: midZ + rightZ * laneLineOffsetRight
            },
            size: { width: 0.16, height: 0.01, depth: medianLen },
            yawRad
          },
          {
            layer: 'marking',
            colorHex: COLOR_MARKING,
            position: {
              x: midX + rightX * laneLineOffsetLeft,
              y: groundY + 0.013,
              z: midZ + rightZ * laneLineOffsetLeft
            },
            size: { width: 0.16, height: 0.01, depth: medianLen },
            yawRad
          }
        );

        // Правосторонние стоп-линии
        const stopForward = Math.max(0, len * 0.5 - road.widthM * 0.65);
        const stopW = (road.widthM - medianW) * 0.44;
        out.push(
          {
            layer: 'marking',
            colorHex: COLOR_MARKING,
            position: {
              x: midX + dirX * stopForward + rightX * laneLineOffsetRight,
              y: groundY + 0.013,
              z: midZ + dirZ * stopForward + rightZ * laneLineOffsetRight
            },
            size: { width: stopW, height: 0.01, depth: 0.45 },
            yawRad
          },
          {
            layer: 'marking',
            colorHex: COLOR_MARKING,
            position: {
              x: midX - dirX * stopForward + rightX * laneLineOffsetLeft,
              y: groundY + 0.013,
              z: midZ - dirZ * stopForward + rightZ * laneLineOffsetLeft
            },
            size: { width: stopW, height: 0.01, depth: 0.45 },
            yawRad
          }
        );
      }
    }
  }

  return out;
}
