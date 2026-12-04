import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { TrolleybusConfig } from '@config/index';
import type { AxleType, Side } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

export interface ModelWheelNode {
  readonly side: Side;
  readonly axle: AxleType;
  readonly steerGroup: THREE.Group;
  readonly spinGroup: THREE.Group;
}

export interface ModelDoorNode {
  readonly index: number;
  readonly leafId: string;
  readonly group: THREE.Group;
  readonly closedX: number;
  readonly closedY: number;
  readonly closedZ: number;
  readonly widthM: number;
  readonly slideDir: 1 | -1;
  readonly slideDistM: number;
}

export interface ModelSteeringWheelNode {
  readonly pivot: THREE.Group;
  readonly axis: THREE.Vector3;
}

export interface LoadedVehicleModel {
  readonly group: THREE.Group;
  readonly wheels: readonly ModelWheelNode[];
  readonly doors: readonly ModelDoorNode[];
  readonly steeringWheel: ModelSteeringWheelNode | null;
  readonly headlightMeshes: readonly THREE.Mesh[];
  readonly headlightPositions: { readonly left: THREE.Vector3; readonly right: THREE.Vector3 } | null;
  readonly turnLeftMeshes: readonly THREE.Mesh[];
  readonly turnRightMeshes: readonly THREE.Mesh[];
  readonly spinAxis: 'x' | 'z';
  readonly spinSign: 1 | -1;
}

type WheelCornerKey = 'front_left' | 'front_right' | 'rear_left' | 'rear_right';

function getCornerKey(side: Side, axle: AxleType): WheelCornerKey {
  return `${axle}_${side}` as WheelCornerKey;
}

function getMaterialNames(obj: THREE.Object3D): string[] {
  if (!(obj instanceof THREE.Mesh)) return [];
  const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
  return mats.map((m) => (m?.name ?? '').toLowerCase()).filter(Boolean);
}

function isStaticPoleOrArtifact(obj: THREE.Object3D): boolean {
  if (obj instanceof THREE.LineSegments || obj instanceof THREE.Line) {
    return true;
  }
  const lowerName = obj.name.toLowerCase();
  if (
    lowerName.includes('shtanga') ||
    lowerName.includes('trolley_pole') ||
    lowerName.includes('pantograph')
  ) {
    return true;
  }
  const matNames = getMaterialNames(obj);
  return matNames.some(
    (m) =>
      m.includes('shtanga') ||
      m.includes('trolley_pole') ||
      m.includes('pantograph')
  );
}

function isWheelRelatedMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  if (!(obj instanceof THREE.Mesh) || !obj.geometry) return false;
  const lowerName = obj.name.toLowerCase();
  if (
    lowerName.includes('wheel') ||
    lowerName.includes('tyre') ||
    lowerName.includes('tire') ||
    lowerName === 'rim' ||
    lowerName.startsWith('rim_') ||
    /^rim\d+$/.test(lowerName)
  ) {
    return true;
  }
  const matNames = getMaterialNames(obj);
  return matNames.some(
    (m) =>
      m.includes('wheel') ||
      m.includes('tyre') ||
      m.includes('tire') ||
      m === 'rim' ||
      m.startsWith('rim_') ||
      m.startsWith('disk_evro')
  );
}

function removeStaticPolesAndArtifacts(root: THREE.Object3D): void {
  const toRemove: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj !== root && isStaticPoleOrArtifact(obj)) {
      toRemove.push(obj);
    }
  });
  for (const obj of toRemove) {
    obj.parent?.remove(obj);
  }
}

function trackSceneResources(root: THREE.Object3D, disposer: RenderDisposer): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry) {
        disposer.track(obj.geometry);
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m) {
          disposer.track(m);
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) disposer.track(std.map);
          if (std.normalMap) disposer.track(std.normalMap);
          if (std.roughnessMap) disposer.track(std.roughnessMap);
          if (std.metalnessMap) disposer.track(std.metalnessMap);
        }
      }
    }
  });
}

function classifyWheelByNameOrPos(
  name: string,
  localPosInChassis: THREE.Vector3
): { side: Side; axle: AxleType } {
  const lower = name.toLowerCase();
  let side: Side = localPosInChassis.x < 0 ? 'left' : 'right';
  let axle: AxleType = localPosInChassis.z < 0 ? 'front' : 'rear';

  if (lower.includes('fl') || lower.includes('front_left') || lower.includes('wheel_1')) {
    side = 'left';
    axle = 'front';
  } else if (lower.includes('fr') || lower.includes('front_right') || lower.includes('wheel_2')) {
    side = 'right';
    axle = 'front';
  } else if (lower.includes('rl') || lower.includes('rear_left') || lower.includes('wheel_3')) {
    side = 'left';
    axle = 'rear';
  } else if (lower.includes('rr') || lower.includes('rear_right') || lower.includes('wheel_4')) {
    side = 'right';
    axle = 'rear';
  }
  return { side, axle };
}

function buildGeometryFromIndices(
  src: THREE.BufferGeometry,
  triIndices: readonly number[]
): THREE.BufferGeometry {
  const dst = new THREE.BufferGeometry();
  const count = triIndices.length;
  for (const attrName of Object.keys(src.attributes)) {
    const srcAttr = src.attributes[attrName] as THREE.BufferAttribute;
    const itemSize = srcAttr.itemSize;
    const outArray = new Float32Array(count * itemSize);
    for (let i = 0; i < count; i++) {
      const vi = triIndices[i]!;
      for (let k = 0; k < itemSize; k++) {
        outArray[i * itemSize + k] = srcAttr.array[vi * itemSize + k] ?? 0;
      }
    }
    dst.setAttribute(attrName, new THREE.BufferAttribute(outArray, itemSize));
  }
  dst.computeBoundingBox();
  dst.computeBoundingSphere();
  return dst;
}

