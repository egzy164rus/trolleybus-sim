import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityMapConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';
import {
  type CityZonePlaneDescriptor,
  DEFAULT_CITY_DETAILS_SEED,
  generateCityZoneDetails
} from './city-zone-details';

function buildMergedPlaneMesh(
  name: string,
  planes: readonly CityZonePlaneDescriptor[],
  material: THREE.MeshLambertMaterial,
  disposer: RenderDisposer
): THREE.Mesh | null {
  if (planes.length === 0) return null;

  const geometries: THREE.BufferGeometry[] = [];
  for (const p of planes) {
    const g = new THREE.PlaneGeometry(p.width, p.depth);
    g.rotateX(-Math.PI * 0.5);
    g.translate(p.x, p.y, p.z);
    geometries.push(g);
  }

  const merged = mergeGeometries(geometries, false);
  for (const g of geometries) g.dispose();

  if (!merged) return null;
  disposer.track(merged);

  const mesh = new THREE.Mesh(merged, material);
  mesh.name = name;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Визуализация зон (Фаза 15.C):
 * - Озёра: объединённый Mesh воды (0x3b82f6, MeshLambertMaterial, opacity 0.8);
 * - Парки: объединённый Mesh газонов (0x22c55e) + 2 InstancedMesh деревьев (стволы + кроны);
 * - Депо: объединённый Mesh бетонных площадок + объединённый Mesh серых ангаров/цехов (BoxGeometry).
 * Включается строго при graphics.cityDetails === true. Суммарно <= 6 draw calls.
 */
export function createCityZoneMesh(
  cityMap: CityMapConfig,
  disposer: RenderDisposer,
  seed = DEFAULT_CITY_DETAILS_SEED
): THREE.Group {
  const plan = generateCityZoneDetails(cityMap, seed);
  const group = new THREE.Group();
  group.name = 'city-zone-group';

  // 1. Озёра (объединённая водная плоскость)
  if (plan.lakes.length > 0) {
    const lakeMat = disposer.track(
      new THREE.MeshLambertMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.8,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    );
    const lakeMesh = buildMergedPlaneMesh('city-lakes-merged', plan.lakes, lakeMat, disposer);
    if (lakeMesh) {
      lakeMesh.receiveShadow = false;
      group.add(lakeMesh);
    }
  }

  // 2. Парки — газон
  if (plan.parks.length > 0) {
    const parkMat = disposer.track(
      new THREE.MeshLambertMaterial({
        color: 0x22c55e,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    );
    const parkMesh = buildMergedPlaneMesh('city-parks-merged', plan.parks, parkMat, disposer);
    if (parkMesh) group.add(parkMesh);
  }

  // 3. Парки — деревья (InstancedMesh: стволы-цилиндры и кроны-конусы)
  if (plan.trees.length > 0) {
    const trunkGeo = disposer.track(new THREE.CylinderGeometry(0.85, 1.0, 1, 6));
    trunkGeo.translate(0, 0.5, 0);
    const trunkMat = disposer.track(new THREE.MeshLambertMaterial({ color: 0x7c4a2d }));
    const trunksInst = new THREE.InstancedMesh(trunkGeo, trunkMat, plan.trees.length);
    trunksInst.name = 'city-park-tree-trunks';
    trunksInst.castShadow = false;
    trunksInst.receiveShadow = false;

    const crownGeo = disposer.track(new THREE.ConeGeometry(1, 1, 7));
    crownGeo.translate(0, 0.5, 0);
    const crownMat = disposer.track(new THREE.MeshLambertMaterial({ color: 0x15803d }));
    const crownsInst = new THREE.InstancedMesh(crownGeo, crownMat, plan.trees.length);
    crownsInst.name = 'city-park-tree-crowns';
    crownsInst.castShadow = false;
    crownsInst.receiveShadow = false;

    const matrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < plan.trees.length; i++) {
      const t = plan.trees[i]!;
      quat.setFromAxisAngle(yAxis, t.yawRad);

      pos.set(t.x, t.y, t.z);
      scale.set(t.trunkRadius, t.trunkHeight, t.trunkRadius);
      matrix.compose(pos, quat, scale);
      trunksInst.setMatrixAt(i, matrix);

      pos.set(t.x, t.y + t.trunkHeight * 0.85, t.z);
      scale.set(t.crownRadius, t.crownHeight, t.crownRadius);
      matrix.compose(pos, quat, scale);
      crownsInst.setMatrixAt(i, matrix);
    }

    trunksInst.instanceMatrix.needsUpdate = true;
    crownsInst.instanceMatrix.needsUpdate = true;
    trunksInst.computeBoundingSphere();
    crownsInst.computeBoundingSphere();
    group.add(trunksInst, crownsInst);
  }

  // 4. Депо — бетонные площадки
  if (plan.depotPads.length > 0) {
    const padMat = disposer.track(
      new THREE.MeshLambertMaterial({
        color: 0x6b7280,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    );
    const padMesh = buildMergedPlaneMesh('city-depots-merged', plan.depotPads, padMat, disposer);
    if (padMesh) group.add(padMesh);
  }

  // 5. Депо — ангары/цеха (склеенные BoxGeometry по краю площадок)
  if (plan.depotHangars.length > 0) {
    const hangarGeos: THREE.BufferGeometry[] = [];
    for (const h of plan.depotHangars) {
      const box = new THREE.BoxGeometry(h.width, h.height, h.depth);
      box.translate(0, h.height * 0.5, 0);
      if (h.yawRad !== 0) {
        box.rotateY(h.yawRad);
      }
      box.translate(h.x, h.y, h.z);
      hangarGeos.push(box);
    }
    const mergedHangars = mergeGeometries(hangarGeos, false);
    for (const g of hangarGeos) g.dispose();

    if (mergedHangars) {
      disposer.track(mergedHangars);
      const hangarMat = disposer.track(new THREE.MeshLambertMaterial({ color: 0x94a3b8 }));
      const hangarMesh = new THREE.Mesh(mergedHangars, hangarMat);
      hangarMesh.name = 'city-depot-hangars-merged';
      hangarMesh.castShadow = false;
      hangarMesh.receiveShadow = true;
      group.add(hangarMesh);
    }
  }

  return group;
}
