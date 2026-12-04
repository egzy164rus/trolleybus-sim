import type { CityMapConfig } from '@config/index';

export interface CityZonePlaneDescriptor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
}

export interface CityParkTreeDescriptor {
  readonly parkId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly trunkHeight: number;
  readonly trunkRadius: number;
  readonly crownHeight: number;
  readonly crownRadius: number;
  readonly yawRad: number;
}

export interface CityDepotHangarDescriptor {
  readonly depotId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly yawRad: number;
}

export interface CityZoneDetailsPlan {
  readonly lakes: readonly CityZonePlaneDescriptor[];
  readonly parks: readonly CityZonePlaneDescriptor[];
  readonly trees: readonly CityParkTreeDescriptor[];
  readonly depotPads: readonly CityZonePlaneDescriptor[];
  readonly depotHangars: readonly CityDepotHangarDescriptor[];
}

export const CITY_ZONE_DETAILS_BUDGET = {
  maxDrawCalls: 6,
  maxTotalTrees: 240,
  maxTreesPerPark: 64,
  maxHangarsPerDepot: 4
} as const;

export const DEFAULT_CITY_DETAILS_SEED = 1503;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Детерминированный генератор 3D-деталей зон из city-map.json (без Three.js):
 * - озёра (водные плоскости);
 * - парки (газоны + деревья строго внутри границ зоны по seed с соблюдением бюджета);
 * - депо (бетонные площадки + ангары/цеха по периметру двора).
 */
export function generateCityZoneDetails(
  cityMap: CityMapConfig,
  seed = DEFAULT_CITY_DETAILS_SEED
): CityZoneDetailsPlan {
  const groundY = cityMap.groundY;
  const rng = mulberry32(seed);

  const lakes: CityZonePlaneDescriptor[] = [];
  const parks: CityZonePlaneDescriptor[] = [];
  const trees: CityParkTreeDescriptor[] = [];

  const parkZones = cityMap.zones.filter((z) => z.type === 'park');
  const perParkBudget =
    parkZones.length > 0
      ? Math.min(
          CITY_ZONE_DETAILS_BUDGET.maxTreesPerPark,
          Math.floor(CITY_ZONE_DETAILS_BUDGET.maxTotalTrees / parkZones.length)
        )
      : 0;

  for (const zone of cityMap.zones) {
    if (zone.type === 'lake') {
      lakes.push({
        id: zone.id,
        x: zone.x,
        y: groundY + 0.02,
        z: zone.z,
        width: zone.width,
        depth: zone.depth
      });
      continue;
    }

    if (zone.type === 'park') {
      parks.push({
        id: zone.id,
        x: zone.x,
        y: groundY + 0.016,
        z: zone.z,
        width: zone.width,
        depth: zone.depth
      });

      const margin = 16;
      const usableW = Math.max(10, zone.width - margin * 2);
      const usableD = Math.max(10, zone.depth - margin * 2);
      const minSpacingM = 28;
      const targetTrees = Math.min(
        perParkBudget,
        Math.max(12, Math.floor((usableW * usableD) / 2800))
      );

      const parkTrees: CityParkTreeDescriptor[] = [];
      let attempts = 0;
      const maxAttempts = targetTrees * 8;
      while (parkTrees.length < targetTrees && attempts < maxAttempts) {
        attempts += 1;
        const tx = zone.x - usableW * 0.5 + rng() * usableW;
        const tz = zone.z - usableD * 0.5 + rng() * usableD;

        let tooClose = false;
        for (let i = 0; i < parkTrees.length; i++) {
          const prev = parkTrees[i]!;
          if (Math.hypot(tx - prev.x, tz - prev.z) < minSpacingM) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        const scale = 0.85 + rng() * 0.45;
        parkTrees.push({
          parkId: zone.id,
          x: Number(tx.toFixed(2)),
          y: groundY,
          z: Number(tz.toFixed(2)),
          trunkHeight: Number((2.6 * scale).toFixed(2)),
          trunkRadius: Number((0.28 * scale).toFixed(2)),
          crownHeight: Number((5.2 * scale).toFixed(2)),
          crownRadius: Number((2.1 * scale).toFixed(2)),
          yawRad: Number((rng() * Math.PI * 2).toFixed(3))
        });
      }

      for (const t of parkTrees) {
        trees.push(t);
      }
    }
  }

  const depotPads: CityZonePlaneDescriptor[] = [];
  const depotHangars: CityDepotHangarDescriptor[] = [];

  for (const depot of cityMap.depots) {
    const padSize = depot.radius * 2;
    depotPads.push({
      id: depot.id,
      x: depot.position.x,
      y: groundY + 0.012,
      z: depot.position.z,
      width: padSize,
      depth: padSize
    });

    // Размещаем 3 серых ангара/цеха по краям бетонной площадки (не перекрывая внутреннее кольцо радиуса ~0.52*R)
    const edgeOffset = depot.radius * 0.74;
    depotHangars.push(
      {
        depotId: depot.id,
        x: depot.position.x,
        y: groundY,
        z: depot.position.z - edgeOffset,
        width: 36,
        height: 8.5,
        depth: 16,
        yawRad: 0
      },
      {
        depotId: depot.id,
        x: depot.position.x + edgeOffset,
        y: groundY,
        z: depot.position.z,
        width: 16,
        height: 7.5,
        depth: 32,
        yawRad: 0
      },
      {
        depotId: depot.id,
        x: depot.position.x - edgeOffset,
        y: groundY,
        z: depot.position.z,
        width: 14,
        height: 7.0,
        depth: 28,
        yawRad: 0
      }
    );
  }

  return {
    lakes,
    parks,
    trees,
    depotPads,
    depotHangars
  };
}
