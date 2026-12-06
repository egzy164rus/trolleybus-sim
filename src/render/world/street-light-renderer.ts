import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityMapConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';

interface StreetLightSpot {
  readonly poleX: number;
  readonly poleZ: number;
  readonly lampX: number;
  readonly lampY: number;
  readonly lampZ: number;
  readonly yawRad: number;
}

const POLE_HEIGHT_M = 7.4;
const ARM_LENGTH_M = 1.65;
const LAMP_HEIGHT_M = 7.26;
const POOL_POINT_LIGHTS = 3;
const MAX_CITY_STREET_LIGHTS = 320;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function buildStreetLightSpots(cityRoads: boolean, cityMap?: CityMapConfig): StreetLightSpot[] {
  const spots: StreetLightSpot[] = [];

  if (cityRoads && cityMap) {
    for (const road of cityMap.roads) {
      const pts = road.points;
      const sideOffset = road.widthM * 0.5 + 0.95;
      const stepM = road.kind === 'arterial' ? 56 : 64;

      for (let i = 0; i < pts.length - 1; i++) {
        if (spots.length >= MAX_CITY_STREET_LIGHTS) break;
        const [x0, z0] = pts[i]!;
        const [x1, z1] = pts[i + 1]!;
        const dx = x1 - x0;
        const dz = z1 - z0;
        const segLen = Math.hypot(dx, dz);
        if (segLen < 42) continue;

        const dirX = dx / segLen;
        const dirZ = dz / segLen;
        // Нормаль вправо от направления сегмента
        const normX = -dirZ;
        const normZ = dirX;

        const margin = Math.min(20, segLen * 0.2);
        const usable = segLen - margin * 2;
        if (usable < 10) continue;
        const count = Math.max(1, Math.floor(usable / stepM) + 1);

        for (let k = 0; k < count; k++) {
          if (spots.length >= MAX_CITY_STREET_LIGHTS) break;
          const t = count === 1 ? 0.5 : k / (count - 1);
          const distAlong = margin + t * usable;
          const cx = x0 + dirX * distAlong;
          const cz = z0 + dirZ * distAlong;

          // Ставим фонарь на одной или обеих сторонах (шахматный порядок на второстепенных улицах)
          const sides: readonly (1 | -1)[] =
            road.kind === 'arterial' ? [-1, 1] : [k % 2 === 0 ? -1 : 1];
          for (const side of sides) {
            if (spots.length >= MAX_CITY_STREET_LIGHTS) break;
            const px = cx + normX * sideOffset * side;
            const pz = cz + normZ * sideOffset * side;
            // Кронштейн смотрит от обочины к центру дороги (-norm * side)
            const inwardX = -normX * side;
            const inwardZ = -normZ * side;
            const yawRad = Math.atan2(inwardX, inwardZ);
            spots.push({
              poleX: px,
              poleZ: pz,
              lampX: px + inwardX * ARM_LENGTH_M,
              lampY: LAMP_HEIGHT_M,
              lampZ: pz + inwardZ * ARM_LENGTH_M,
              yawRad
            });
          }
        }
      }
    }
  }

  if (spots.length === 0) {
    // Основная прямая трасса (по умолчанию, без cityRoads)
    for (let z = -360; z <= 160; z += 46) {
      for (const side of [-1, 1] as const) {
        const px = side * 7.2;
        const inwardX = -side;
        const yawRad = Math.atan2(inwardX, 0);
        spots.push({
          poleX: px,
          poleZ: z,
          lampX: px + inwardX * ARM_LENGTH_M,
          lampY: LAMP_HEIGHT_M,
          lampZ: z,
          yawRad
        });
      }
    }
  }

  return spots;
}

/**
 * Процедурные 3D-фонари уличного освещения (2 InstancedMesh: опоры + светящиеся плафоны)
 * + пул из 3 переносимых PointLight, которые включаются только ночью и освещают
 * дорогу вокруг троллейбуса (0 аллокаций в update()).
 */
