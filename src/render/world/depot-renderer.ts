import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityMapConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';

interface FloodlightSpot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const MAX_FENCE_PANELS = 256;
const MAX_FLOODLIGHT_TOWERS = 24;
const DEPOT_POOL_LIGHTS = 3;

function toNonIndexedPlain(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!nonIdx.getAttribute('normal')) {
    nonIdx.computeVertexNormals();
  }
  for (const attr of Object.keys(nonIdx.attributes)) {
    if (attr !== 'position' && attr !== 'normal') {
      nonIdx.deleteAttribute(attr);
    }
  }
  return nonIdx;
}

function appendTransformed(
  bucket: THREE.BufferGeometry[],
  geo: THREE.BufferGeometry,
  tx: number,
  ty: number,
  tz: number,
  rotY = 0
): void {
  const cloned = toNonIndexedPlain(geo);
  if (rotY !== 0) cloned.rotateY(rotY);
  cloned.translate(tx, ty, tz);
  bucket.push(cloned);
}

/**
 * Полноценное 3D-обустройство территории троллейбусных депо (Фаза 25):
 * - Ангары (цеха) с двускатной крышей и большими воротами;
 * - Двухэтажная диспетчерская с окнами (свечение ночью);
 * - КПП у выезда и забор по периметру через InstancedMesh;
 * - Разметка стояночных полос и стрелок на асфальте депо;
 * - Высокие мачты с прожекторами (InstancedMesh + пул PointLight, включающийся ночью).
 */
export class DepotUpgradeRenderer {
  public readonly group: THREE.Group;
  private readonly disposer: RenderDisposer;
  private readonly floodlightSpots: FloodlightSpot[] = [];
  private readonly poolLights: THREE.PointLight[] = [];
  private windowMat: THREE.MeshStandardMaterial | null = null;
  private floodLampMat: THREE.MeshStandardMaterial | null = null;
  private initialized = false;

  public constructor(disposer: RenderDisposer) {
    this.disposer = disposer;
    this.group = new THREE.Group();
    this.group.name = 'depot-upgrade-group';
    this.group.visible = false;
  }