function splitAndBindWheelMeshesInOrient(
  orientGroup: THREE.Group,
  chassisCenter: THREE.Vector3,
  disposer: RenderDisposer
): ModelWheelNode[] | null {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  const wheelMeshes: THREE.Mesh[] = [];
  orientGroup.traverse((obj) => {
    if (isWheelRelatedMesh(obj)) {
      wheelMeshes.push(obj);
    }
  });
  if (wheelMeshes.length === 0) return null;

  // Проверяем, есть ли объединённые меши (оси или все 4 колеса в одном меше)
  let hasCombinedMesh = false;
  const tmpBox = new THREE.Box3();
  const tmpSize = new THREE.Vector3();
  for (const mesh of wheelMeshes) {
    tmpBox.setFromObject(mesh);
    tmpBox.getSize(tmpSize);
    if (tmpSize.x > 1.2 || tmpSize.z > 1.5) {
      hasCombinedMesh = true;
      break;
    }
  }
  if (!hasCombinedMesh) return null;

  const cornerMeshes = new Map<
    WheelCornerKey,
    { side: Side; axle: AxleType; meshes: THREE.Mesh[] }
  >([
    ['front_left', { side: 'left', axle: 'front', meshes: [] }],
    ['front_right', { side: 'right', axle: 'front', meshes: [] }],
    ['rear_left', { side: 'left', axle: 'rear', meshes: [] }],
    ['rear_right', { side: 'right', axle: 'rear', meshes: [] }]
  ]);

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();

  for (const mesh of wheelMeshes) {
    const toOrient = invOrientWorld.clone().multiply(mesh.matrixWorld);
    const orientedGeo = mesh.geometry.clone();
    orientedGeo.applyMatrix4(toOrient);
    orientedGeo.computeBoundingBox();

    const posAttr = orientedGeo.attributes['position'] as THREE.BufferAttribute | undefined;
    if (!posAttr || !orientedGeo.boundingBox) {
      orientedGeo.dispose();
      continue;
    }

    const size = new THREE.Vector3();
    orientedGeo.boundingBox.getSize(size);
    const center = new THREE.Vector3();
    orientedGeo.boundingBox.getCenter(center);

    const splitX = size.x > 1.2;
    const splitZ = size.z > 1.5;

    if (!splitX && !splitZ) {
      const side: Side = center.x < chassisCenter.x ? 'left' : 'right';
      const axle: AxleType = center.z < chassisCenter.z ? 'front' : 'rear';
      const partMesh = new THREE.Mesh(orientedGeo, mesh.material);
      disposer.track(orientedGeo);
      cornerMeshes.get(getCornerKey(side, axle))!.meshes.push(partMesh);
      mesh.parent?.remove(mesh);
      continue;
    }

    const buckets: Record<WheelCornerKey, number[]> = {
      front_left: [],
      front_right: [],
      rear_left: [],
      rear_right: []
    };

    const indexAttr = orientedGeo.index;
    const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

      v0.fromBufferAttribute(posAttr, i0);
      v1.fromBufferAttribute(posAttr, i1);
      v2.fromBufferAttribute(posAttr, i2);

      const cx = (v0.x + v1.x + v2.x) / 3;
      const cz = (v0.z + v1.z + v2.z) / 3;

      const side: Side = splitX
        ? cx < chassisCenter.x
          ? 'left'
          : 'right'
        : center.x < chassisCenter.x
          ? 'left'
          : 'right';
      const axle: AxleType = splitZ
        ? cz < chassisCenter.z
          ? 'front'
          : 'rear'
        : center.z < chassisCenter.z
          ? 'front'
          : 'rear';

      buckets[getCornerKey(side, axle)].push(i0, i1, i2);
    }

    for (const key of Object.keys(buckets) as WheelCornerKey[]) {
      const indices = buckets[key];
      if (indices.length === 0) continue;
      const partGeo = buildGeometryFromIndices(orientedGeo, indices);
      disposer.track(partGeo);
      const partMesh = new THREE.Mesh(partGeo, mesh.material);
      cornerMeshes.get(key)!.meshes.push(partMesh);
    }

    orientedGeo.dispose();
    mesh.parent?.remove(mesh);
  }

  const result: ModelWheelNode[] = [];
  for (const entry of cornerMeshes.values()) {
    if (entry.meshes.length === 0) continue;

    const cornerBox = new THREE.Box3();
    for (const m of entry.meshes) {
      m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox) {
        cornerBox.union(m.geometry.boundingBox);
      }
    }
    const pivot = new THREE.Vector3();
    cornerBox.getCenter(pivot);

    const steerGroup = new THREE.Group();
    steerGroup.name = `wheel_steer_${entry.axle}_${entry.side}`;
    steerGroup.position.copy(pivot);

    const spinGroup = new THREE.Group();
    spinGroup.name = `wheel_spin_${entry.axle}_${entry.side}`;
    steerGroup.add(spinGroup);

    for (const m of entry.meshes) {
      m.geometry.translate(-pivot.x, -pivot.y, -pivot.z);
      spinGroup.add(m);
    }

    orientGroup.add(steerGroup);
    result.push({
      side: entry.side,
      axle: entry.axle,
      steerGroup,
      spinGroup
    });
  }

  return result.length > 0 ? result : null;
}