export class StreetLightSystem {
  public readonly group: THREE.Group;
  private readonly lampMat: THREE.MeshStandardMaterial;
  private spots: readonly StreetLightSpot[];
  private readonly polesInst: THREE.InstancedMesh;
  private readonly lampsInst: THREE.InstancedMesh;
  private readonly capacity: number;
  private readonly pointLights: THREE.PointLight[] = [];
  private readonly bestIdx = new Int32Array(POOL_POINT_LIGHTS);
  private readonly bestDistSq = new Float64Array(POOL_POINT_LIGHTS);
  private nightFactor = 0;

  public constructor(
    cityRoads: boolean,
    disposer: RenderDisposer,
    cityMap?: CityMapConfig
  ) {
    this.group = new THREE.Group();
    this.group.name = 'street-light-group';

    this.spots = buildStreetLightSpots(cityRoads, cityMap);

    // 1. Геометрия опоры + кронштейна (локальная ось консоли вдоль +Z)
    const mastGeo = new THREE.CylinderGeometry(0.08, 0.14, POLE_HEIGHT_M, 7);
    mastGeo.translate(0, POLE_HEIGHT_M * 0.5, 0);

    const armGeo = new THREE.BoxGeometry(0.1, 0.1, ARM_LENGTH_M);
    armGeo.translate(0, POLE_HEIGHT_M - 0.05, ARM_LENGTH_M * 0.5);

    const poleGeo = mergeGeometries([mastGeo, armGeo], false);
    mastGeo.dispose();
    armGeo.dispose();

    const finalPoleGeo = disposer.track(
      poleGeo ?? new THREE.CylinderGeometry(0.08, 0.14, POLE_HEIGHT_M, 7)
    );
    const poleMat = disposer.track(
      new THREE.MeshLambertMaterial({ color: 0x475569 })
    );

    // Ёмкость с запасом: setTileSpots из тайлов может дать больше точек,
    // чем стартовый набор (демо-полоса / cityMap).
    this.capacity = Math.max(this.spots.length, 512);
    this.polesInst = new THREE.InstancedMesh(finalPoleGeo, poleMat, this.capacity);
    this.polesInst.name = 'street-light-poles';
    this.polesInst.castShadow = false;
    this.polesInst.receiveShadow = false;
    this.polesInst.count = this.spots.length;

    // 2. Геометрия плафона светильника
    const lampGeo = disposer.track(new THREE.BoxGeometry(0.32, 0.12, 0.62));
    this.lampMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        emissive: 0xffd27a,
        emissiveIntensity: 0,
        roughness: 0.35
      })
    );
    this.lampsInst = new THREE.InstancedMesh(lampGeo, this.lampMat, this.capacity);
    this.lampsInst.name = 'street-light-lamps';
    this.lampsInst.castShadow = false;
    this.lampsInst.receiveShadow = false;
    this.lampsInst.count = this.spots.length;
    const polesInst = this.polesInst;
    const lampsInst = this.lampsInst;

    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const yAxis = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i]!;
      quat.setFromAxisAngle(yAxis, s.yawRad);

      pos.set(s.poleX, 0, s.poleZ);
      mat4.compose(pos, quat, scale);
      polesInst.setMatrixAt(i, mat4);

      pos.set(s.lampX, s.lampY, s.lampZ);
      mat4.compose(pos, quat, scale);
      lampsInst.setMatrixAt(i, mat4);
    }

    polesInst.instanceMatrix.needsUpdate = true;
    lampsInst.instanceMatrix.needsUpdate = true;
    polesInst.computeBoundingSphere();
    lampsInst.computeBoundingSphere();

    this.group.add(polesInst, lampsInst);

    // 3. Пул из 3 переносимых PointLight для освещения асфальта ближайшими фонарями ночью
    for (let i = 0; i < POOL_POINT_LIGHTS; i++) {
      const light = new THREE.PointLight(0xffd584, 0, 38, 1.25);
      light.name = `street-light-pool-${i}`;
      light.castShadow = false;
      light.visible = false;
      this.group.add(light);
      this.pointLights.push(light);
    }
  }

  public getLightCount(): number {
    return this.spots.length;
  }

  /**
   * Точки фонарей из тайлов новой карты (слой street_lamps): заменяет
   * стартовый набор (демо-полоса вдоль X=0 для newmap неверна).
   * entries: позиция опоры + единичный вектор кронштейна к проезжей части.
   */
  public setTileSpots(
    entries: readonly { x: number; z: number; inwardX: number; inwardZ: number }[]
  ): void {
    const spots: StreetLightSpot[] = [];
    for (const e of entries) {
      if (spots.length >= this.capacity) break;
      const len = Math.hypot(e.inwardX, e.inwardZ);
      const ix = len > 1e-4 ? e.inwardX / len : 0;
      const iz = len > 1e-4 ? e.inwardZ / len : 1;
      spots.push({
        poleX: e.x,
        poleZ: e.z,
        lampX: e.x + ix * ARM_LENGTH_M,
        lampY: LAMP_HEIGHT_M,
        lampZ: e.z + iz * ARM_LENGTH_M,
        yawRad: Math.atan2(ix, iz)
      });
    }
    this.spots = spots;

    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const yAxis = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i]!;
      quat.setFromAxisAngle(yAxis, s.yawRad);
      pos.set(s.poleX, 0, s.poleZ);
      mat4.compose(pos, quat, scale);
      this.polesInst.setMatrixAt(i, mat4);
      pos.set(s.lampX, s.lampY, s.lampZ);
      mat4.compose(pos, quat, scale);
      this.lampsInst.setMatrixAt(i, mat4);
    }
    this.polesInst.count = spots.length;
    this.lampsInst.count = spots.length;
    this.polesInst.instanceMatrix.needsUpdate = true;
    this.lampsInst.instanceMatrix.needsUpdate = true;
    this.polesInst.computeBoundingSphere();
    this.lampsInst.computeBoundingSphere();
  }

  public getNightFactor(): number {
    return this.nightFactor;
  }

  public getLampEmissiveIntensity(): number {
    return this.lampMat.emissiveIntensity;
  }

  public getActivePointLightIntensity(): number {
    return this.pointLights[0]?.intensity ?? 0;
  }

  public update(dayFactor: number, focusPos: THREE.Vector3): void {
    const night = 1 - smoothstep(0.15, 0.45, dayFactor);
    this.nightFactor = night;
    this.lampMat.emissiveIntensity = night * 3.4;

    if (night <= 0.01 || this.spots.length === 0) {
      for (let i = 0; i < this.pointLights.length; i++) {
        const l = this.pointLights[i]!;
        l.intensity = 0;
        l.visible = false;
      }
      return;
    }

    // Находим POOL_POINT_LIGHTS ближайших фонарей к focusPos без аллокаций
    for (let k = 0; k < POOL_POINT_LIGHTS; k++) {
      this.bestIdx[k] = -1;
      this.bestDistSq[k] = Number.POSITIVE_INFINITY;
    }

    const fx = focusPos.x;
    const fz = focusPos.z;
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i]!;
      const dx = s.lampX - fx;
      const dz = s.lampZ - fz;
      const dSq = dx * dx + dz * dz;

      for (let k = 0; k < POOL_POINT_LIGHTS; k++) {
        if (dSq < this.bestDistSq[k]!) {
          for (let shift = POOL_POINT_LIGHTS - 1; shift > k; shift--) {
            this.bestDistSq[shift] = this.bestDistSq[shift - 1]!;
            this.bestIdx[shift] = this.bestIdx[shift - 1]!;
          }
          this.bestDistSq[k] = dSq;
          this.bestIdx[k] = i;
          break;
        }
      }
    }

    const intensity = night * 46;
    for (let k = 0; k < this.pointLights.length; k++) {
      const l = this.pointLights[k]!;
      const idx = this.bestIdx[k]!;
      if (idx >= 0) {
        const s = this.spots[idx]!;
        l.position.set(s.lampX, s.lampY - 0.18, s.lampZ);
        l.intensity = intensity;
        l.visible = true;
      } else {
        l.intensity = 0;
        l.visible = false;
      }
    }
  }
}