  public initFromCityMap(cityMap: CityMapConfig): void {
    if (this.initialized) return;
    this.initialized = true;
    if (!cityMap.depots || cityMap.depots.length === 0) return;

    const wallGeos: THREE.BufferGeometry[] = [];
    const roofGeos: THREE.BufferGeometry[] = [];
    const gateGeos: THREE.BufferGeometry[] = [];
    const officeGeos: THREE.BufferGeometry[] = [];
    const windowGeos: THREE.BufferGeometry[] = [];
    const markingGeos: THREE.BufferGeometry[] = [];

    const fencePanels: Array<{ x: number; y: number; z: number; yaw: number }> = [];
    const fencePosts: Array<{ x: number; y: number; z: number }> = [];
    const towerMats: Array<{ x: number; y: number; z: number; yaw: number }> = [];

    // Базовые примитивы для сборки (освобождаются в конце)
    const hangarW = 14;
    const hangarL = 32;
    const hangarWallH = 5.6;
    const hangarBodyGeo = new THREE.BoxGeometry(hangarW, hangarWallH, hangarL);

    // Двускатная крыша (ExtrudeGeometry вдоль Z)
    const roofShape = new THREE.Shape();
    roofShape.moveTo(-hangarW * 0.5 - 0.5, 0);
    roofShape.lineTo(0, 2.6);
    roofShape.lineTo(hangarW * 0.5 + 0.5, 0);
    roofShape.closePath();
    const gableRoofGeo = new THREE.ExtrudeGeometry(roofShape, {
      depth: hangarL + 1.0,
      bevelEnabled: false
    });
    gableRoofGeo.translate(0, hangarWallH, -(hangarL + 1.0) * 0.5);

    // Большие ворота цеха (спереди и сзади)
    const gateGeo = new THREE.BoxGeometry(4.6, 4.4, 0.25);

    // Двухэтажная диспетчерская
    const officeBodyGeo = new THREE.BoxGeometry(13, 6.8, 8.5);
    const officeWindowStripGeo = new THREE.BoxGeometry(10.8, 1.1, 8.66);

    // КПП будка
    const kppBodyGeo = new THREE.BoxGeometry(3.6, 3.0, 3.4);
    const kppRoofGeo = new THREE.BoxGeometry(4.2, 0.35, 4.0);
    const kppWinGeo = new THREE.BoxGeometry(3.72, 0.95, 2.2);

    // Разметка (полосы и стрелки)
    const stripeLongGeo = new THREE.PlaneGeometry(0.24, 15);
    stripeLongGeo.rotateX(-Math.PI * 0.5);
    const arrowShaftGeo = new THREE.PlaneGeometry(0.42, 3.2);
    arrowShaftGeo.rotateX(-Math.PI * 0.5);
    const arrowHeadGeo = new THREE.ConeGeometry(0.68, 1.4, 3);
    arrowHeadGeo.rotateX(-Math.PI * 0.5);

    const groundY = cityMap.groundY;

    for (const depot of cityMap.depots) {
      const cx = depot.position.x;
      const cz = depot.position.z;
      const r = depot.radius;

      // Определяем направление выезда на ближайшую дорогу города
      let exitDirX = 0;
      let exitDirZ = -1;
      let bestDistSq = Infinity;
      for (const road of cityMap.roads) {
        for (const [rx, rz] of road.points) {
          const dx = rx - cx;
          const dz = rz - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq > 400 && dSq < bestDistSq) {
            bestDistSq = dSq;
            const len = Math.hypot(dx, dz);
            exitDirX = dx / len;
            exitDirZ = dz / len;
          }
        }
      }
      const depotYaw = Math.atan2(-exitDirX, -exitDirZ);
      const cos = Math.cos(depotYaw);
      const sin = Math.sin(depotYaw);

      const toWorld = (lx: number, lz: number): [number, number] => [
        cx + lx * cos + lz * sin,
        cz - lx * sin + lz * cos
      ];

      // 1. Два длинных ремонтных ангара с двускатной крышей (слева-сзади в глубине депо)
      for (const [ax, az] of [
        [-r * 0.52, r * 0.25],
        [-r * 0.16, r * 0.36]
      ] as const) {
        const [hx, hz] = toWorld(ax, az);
        appendTransformed(wallGeos, hangarBodyGeo, hx, groundY + hangarWallH * 0.5, hz, depotYaw);
        appendTransformed(roofGeos, gableRoofGeo, hx, groundY, hz, depotYaw);

        const [gfX, gfZ] = toWorld(ax, az - hangarL * 0.5);
        const [gbX, gbZ] = toWorld(ax, az + hangarL * 0.5);
        appendTransformed(gateGeos, gateGeo, gfX, groundY + 2.2, gfZ, depotYaw);
        appendTransformed(gateGeos, gateGeo, gbX, groundY + 2.2, gbZ, depotYaw);
      }

      // 2. Двухэтажная диспетчерская справа у административной зоны
      const [ox, oz] = toWorld(r * 0.54, -r * 0.15);
      appendTransformed(officeGeos, officeBodyGeo, ox, groundY + 3.4, oz, depotYaw);
      appendTransformed(roofGeos, new THREE.BoxGeometry(13.8, 0.4, 9.2), ox, groundY + 7.0, oz, depotYaw);
      // 1-й и 2-й этажи окон
      appendTransformed(windowGeos, officeWindowStripGeo, ox, groundY + 2.1, oz, depotYaw);
      appendTransformed(windowGeos, officeWindowStripGeo, ox, groundY + 4.9, oz, depotYaw);

      // 3. КПП и будка охраны прямо на выезде из депо
      const [kx, kz] = toWorld(13.5, -r * 0.84);
      appendTransformed(officeGeos, kppBodyGeo, kx, groundY + 1.5, kz, depotYaw);
      appendTransformed(roofGeos, kppRoofGeo, kx, groundY + 3.15, kz, depotYaw);
      appendTransformed(windowGeos, kppWinGeo, kx, groundY + 1.75, kz, depotYaw);

      // 4. Забор по периметру квадрата ±(r * 0.92) с проёмом ворот (-Z сторона, |lx| < 12)
      const halfFence = r * 0.92;
      const step = 6.0;
      const sides: Array<{
        x0: number;
        z0: number;
        x1: number;
        z1: number;
        yawLocal: number;
        hasGate: boolean;
      }> = [
        { x0: -halfFence, z0: -halfFence, x1: halfFence, z1: -halfFence, yawLocal: 0, hasGate: true },
        { x0: -halfFence, z0: halfFence, x1: halfFence, z1: halfFence, yawLocal: 0, hasGate: false },
        {
          x0: -halfFence,
          z0: -halfFence,
          x1: -halfFence,
          z1: halfFence,
          yawLocal: Math.PI * 0.5,
          hasGate: false
        },
        {
          x0: halfFence,
          z0: -halfFence,
          x1: halfFence,
          z1: halfFence,
          yawLocal: Math.PI * 0.5,
          hasGate: false
        }
      ];

      for (const sd of sides) {
        const len = Math.hypot(sd.x1 - sd.x0, sd.z1 - sd.z0);
        const count = Math.max(1, Math.floor(len / step));
        for (let k = 0; k < count; k++) {
          const t0 = k / count;
          const t1 = (k + 1) / count;
          const lx = sd.x0 + (sd.x1 - sd.x0) * ((t0 + t1) * 0.5);
          const lz = sd.z0 + (sd.z1 - sd.z0) * ((t0 + t1) * 0.5);
          if (sd.hasGate && Math.abs(lx) < 12) continue;
          if (fencePanels.length < MAX_FENCE_PANELS) {
            const [wx, wz] = toWorld(lx, lz);
            fencePanels.push({ x: wx, y: groundY + 1.25, z: wz, yaw: depotYaw + sd.yawLocal });
          }
          const px = sd.x0 + (sd.x1 - sd.x0) * t0;
          const pz = sd.z0 + (sd.z1 - sd.z0) * t0;
          if (fencePosts.length < MAX_FENCE_PANELS + 16) {
            const [wpx, wpz] = toWorld(px, pz);
            fencePosts.push({ x: wpx, y: groundY + 1.35, z: wpz });
          }
        }
      }

      // 5. Разметка стояночных полос и стрелок направления на асфальте депо
      for (let lane = -2; lane <= 2; lane++) {
        const [sx, sz] = toWorld(lane * 5.2 + 8, -r * 0.25);
        appendTransformed(markingGeos, stripeLongGeo, sx, groundY + 0.025, sz, depotYaw);
      }
      for (const [arX, arZ] of [
        [2, -r * 0.58],
        [-2, -r * 0.72]
      ] as const) {
        const [axW, azW] = toWorld(arX, arZ);
        appendTransformed(markingGeos, arrowShaftGeo, axW, groundY + 0.026, azW, depotYaw);
        const [ahX, ahZ] = toWorld(arX, arZ - 2.1);
        appendTransformed(markingGeos, arrowHeadGeo, ahX, groundY + 0.026, ahZ, depotYaw);
      }

      // 6. Высокие мачты с прожекторами по углам депо (4 мачты на депо)
      for (const [tx, tz] of [
        [-r * 0.76, -r * 0.72],
        [r * 0.76, -r * 0.72],
        [-r * 0.76, r * 0.72],
        [r * 0.76, r * 0.72]
      ] as const) {
        if (towerMats.length < MAX_FLOODLIGHT_TOWERS) {
          const [wx, wz] = toWorld(tx, tz);
          towerMats.push({ x: wx, y: groundY, z: wz, yaw: depotYaw });
          this.floodlightSpots.push({ x: wx, y: groundY + 11.2, z: wz });
        }
      }
    }