function bindModelWheels(
  orientGroup: THREE.Group,
  modelRotatedPlus90: boolean,
  chassisCenter: THREE.Vector3,
  disposer: RenderDisposer
): { wheels: ModelWheelNode[]; spinAxis: 'x' | 'z'; spinSign: 1 | -1 } {
  // 0. Проверяем сплит объединённых колёсных мешей (например, ЗиУ-682Г-016.02)
  const splitWheels = splitAndBindWheelMeshesInOrient(orientGroup, chassisCenter, disposer);
  if (splitWheels) {
    return {
      wheels: splitWheels,
      spinAxis: 'x',
      spinSign: -1
    };
  }

  orientGroup.updateMatrixWorld(true);
  const wheelNodes: ModelWheelNode[] = [];

  // 1. Ищем составные колёса tyre/rim (структура Quaternius / toftoy bus.glb)
  const tyreOrRimMeshes: THREE.Object3D[] = [];
  const namedWheelNodes: THREE.Object3D[] = [];

  orientGroup.traverse((obj) => {
    if (obj === orientGroup) return;
    const lower = obj.name.toLowerCase();
    if (
      lower === 'tyre' ||
      lower === 'rim' ||
      lower.startsWith('tyre') ||
      lower.startsWith('rim')
    ) {
      tyreOrRimMeshes.push(obj);
    } else if (
      lower.startsWith('wheel_') ||
      lower.startsWith('wheel-') ||
      /^wheel\d+$/.test(lower)
    ) {
      namedWheelNodes.push(obj);
    }
  });

  if (tyreOrRimMeshes.length >= 4) {
    const clusters: Array<{ pos: THREE.Vector3; members: THREE.Object3D[] }> = [];
    for (const m of tyreOrRimMeshes) {
      const existing = clusters.find(
        (c) =>
          Math.abs(c.pos.x - m.position.x) < 0.15 &&
          Math.abs(c.pos.z - m.position.z) < 0.15
      );
      if (existing) {
        existing.members.push(m);
      } else {
        clusters.push({ pos: m.position.clone(), members: [m] });
      }
    }

    for (const c of clusters) {
      const parent = c.members[0]!.parent;
      if (!parent) continue;

      const steerGroup = new THREE.Group();
      steerGroup.position.copy(c.pos);
      const spinGroup = new THREE.Group();
      steerGroup.add(spinGroup);
      parent.add(steerGroup);

      for (const m of c.members) {
        m.position.sub(c.pos);
        spinGroup.add(m);
      }

      const worldLike = c.pos
        .clone()
        .applyQuaternion(orientGroup.children[0]?.quaternion ?? new THREE.Quaternion());
      const side: Side = worldLike.x < 0 ? 'left' : 'right';
      const axle: AxleType = worldLike.z < 0 ? 'front' : 'rear';
      wheelNodes.push({ side, axle, steerGroup, spinGroup });
    }

    return {
      wheels: wheelNodes,
      spinAxis: modelRotatedPlus90 ? 'z' : 'x',
      spinSign: -1
    };
  }

  // 2. Общий случай: отдельные узлы wheel_FL, wheel_FR, wheel_RL, wheel_RR, wheel_1..4
  if (namedWheelNodes.length > 0) {
    for (const wn of namedWheelNodes) {
      const parent = wn.parent;
      if (!parent) continue;

      const steerGroup = new THREE.Group();
      steerGroup.position.copy(wn.position);
      const spinGroup = new THREE.Group();
      steerGroup.add(spinGroup);
      parent.add(steerGroup);

      wn.position.set(0, 0, 0);
      spinGroup.add(wn);

      const posInOrient = steerGroup.position.clone();
      if (orientGroup.children[0]) {
        posInOrient.applyQuaternion(orientGroup.children[0].quaternion);
      }
      const { side, axle } = classifyWheelByNameOrPos(wn.name, posInOrient);
      wheelNodes.push({ side, axle, steerGroup, spinGroup });
    }
  }

  return {
    wheels: wheelNodes,
    spinAxis: modelRotatedPlus90 ? 'z' : 'x',
    spinSign: -1
  };
}

function isNamedDoorNode(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes('door') || lower.includes('dver') || lower.includes('entry');
}

function bindModelDoors(
  orientGroup: THREE.Group,
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): ModelDoorNode[] {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  // 1. Проверяем явные именованные узлы дверей (door / dver / entry)
  const namedDoors: THREE.Object3D[] = [];
  orientGroup.traverse((obj) => {
    if (obj !== orientGroup && isNamedDoorNode(obj.name)) {
      namedDoors.push(obj);
    }
  });

  if (namedDoors.length > 0) {
    const entries: Array<{ z: number; obj: THREE.Object3D; box: THREE.Box3 }> = [];
    for (const obj of namedDoors) {
      const box = new THREE.Box3().setFromObject(obj);
      const center = new THREE.Vector3();
      box.getCenter(center);
      entries.push({ z: center.z, obj, box });
    }
    entries.sort((a, b) => a.z - b.z);

    const doorNodes: ModelDoorNode[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const parent = entry.obj.parent;
      if (!parent) continue;
      const group = new THREE.Group();
      group.name = `model-door-${i}`;
      group.position.copy(entry.obj.position);
      parent.add(group);
      entry.obj.position.set(0, 0, 0);
      group.add(entry.obj);

      const size = new THREE.Vector3();
      entry.box.getSize(size);
      const cfgWidth = vehicleCfg.cabin.doors[i]?.width ?? 1.2;
      doorNodes.push({
        index: i,
        leafId: entry.obj.name || `door_${i}`,
        group,
        closedX: group.position.x,
        closedY: group.position.y,
        closedZ: group.position.z,
        widthM: Math.max(0.6, Math.min(size.z / Math.max(0.1, orientGroup.scale.z), cfgWidth * 1.4)),
        slideDir: 1,
        slideDistM: Math.max(0.55, cfgWidth * 0.65)
      });
    }
    if (doorNodes.length > 0) return doorNodes;
  }

  // 2. Разрезание Object_21 (R1.0) + вставок (.011 на X >= 1.22) на 5 отдельных створок в 3 проёмах:
  //    - передняя (1 створка)
  //    - средняя (2 створки, разъезжаются в -Z и +Z)
  //    - задняя (2 створки, разъезжаются в -Z и +Z)
  const doorLeafSpecs: ReadonlyArray<{
    readonly doorIndex: number;
    readonly leafId: string;
    readonly minZ: number;
    readonly maxZ: number;
    readonly slideDir: 1 | -1;
    readonly slideDistM: number;
  }> = [
    { doorIndex: 0, leafId: 'door_front', minZ: -5.2, maxZ: -3.7, slideDir: 1, slideDistM: 0.62 },
    { doorIndex: 1, leafId: 'door_mid_left', minZ: -1.4, maxZ: -0.15, slideDir: -1, slideDistM: 0.68 },
    { doorIndex: 1, leafId: 'door_mid_right', minZ: -0.15, maxZ: 1.0, slideDir: 1, slideDistM: 0.68 },
    { doorIndex: 2, leafId: 'door_rear_left', minZ: 3.8, maxZ: 4.975, slideDir: -1, slideDistM: 0.68 },
    { doorIndex: 2, leafId: 'door_rear_right', minZ: 4.975, maxZ: 6.1, slideDir: 1, slideDistM: 0.68 }
  ];

  const doorBuckets: Array<THREE.Mesh[]> = doorLeafSpecs.map(() => []);
  const candidateMeshes: THREE.Mesh[] = [];
  orientGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const matNames = getMaterialNames(obj);
    if (matNames.some((m) => m === 'r1.0' || m === '.011')) {
      candidateMeshes.push(obj);
    }
  });

  if (candidateMeshes.length === 0) return [];

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();

  for (const mesh of candidateMeshes) {
    const matNames = getMaterialNames(mesh);
    const isDoorPanelMat = matNames.includes('r1.0');
    const toOrient = invOrientWorld.clone().multiply(mesh.matrixWorld);
    const orientedGeo = mesh.geometry.clone();
    orientedGeo.applyMatrix4(toOrient);
    orientedGeo.computeBoundingBox();

    const posAttr = orientedGeo.attributes['position'] as THREE.BufferAttribute | undefined;
    if (!posAttr || !orientedGeo.boundingBox) {
      orientedGeo.dispose();
      continue;
    }

    // Для .011 пропускаем меши, у которых вообще нет вершин на правом борту x >= 1.22
    if (!isDoorPanelMat && orientedGeo.boundingBox.max.x < 1.22) {
      orientedGeo.dispose();
      continue;
    }

    const triBuckets: number[][] = doorLeafSpecs.map(() => []);
    const restIndices: number[] = [];

    const indexAttr = orientedGeo.index;
    const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;

      v0.fromBufferAttribute(posAttr, i0);
      v1.fromBufferAttribute(posAttr, i1);
      v2.fromBufferAttribute(posAttr, i2);

      const cx = (v0.x + v1.x + v2.x) / 3;
      const cz = (v0.z + v1.z + v2.z) / 3;

      let matchedLeaf = -1;
      if (isDoorPanelMat || cx >= 1.22) {
        for (let lIdx = 0; lIdx < doorLeafSpecs.length; lIdx++) {
          const spec = doorLeafSpecs[lIdx]!;
          if (cz >= spec.minZ && cz < spec.maxZ) {
            matchedLeaf = lIdx;
            break;
          }
        }
      }

      if (matchedLeaf >= 0) {
        triBuckets[matchedLeaf]!.push(i0, i1, i2);
      } else {
        restIndices.push(i0, i1, i2);
      }
    }

    const extractedAny = triBuckets.some((b) => b.length > 0);
    if (!extractedAny) {
      orientedGeo.dispose();
      continue;
    }

    for (let lIdx = 0; lIdx < triBuckets.length; lIdx++) {
      const indices = triBuckets[lIdx]!;
      if (indices.length === 0) continue;
      const partGeo = buildGeometryFromIndices(orientedGeo, indices);
      disposer.track(partGeo);
      doorBuckets[lIdx]!.push(new THREE.Mesh(partGeo, mesh.material));
    }

    if (restIndices.length > 0) {
      const restGeo = buildGeometryFromIndices(orientedGeo, restIndices);
      disposer.track(restGeo);
      const restMesh = new THREE.Mesh(restGeo, mesh.material);
      restMesh.name = `${mesh.name}_body`;
      orientGroup.add(restMesh);
    }

    orientedGeo.dispose();
    mesh.parent?.remove(mesh);
  }

  const result: ModelDoorNode[] = [];
  for (let i = 0; i < doorBuckets.length; i++) {
    const meshes = doorBuckets[i]!;
    const spec = doorLeafSpecs[i]!;
    if (meshes.length === 0) continue;

    const doorBox = new THREE.Box3();
    for (const m of meshes) {
      m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox) {
        doorBox.union(m.geometry.boundingBox);
      }
    }
    const pivot = new THREE.Vector3();
    const size = new THREE.Vector3();
    doorBox.getCenter(pivot);
    doorBox.getSize(size);

    const group = new THREE.Group();
    group.name = spec.leafId;
    group.position.copy(pivot);

    // Группируем меши внутри створки по материалу (.011 x2 -> 1)
    const doorByMat = new Map<THREE.Material, THREE.Mesh[]>();
    for (const m of meshes) {
      m.geometry.translate(-pivot.x, -pivot.y, -pivot.z);
      const mat = m.material as THREE.Material;
      const bucket = doorByMat.get(mat);
      if (bucket) bucket.push(m);
      else doorByMat.set(mat, [m]);
    }

    for (const [mat, bucket] of doorByMat.entries()) {
      if (bucket.length < 2) {
        group.add(bucket[0]!);
        continue;
      }
      const keepUv = bucket.every((m) => Boolean(m.geometry.getAttribute('uv')));
      const identity = new THREE.Matrix4();
      const geos = bucket.map((m) => normalizeGeometryForMerge(m.geometry, identity, keepUv));
      const merged = mergeGeometries(geos, false);
      for (const g of geos) g.dispose();
      if (merged) {
        disposer.track(merged);
        group.add(new THREE.Mesh(merged, mat));
      } else {
        for (const m of bucket) group.add(m);
      }
    }

    orientGroup.add(group);
    result.push({
      index: spec.doorIndex,
      leafId: spec.leafId,
      group,
      closedX: pivot.x,
      closedY: pivot.y,
      closedZ: pivot.z,
      widthM: Math.max(0.4, size.z),
      slideDir: spec.slideDir,
      slideDistM: spec.slideDistM
    });
  }

  return result;
}