    // Очищаем временные геометрии-шаблоны
    hangarBodyGeo.dispose();
    gableRoofGeo.dispose();
    gateGeo.dispose();
    officeBodyGeo.dispose();
    officeWindowStripGeo.dispose();
    kppBodyGeo.dispose();
    kppRoofGeo.dispose();
    kppWinGeo.dispose();
    stripeLongGeo.dispose();
    arrowShaftGeo.dispose();
    arrowHeadGeo.dispose();

    const addMergedMesh = (
      name: string,
      geos: THREE.BufferGeometry[],
      mat: THREE.Material
    ): void => {
      if (geos.length === 0) return;
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (!merged) return;
      const mesh = new THREE.Mesh(this.disposer.track(merged), mat);
      mesh.name = name;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };

    const wallMat = this.disposer.track(
      new THREE.MeshLambertMaterial({ color: 0x94a3b8 })
    );
    const roofMat = this.disposer.track(
      new THREE.MeshLambertMaterial({ color: 0x475569 })
    );
    const gateMat = this.disposer.track(
      new THREE.MeshLambertMaterial({ color: 0x1e293b })
    );
    const officeMat = this.disposer.track(
      new THREE.MeshLambertMaterial({ color: 0xcbd5e1 })
    );
    this.windowMat = this.disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x000000,
        emissiveIntensity: 0,
        roughness: 0.25
      })
    );
    const markingMat = this.disposer.track(
      new THREE.MeshBasicMaterial({ color: 0xf8fafc })
    );

    addMergedMesh('depot-hangar-walls', wallGeos, wallMat);
    addMergedMesh('depot-hangar-roofs', roofGeos, roofMat);
    addMergedMesh('depot-hangar-gates', gateGeos, gateMat);
    addMergedMesh('depot-offices-kpp', officeGeos, officeMat);
    addMergedMesh('depot-windows', windowGeos, this.windowMat);
    addMergedMesh('depot-asphalt-markings', markingGeos, markingMat);

    // InstancedMesh забор (панели + столбы)
    const dummy = new THREE.Object3D();
    if (fencePanels.length > 0) {
      const panelGeo = this.disposer.track(new THREE.BoxGeometry(5.6, 2.4, 0.18));
      const panelMat = this.disposer.track(
        new THREE.MeshLambertMaterial({ color: 0x7c8594 })
      );
      const panelsMesh = new THREE.InstancedMesh(panelGeo, panelMat, fencePanels.length);
      panelsMesh.name = 'depot-fence-panels';
      for (let i = 0; i < fencePanels.length; i++) {
        const fp = fencePanels[i]!;
        dummy.position.set(fp.x, fp.y, fp.z);
        dummy.rotation.set(0, fp.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        panelsMesh.setMatrixAt(i, dummy.matrix);
      }
      panelsMesh.instanceMatrix.needsUpdate = true;
      this.group.add(panelsMesh);
    }

    if (fencePosts.length > 0) {
      const postGeo = this.disposer.track(new THREE.BoxGeometry(0.28, 2.7, 0.28));
      const postMat = this.disposer.track(
        new THREE.MeshLambertMaterial({ color: 0x475569 })
      );
      const postsMesh = new THREE.InstancedMesh(postGeo, postMat, fencePosts.length);
      postsMesh.name = 'depot-fence-posts';
      for (let i = 0; i < fencePosts.length; i++) {
        const fp = fencePosts[i]!;
        dummy.position.set(fp.x, fp.y, fp.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        postsMesh.setMatrixAt(i, dummy.matrix);
      }
      postsMesh.instanceMatrix.needsUpdate = true;
      this.group.add(postsMesh);
    }

    // Высокие мачты освещения депо (InstancedMesh) + прожекторы
    if (towerMats.length > 0) {
      const mastGeo = this.disposer.track(new THREE.CylinderGeometry(0.14, 0.24, 12.0, 8));
      mastGeo.translate(0, 6.0, 0);
      const mastMat = this.disposer.track(
        new THREE.MeshLambertMaterial({ color: 0x64748b })
      );
      const towersMesh = new THREE.InstancedMesh(mastGeo, mastMat, towerMats.length);
      towersMesh.name = 'depot-floodlight-towers';

      const lampGeo = this.disposer.track(new THREE.BoxGeometry(1.4, 0.45, 0.5));
      this.floodLampMat = this.disposer.track(
        new THREE.MeshStandardMaterial({
          color: 0xe2e8f0,
          emissive: 0xfff3c4,
          emissiveIntensity: 0,
          roughness: 0.2
        })
      );
      const lampsMesh = new THREE.InstancedMesh(lampGeo, this.floodLampMat, towerMats.length);
      lampsMesh.name = 'depot-floodlight-lamps';

      for (let i = 0; i < towerMats.length; i++) {
        const tm = towerMats[i]!;
        dummy.position.set(tm.x, tm.y, tm.z);
        dummy.rotation.set(0, tm.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        towersMesh.setMatrixAt(i, dummy.matrix);

        dummy.position.set(tm.x, tm.y + 11.8, tm.z);
        dummy.updateMatrix();
        lampsMesh.setMatrixAt(i, dummy.matrix);
      }
      towersMesh.instanceMatrix.needsUpdate = true;
      lampsMesh.instanceMatrix.needsUpdate = true;
      this.group.add(towersMesh, lampsMesh);
    }

    // Пул PointLight для прожекторов ближайшего депо (работает ночью)
    for (let i = 0; i < DEPOT_POOL_LIGHTS; i++) {
      const pl = new THREE.PointLight(0xfff4d4, 0, 75, 1.15);
      pl.name = `depot-flood-pool-${i}`;
      pl.castShadow = false;
      this.group.add(pl);
      this.poolLights.push(pl);
    }

    this.group.visible = true;
  }

  public update(dayFactor: number, focusPos: THREE.Vector3): void {
    if (!this.group.visible) return;
    const nightWeight = Math.max(0, Math.min(1, (0.52 - dayFactor) / 0.35));

    if (this.windowMat) {
      this.windowMat.emissive.setHex(nightWeight > 0.05 ? 0xfde68a : 0x000000);
      this.windowMat.emissiveIntensity = nightWeight * 1.4;
    }
    if (this.floodLampMat) {
      this.floodLampMat.emissiveIntensity = nightWeight * 2.5;
    }

    if (nightWeight <= 0.02 || this.floodlightSpots.length === 0) {
      for (let i = 0; i < this.poolLights.length; i++) {
        this.poolLights[i]!.intensity = 0;
      }
      return;
    }

    // Выбираем до DEPOT_POOL_LIGHTS ближайших прожекторов депо вокруг троллейбуса
    const sorted = this.floodlightSpots
      .map((s) => ({
        spot: s,
        distSq: (s.x - focusPos.x) * (s.x - focusPos.x) + (s.z - focusPos.z) * (s.z - focusPos.z)
      }))
      .sort((a, b) => a.distSq - b.distSq);

    for (let i = 0; i < this.poolLights.length; i++) {
      const pl = this.poolLights[i]!;
      const pick = sorted[i];
      if (!pick || pick.distSq > 170 * 170) {
        pl.intensity = 0;
        continue;
      }
      pl.position.set(pick.spot.x, pick.spot.y, pick.spot.z);
      pl.intensity = 65 * nightWeight;
    }
  }
}