/**
 * Выделяет рулевое колесо (Object_6, материал .010) в отдельный pivot с реальным наклоном рулевой колонки.
 */
function bindModelSteeringWheel(
  orientGroup: THREE.Group,
  disposer: RenderDisposer
): ModelSteeringWheelNode | null {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  let target: THREE.Mesh | null = null;
  orientGroup.traverse((obj) => {
    if (target || !(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const lowerName = obj.name.toLowerCase();
    const matNames = getMaterialNames(obj);
    if (
      lowerName.includes('steering') ||
      lowerName === 'object_6' ||
      matNames.includes('.010')
    ) {
      target = obj;
    }
  });

  if (!target) return null;
  const wheelMesh = target as THREE.Mesh;

  const toOrient = invOrientWorld.clone().multiply(wheelMesh.matrixWorld);
  const orientedGeo = wheelMesh.geometry.clone();
  orientedGeo.applyMatrix4(toOrient);
  orientedGeo.computeBoundingBox();
  if (!orientedGeo.boundingBox) {
    orientedGeo.dispose();
    return null;
  }

  const pivotPos = new THREE.Vector3();
  orientedGeo.boundingBox.getCenter(pivotPos);

  const posAttr = orientedGeo.attributes['position'] as THREE.BufferAttribute | undefined;
  let minY = Infinity;
  let maxY = -Infinity;
  let zAtMinY = pivotPos.z;
  let zAtMaxY = pivotPos.z;
  if (posAttr) {
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      v.fromBufferAttribute(posAttr, i);
      if (v.y < minY) {
        minY = v.y;
        zAtMinY = v.z;
      }
      if (v.y > maxY) {
        maxY = v.y;
        zAtMaxY = v.z;
      }
    }
  }

  // Ось рулевой колонки перпендикулярна плоскости обода (смотрит вверх-назад на водителя)
  const tiltRad = Math.atan2(Math.max(0.01, maxY - minY), Math.max(0.01, zAtMinY - zAtMaxY));
  const axis = new THREE.Vector3(0, Math.cos(tiltRad), Math.sin(tiltRad)).normalize();

  orientedGeo.translate(-pivotPos.x, -pivotPos.y, -pivotPos.z);
  disposer.track(orientedGeo);

  const pivot = new THREE.Group();
  pivot.name = 'steering-wheel-pivot';
  pivot.position.copy(pivotPos);

  const clonedMesh = new THREE.Mesh(orientedGeo, wheelMesh.material);
  clonedMesh.name = 'steering-wheel-mesh';
  pivot.add(clonedMesh);

  wheelMesh.parent?.remove(wheelMesh);
  orientGroup.add(pivot);

  return { pivot, axis };
}

/**
 * Разделяет меши фар (Object_42 / .001) и поворотников (Object_43 / .002, Object_46 / .006)
 * по знаку X на левый и правый борт и клонирует материалы для независимого emissive.
 */
function splitMeshBySideX(
  mesh: THREE.Mesh,
  invOrientWorld: THREE.Matrix4,
  orientGroup: THREE.Group,
  disposer: RenderDisposer,
  leftName: string,
  rightName: string
): { leftMesh: THREE.Mesh | null; rightMesh: THREE.Mesh | null } {
  const toOrient = invOrientWorld.clone().multiply(mesh.matrixWorld);
  const orientedGeo = mesh.geometry.clone();
  orientedGeo.applyMatrix4(toOrient);
  orientedGeo.computeBoundingBox();

  const posAttr = orientedGeo.attributes['position'] as THREE.BufferAttribute | undefined;
  if (!posAttr) {
    orientedGeo.dispose();
    return { leftMesh: null, rightMesh: null };
  }

  const leftIndices: number[] = [];
  const rightIndices: number[] = [];
  const indexAttr = orientedGeo.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
    v0.fromBufferAttribute(posAttr, i0);
    v1.fromBufferAttribute(posAttr, i1);
    v2.fromBufferAttribute(posAttr, i2);
    const cx = (v0.x + v1.x + v2.x) / 3;
    if (cx < 0) leftIndices.push(i0, i1, i2);
    else rightIndices.push(i0, i1, i2);
  }

  const baseMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  let leftMesh: THREE.Mesh | null = null;
  let rightMesh: THREE.Mesh | null = null;

  if (leftIndices.length > 0 && baseMat) {
    const leftGeo = buildGeometryFromIndices(orientedGeo, leftIndices);
    const leftMat = disposer.track(baseMat.clone());
    disposer.track(leftGeo);
    leftMesh = new THREE.Mesh(leftGeo, leftMat);
    leftMesh.name = leftName;
    orientGroup.add(leftMesh);
  }
  if (rightIndices.length > 0 && baseMat) {
    const rightGeo = buildGeometryFromIndices(orientedGeo, rightIndices);
    const rightMat = disposer.track(baseMat.clone());
    disposer.track(rightGeo);
    rightMesh = new THREE.Mesh(rightGeo, rightMat);
    rightMesh.name = rightName;
    orientGroup.add(rightMesh);
  }

  orientedGeo.dispose();
  mesh.parent?.remove(mesh);
  return { leftMesh, rightMesh };
}

function bindModelLights(
  orientGroup: THREE.Group,
  disposer: RenderDisposer
): {
  headlightMeshes: THREE.Mesh[];
  headlightPositions: { left: THREE.Vector3; right: THREE.Vector3 } | null;
  turnLeftMeshes: THREE.Mesh[];
  turnRightMeshes: THREE.Mesh[];
} {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  const headlightMeshes: THREE.Mesh[] = [];
  const turnLeftMeshes: THREE.Mesh[] = [];
  const turnRightMeshes: THREE.Mesh[] = [];

  const toProcess: Array<{ mesh: THREE.Mesh; kind: 'headlight' | 'turn_front' | 'turn_rear' }> = [];
  orientGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const matNames = getMaterialNames(obj);
    const lowerName = obj.name.toLowerCase();
    if (matNames.includes('.001') || lowerName === 'object_42') {
      toProcess.push({ mesh: obj, kind: 'headlight' });
    } else if (matNames.includes('.002') || lowerName === 'object_43') {
      toProcess.push({ mesh: obj, kind: 'turn_front' });
    } else if (matNames.includes('.006') || lowerName === 'object_46') {
      toProcess.push({ mesh: obj, kind: 'turn_rear' });
    } else if (lowerName.includes('turn_left')) {
      turnLeftMeshes.push(obj);
    } else if (lowerName.includes('turn_right')) {
      turnRightMeshes.push(obj);
    } else if (lowerName.includes('headlight')) {
      headlightMeshes.push(obj);
    }
  });

  let leftHeadlightPos: THREE.Vector3 | null = null;
  let rightHeadlightPos: THREE.Vector3 | null = null;

  for (const item of toProcess) {
    if (item.kind === 'headlight') {
      const { leftMesh, rightMesh } = splitMeshBySideX(
        item.mesh,
        invOrientWorld,
        orientGroup,
        disposer,
        'model-headlight-left',
        'model-headlight-right'
      );
      if (leftMesh) {
        headlightMeshes.push(leftMesh);
        leftMesh.geometry.computeBoundingBox();
        if (leftMesh.geometry.boundingBox) {
          const c = new THREE.Vector3();
          leftMesh.geometry.boundingBox.getCenter(c);
          leftHeadlightPos = c
            .multiply(orientGroup.scale)
            .add(orientGroup.position);
        }
      }
      if (rightMesh) {
        headlightMeshes.push(rightMesh);
        rightMesh.geometry.computeBoundingBox();
        if (rightMesh.geometry.boundingBox) {
          const c = new THREE.Vector3();
          rightMesh.geometry.boundingBox.getCenter(c);
          rightHeadlightPos = c
            .multiply(orientGroup.scale)
            .add(orientGroup.position);
        }
      }
    } else {
      const { leftMesh, rightMesh } = splitMeshBySideX(
        item.mesh,
        invOrientWorld,
        orientGroup,
        disposer,
        `model-${item.kind}-left`,
        `model-${item.kind}-right`
      );
      if (leftMesh) turnLeftMeshes.push(leftMesh);
      if (rightMesh) turnRightMeshes.push(rightMesh);
    }
  }

  return {
    headlightMeshes,
    headlightPositions:
      leftHeadlightPos && rightHeadlightPos
        ? { left: leftHeadlightPos, right: rightHeadlightPos }
        : null,
    turnLeftMeshes,
    turnRightMeshes
  };
}

function isStaticShadowCaster(mesh: THREE.Mesh, dynamicRoots: ReadonlySet<THREE.Object3D>): boolean {
  let curr: THREE.Object3D | null = mesh;
  let insideDynamic = false;
  while (curr) {
    if (dynamicRoots.has(curr)) {
      insideDynamic = true;
      break;
    }
    curr = curr.parent;
  }

  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const matName = (mats[0]?.name ?? '').toLowerCase();

  if (insideDynamic) {
    // Внутри динамики (колёса и двери) тени отбрасывают только крупные шины (кузов уже даёт тень).
    return matName === 'wheel_rf.1';
  }

  // На статичном кузове — только основной внешний корпус (chassis.0), без салона/сидений/приборки/стёкол.
  return matName.includes('chassis') || mesh.name === 'merged-body-chassis';
}

function normalizeGeometryForMerge(
  src: THREE.BufferGeometry,
  worldRelMat: THREE.Matrix4,
  keepUv: boolean,
  bakeColor?: THREE.Color
): THREE.BufferGeometry {
  const cloned = src.clone();
  cloned.applyMatrix4(worldRelMat);
  const nonIdx = cloned.index ? cloned.toNonIndexed() : cloned;
  if (nonIdx !== cloned) cloned.dispose();

  if (!nonIdx.getAttribute('normal')) {
    nonIdx.computeVertexNormals();
  }

  // Оставляем только стандартные атрибуты, чтобы mergeGeometries не падал на расходящихся каналах (uv1/tangent).
  const keepNames = new Set(['position', 'normal']);
  if (keepUv && nonIdx.getAttribute('uv')) {
    keepNames.add('uv');
  }
  for (const attrName of Object.keys(nonIdx.attributes)) {
    if (!keepNames.has(attrName)) {
      nonIdx.deleteAttribute(attrName);
    }
  }

  if (bakeColor) {
    const count = nonIdx.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = bakeColor.r;
      colors[i * 3 + 1] = bakeColor.g;
      colors[i * 3 + 2] = bakeColor.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  return nonIdx;
}

function mergeStaticBodyMeshes(
  orientGroup: THREE.Group,
  dynamicRoots: ReadonlySet<THREE.Object3D>,
  disposer: RenderDisposer
): void {
  orientGroup.updateMatrixWorld(true);
  const invOrient = new THREE.Matrix4().copy(orientGroup.matrixWorld).invert();

  const staticMeshes: THREE.Mesh[] = [];
  const collect = (obj: THREE.Object3D): void => {
    if (dynamicRoots.has(obj)) return;
    if (obj instanceof THREE.Mesh && obj.geometry && !Array.isArray(obj.material)) {
      staticMeshes.push(obj);
    }
    for (let i = 0; i < obj.children.length; i++) {
      collect(obj.children[i]!);
    }
  };
  for (let i = 0; i < orientGroup.children.length; i++) {
    collect(orientGroup.children[i]!);
  }

  // 1. Объединяем меши с одинаковым материалом (например, chassis.0 x6, .011 x3, piel x2, .008 x2)
  const byMat = new Map<THREE.Material, THREE.Mesh[]>();
  for (const m of staticMeshes) {
    const mat = m.material as THREE.Material;
    const list = byMat.get(mat);
    if (list) list.push(m);
    else byMat.set(mat, [m]);
  }

  const remainingAfterSameMat: THREE.Mesh[] = [];
  for (const [mat, list] of byMat.entries()) {
    if (list.length < 2) {
      remainingAfterSameMat.push(list[0]!);
      continue;
    }

    const keepUv = list.every((m) => Boolean(m.geometry.getAttribute('uv')));
    const geos = list.map((m) =>
      normalizeGeometryForMerge(m.geometry, invOrient.clone().multiply(m.matrixWorld), keepUv)
    );
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();

    if (!merged) {
      remainingAfterSameMat.push(...list);
      continue;
    }

    disposer.track(merged);
    const mergedMesh = new THREE.Mesh(merged, mat);
    const matLower = (mat.name ?? '').toLowerCase();
    mergedMesh.name = matLower.includes('chassis')
      ? 'merged-body-chassis'
      : `merged-body-${mat.name || 'mat'}`;
    orientGroup.add(mergedMesh);

    for (const old of list) {
      old.parent?.remove(old);
    }
    remainingAfterSameMat.push(mergedMesh);
  }

  // 2. Объединяем непрозрачные бестекстурные MeshStandardMaterial в 1 Mesh с vertexColors
  const solidPlainMeshes: THREE.Mesh[] = [];
  for (const m of remainingAfterSameMat) {
    const mat = m.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
    if (
      mat.transparent ||
      mat.opacity < 0.99 ||
      mat.map ||
      mat.normalMap ||
      mat.roughnessMap ||
      mat.metalnessMap ||
      mat.emissiveMap
    ) {
      continue;
    }
    const matLower = (mat.name ?? '').toLowerCase();
    if (matLower.includes('chassis')) continue;
    solidPlainMeshes.push(m);
  }

  if (solidPlainMeshes.length >= 2) {
    orientGroup.updateMatrixWorld(true);
    const geos = solidPlainMeshes.map((m) => {
      const mat = m.material as THREE.MeshStandardMaterial;
      return normalizeGeometryForMerge(
        m.geometry,
        invOrient.clone().multiply(m.matrixWorld),
        false,
        mat.color
      );
    });
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();

    if (merged) {
      disposer.track(merged);
      const solidMat = disposer.track(
        new THREE.MeshStandardMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.55,
          metalness: 0.0
        })
      );
      const solidMesh = new THREE.Mesh(merged, solidMat);
      solidMesh.name = 'merged-body-solid-colors';
      orientGroup.add(solidMesh);
      for (const old of solidPlainMeshes) {
        old.parent?.remove(old);
      }
    }
  }
}

/**
 * Выравнивает загруженную сцену glTF под координаты симулятора (-Z вперёд, +X право,
 * Y=0 контакт с дорогой), масштабирует под TrolleybusConfig и привязывает узлы колёс.
 */
export function prepareLoadedVehicleScene(
  rawScene: THREE.Object3D,
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): LoadedVehicleModel {
  trackSceneResources(rawScene, disposer);
  removeStaticPolesAndArtifacts(rawScene);

  // Определяем ориентацию исходной модели по её Box3
  rawScene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(rawScene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const orientGroup = new THREE.Group();
  orientGroup.name = 'loaded-vehicle-orient';

  let rotatedPlus90 = false;
  if (rawSize.x > rawSize.z * 1.35) {
    // Модель вытянута вдоль X (+X вперёд): поворачиваем на +90° вокруг Y -> -Z вперёд
    rawScene.rotation.y = Math.PI * 0.5;
    rotatedPlus90 = true;
  }
  orientGroup.add(rawScene);
  orientGroup.updateMatrixWorld(true);

  const orientedBox = new THREE.Box3().setFromObject(orientGroup);
  const orientedSize = new THREE.Vector3();
  const orientedCenter = new THREE.Vector3();
  orientedBox.getSize(orientedSize);
  orientedBox.getCenter(orientedCenter);

  const dim = vehicleCfg.dimensions;
  const scaleZ = orientedSize.z > 0.01 ? dim.length / orientedSize.z : 1;
  // Сохраняем пропорции кузова (зеркала могут расширять общий Box3.x до ~3.2 м)
  const scaleX =
    orientedSize.x * scaleZ > dim.width * 1.4
      ? (dim.width * 1.25) / orientedSize.x
      : scaleZ;
  const scaleY =
    orientedSize.y * scaleZ > dim.height * 1.25
      ? dim.height / orientedSize.y
      : scaleZ;

  const frontZ = dim.frontAxleZ - dim.frontOverhang;
  const rearZ = dim.rearAxleZ + dim.rearOverhang;
  const targetCenterZ = (frontZ + rearZ) * 0.5;
  const targetCenterX = (dim.leftSideX + dim.rightSideX) * 0.5;

  const rootGroup = new THREE.Group();
  rootGroup.name = 'loaded-trolleybus-model';
  orientGroup.scale.set(scaleX, scaleY, scaleZ);
  orientGroup.position.set(
    targetCenterX - orientedCenter.x * scaleX,
    -orientedBox.min.y * scaleY,
    targetCenterZ - orientedCenter.z * scaleZ
  );
  rootGroup.add(orientGroup);

  const bound = bindModelWheels(orientGroup, rotatedPlus90, orientedCenter, disposer);
  const boundDoors = bindModelDoors(orientGroup, vehicleCfg, disposer);
  const steeringWheel = bindModelSteeringWheel(orientGroup, disposer);
  const lights = bindModelLights(orientGroup, disposer);

  const dynamicRoots = new Set<THREE.Object3D>();
  for (const w of bound.wheels) dynamicRoots.add(w.steerGroup);
  for (const d of boundDoors) dynamicRoots.add(d.group);
  if (steeringWheel) dynamicRoots.add(steeringWheel.pivot);
  for (const hm of lights.headlightMeshes) dynamicRoots.add(hm);
  for (const tl of lights.turnLeftMeshes) dynamicRoots.add(tl);
  for (const tr of lights.turnRightMeshes) dynamicRoots.add(tr);

  mergeStaticBodyMeshes(orientGroup, dynamicRoots, disposer);

  rootGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = isStaticShadowCaster(obj, dynamicRoots);
      obj.receiveShadow = true;
    }
  });

  return {
    group: rootGroup,
    wheels: bound.wheels,
    doors: boundDoors,
    steeringWheel,
    headlightMeshes: lights.headlightMeshes,
    headlightPositions: lights.headlightPositions,
    turnLeftMeshes: lights.turnLeftMeshes,
    turnRightMeshes: lights.turnRightMeshes,
    spinAxis: bound.spinAxis,
    spinSign: bound.spinSign
  };
}

/**
 * Асинхронно загружает GLB/GLTF-модель троллейбуса/автобуса.
 * При ошибке (или в headless Node) возвращает null (работает fallback).
 */
export async function loadVehicleModel(
  url: string,
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): Promise<LoadedVehicleModel | null> {
  if (
    typeof window === 'undefined' ||
    typeof fetch === 'undefined' ||
    typeof window.location === 'undefined'
  ) {
    return null;
  }

  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    if (!gltf.scene) return null;
    return prepareLoadedVehicleScene(gltf.scene, vehicleCfg, disposer);
  } catch (err) {
    console.warn(`[TrolleybusVisual] Не удалось загрузить 3D-модель (${url}), используется запасной кузов:`, err);
    return null;
  }
}
