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

export interface LiveryMaterialsTarget {
  readonly bodyMain: readonly THREE.MeshStandardMaterial[];
  readonly skirtAccent: readonly THREE.MeshStandardMaterial[];
}

/** Привязанная штанга из GLB-модели: монтируется у основания (leftBase/rightBase). */
export interface ModelPoleMount {
  /** Группа-основание в кадре шасси; вращается от base к shoe. */
  readonly mount: THREE.Group;
  /** Направление «основание → наконечник» штанги в покое (кадр шасси). */
  readonly restDir: THREE.Vector3;
  /**
   * Для моделей с extras.role: группа-«растяжка» вдоль restDir. Геометрия
   * штанги приведена к единичной длине вдоль restDir; рендер задаёт
   * scale.y = фактическое расстояние base→shoe, так что наконечник всегда
   * лежит на проводе независимо от длины штанги в модели.
   */
  readonly stretch: THREE.Group | null;
}

export interface LoadedVehicleModel {
  readonly group: THREE.Group;
  /** [left, right]; обе null → работают процедурные штанги. */
  readonly poleMounts?: readonly [ModelPoleMount | null, ModelPoleMount | null];
  readonly wheels: readonly ModelWheelNode[];
  readonly doors: readonly ModelDoorNode[];
  readonly steeringWheel: ModelSteeringWheelNode | null;
  readonly headlightMeshes: readonly THREE.Mesh[];
  readonly headlightPositions: { readonly left: THREE.Vector3; readonly right: THREE.Vector3 } | null;
  readonly turnLeftMeshes: readonly THREE.Mesh[];
  readonly turnRightMeshes: readonly THREE.Mesh[];
  readonly brakeLightMeshes: readonly THREE.Mesh[];
  /** Габаритные огни (role=tail): горят вместе с фарами, красным. */
  readonly tailLightMeshes: readonly THREE.Mesh[];
  readonly mirrorMeshes?: {
    readonly left: THREE.Mesh | null;
    readonly right: THREE.Mesh | null;
  };
  readonly liveryMaterials?: LiveryMaterialsTarget;
  readonly meshNames: readonly string[];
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
    lowerName.includes('pantograph') ||
    lowerName.startsWith('tros_')
  ) {
    return true;
  }
  const matNames = getMaterialNames(obj);
  return matNames.some(
    (m) =>
      m.includes('shtanga') ||
      m.includes('trolley_pole') ||
      m.includes('pantograph') ||
      m === 'rr.0'
  );
}

function isWheelRelatedMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  if (!(obj instanceof THREE.Mesh) || !obj.geometry) return false;
  const lowerName = obj.name.toLowerCase();
  if (lowerName.includes('steering') || lowerName.includes('rul') || lowerName.includes('okn')) {
    return false;
  }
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
      m.startsWith('disk_evro') ||
      m === 'bruisel' ||
      m === 'osnowa' ||
      m === 'resina_01' ||
      m === 'protektor' ||
      m === 'obod' ||
      m === 'disk_01'
  );
}

function removeStaticPolesAndArtifacts(
  root: THREE.Object3D,
  protectedObjs?: ReadonlySet<THREE.Object3D>
): void {
  const toRemove: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj !== root && isStaticPoleOrArtifact(obj) && !protectedObjs?.has(obj)) {
      toRemove.push(obj);
    }
  });
  for (const obj of toRemove) {
    obj.parent?.remove(obj);
  }
}

/** Имена нод-штанг, которые можно привязать к физике PoleSimulation. */
const POLE_NODE_NAME_RE =
  /(shtanga|штанг|trolley_pole|pantograph|пантograph|багор|pole[_-]?(left|right|l|r)?|left[_-]?pole|right[_-]?pole)/i;

function findPoleNodes(root: THREE.Object3D): THREE.Object3D[] {
  // Модели с extras.role (trolleybus_all_models): ровно две ноды trolley_pole;
  // контейнер «Poles» в regex-поиске ниже давал бы 3 совпадения.
  const roleNodes = collectRoleNodes(root, 'trolley_pole');
  if (roleNodes.length > 0) return roleNodes.length === 2 ? roleNodes : [];
  const found: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj === root) return;
    if (POLE_NODE_NAME_RE.test(obj.name)) found.push(obj);
  });
  // Ровно две штанги (левая/правая); больше — не интерпретируем.
  return found.length === 2 ? found : [];
}

/** Роль ноды из glTF extras (userData после GLTFLoader): 'headlight', 'door_pivot', … */
function nodeRole(obj: THREE.Object3D): string | undefined {
  const role = (obj.userData as { role?: unknown } | undefined)?.role;
  return typeof role === 'string' ? role : undefined;
}

function nodeSide(obj: THREE.Object3D): 'left' | 'right' {
  const side = (obj.userData as { side?: unknown } | undefined)?.side;
  if (side === 'r' || side === 'right') return 'right';
  return 'left';
}

function collectRoleNodes(root: THREE.Object3D, role: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj !== root && nodeRole(obj) === role) out.push(obj);
  });
  return out;
}

function collectMeshesUnder(obj: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  obj.traverse((ch) => {
    if (ch instanceof THREE.Mesh && ch.geometry) out.push(ch);
  });
  return out;
}

/**
 * Убирает из загруженной сцены то, что ведёт симулятор сам: встроенные
 * KHR_lights_punctual (SpotLight/PointLight модели — иначе все шейдеры сцены
 * пересобираются под точечные источники), видимые конусы фар (role
 * headlight_beam) и дворники модели (анимируются процедурные).
 */
function stripEmbeddedSceneExtras(root: THREE.Object3D): void {
  const toRemove: THREE.Object3D[] = [];
  root.traverse((obj) => {
    if (obj instanceof THREE.Light) {
      toRemove.push(obj);
      return;
    }
    const role = nodeRole(obj);
    if (role === 'headlight_beam' || role === 'wiper' || role === 'punctual_light') {
      toRemove.push(obj);
    }
  });
  for (const obj of toRemove) obj.parent?.remove(obj);
}

/** Материал-«линза» (светится): не корпус фары и не кузовной металл. */
function isLightLensMaterial(mat: THREE.Material | undefined): boolean {
  const lower = (mat?.name ?? '').toLowerCase();
  return /lens|headlight|drl|indicator|brake|tail|glow|marker|revers/.test(lower);
}

/**
 * Нормали и антизеркальность: при отрицательном scale.x модель «в зеркале» —
 * переворачиваем в положительный масштаб и пересчитываем нормали.
 * Возвращает true, если зеркальность была исправлена.
 */
function normalizeModelGeometry(root: THREE.Object3D): boolean {
  let mirrored = false;
  if (root.scale.x < 0) {
    root.scale.x = Math.abs(root.scale.x);
    mirrored = true;
  }
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    if (mirrored || !obj.geometry.getAttribute('normal')) {
      obj.geometry.computeVertexNormals();
    }
  });
  return mirrored;
}

/**
 * Штанга модели с extras.role=trolley_pole: нода-пивот (например Pole_L_Pivot
 * на корме крыши, с наклоном «поднята» в самой ноде) и дочерние меши штанги
 * вдоль локальной оси. Геометрия пересчитывается в кадр пивота, ось штанги
 * выпрямляется вдоль +Y, основание ставится в 0, длина нормируется до 1 —
 * получаем mount на базе физики (leftBase/rightBase) с единичной штангой,
 * которую рендер растягивает до точки контакта (см. ModelPoleMount.stretch).
 */
function bindAlignedPoleMount(
  node: THREE.Object3D,
  rootGroup: THREE.Group,
  rootInv: THREE.Matrix4,
  base: THREE.Vector3,
  side: 'left' | 'right',
  disposer: RenderDisposer
): ModelPoleMount | null {
  const pivotLocal = rootInv.clone().multiply(node.matrixWorld);
  const pivotInv = pivotLocal.clone().invert();
  const parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[] }> = [];
  const box = new THREE.Box3();
  for (const ch of collectMeshesUnder(node)) {
    const rel = pivotInv.clone().multiply(rootInv).multiply(ch.matrixWorld);
    const geo = ch.geometry.clone();
    geo.applyMatrix4(rel);
    geo.computeBoundingBox();
    if (geo.boundingBox) box.union(geo.boundingBox);
    disposer.track(geo);
    parts.push({ geo, mat: ch.material });
  }
  if (parts.length === 0 || box.isEmpty()) return null;

  // Ось штанги — наибольшая сторона плотного габарита в кадре пивота
  // (геометрия штанги у таких моделей идёт вдоль локальной оси, наклон
  // «поднята» задан поворотом самого пивота).
  const size = new THREE.Vector3();
  box.getSize(size);
  let axis: THREE.Vector3;
  if (size.z >= size.x && size.z >= size.y) axis = new THREE.Vector3(0, 0, 1);
  else if (size.y >= size.x) axis = new THREE.Vector3(0, 1, 0);
  else axis = new THREE.Vector3(1, 0, 0);
  // Наконечник — дальний от начала координат конец вдоль оси.
  const alongMax = box.max.dot(axis);
  const alongMin = box.min.dot(axis);
  if (Math.abs(alongMax) < Math.abs(alongMin)) axis.negate();
  const q = new THREE.Quaternion().setFromUnitVectors(axis, new THREE.Vector3(0, 1, 0));
  const rot = new THREE.Matrix4().makeRotationFromQuaternion(q);
  for (const part of parts) {
    part.geo.applyMatrix4(rot);
    part.geo.computeBoundingBox();
  }
  // Теперь штанга идёт вдоль +Y: основание — конец, ближайший к 0.
  const rotated = new THREE.Box3();
  for (const part of parts) if (part.geo.boundingBox) rotated.union(part.geo.boundingBox);
  const yBase = Math.abs(rotated.min.y) < Math.abs(rotated.max.y) ? rotated.min.y : rotated.max.y;
  const lengthM = rotated.max.y - rotated.min.y;
  if (lengthM < 0.5) return null;
  const norm = new THREE.Matrix4()
    .makeScale(1, 1 / lengthM, 1)
    .multiply(new THREE.Matrix4().makeTranslation(0, -yBase, 0));

  const mount = new THREE.Group();
  mount.name = `model-pole-${side}`;
  mount.position.copy(base);
  const stretch = new THREE.Group();
  stretch.name = `model-pole-stretch-${side}`;
  mount.add(stretch);
  for (const part of parts) {
    part.geo.applyMatrix4(norm);
    const m = new THREE.Mesh(part.geo, part.mat);
    m.name = `model-pole-rod-${side}`;
    m.castShadow = true;
    stretch.add(m);
  }
  rootGroup.add(mount);
  node.removeFromParent();
  return { mount, restDir: new THREE.Vector3(0, 1, 0), stretch };
}

/**
 * Привязка нод-штанг из GLB к физике: каждая штанга получает mount-группу
 * у основания (leftBase/rightBase кадра шасси) и направление restDir
 * «основание → наконечник» в покое. Дальше рендер вращает mount от base к shoe.
 * Возвращает [left, right]; если ноды не найдены — [null, null] (процедурные штанги).
 */
function bindModelPoles(
  rootGroup: THREE.Group,
  poleNodes: readonly THREE.Object3D[],
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): [ModelPoleMount | null, ModelPoleMount | null] {
  if (poleNodes.length !== 2) return [null, null];
  rootGroup.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(rootGroup.matrixWorld).invert();

  type Side = 'left' | 'right';
  const assigned: Partial<Record<Side, THREE.Object3D>> = {};
  for (const node of poleNodes) {
    const low = node.name.toLowerCase();
    let side: Side | null = null;
    if (/(left|лева|лев)/.test(low)) side = 'left';
    else if (/(right|прав)/.test(low)) side = 'right';
    if (!side) {
      // Ориентир: левая штанга при X < 0 (см. комментарий к основаниям в trolleybus-mesh).
      const box = new THREE.Box3().setFromObject(node).applyMatrix4(rootInv);
      const c = new THREE.Vector3();
      box.getCenter(c);
      side = c.x < 0 ? 'left' : 'right';
    }
    if (!assigned[side]) assigned[side] = node;
  }
  const leftNode = assigned.left ?? null;
  const rightNode = assigned.right ?? null;
  if (!leftNode || !rightNode) return [null, null];

  const bases: Record<Side, THREE.Vector3> = {
    left: new THREE.Vector3(
      vehicleCfg.poles.leftBase.x,
      vehicleCfg.poles.leftBase.y,
      vehicleCfg.poles.leftBase.z
    ),
    right: new THREE.Vector3(
      vehicleCfg.poles.rightBase.x,
      vehicleCfg.poles.rightBase.y,
      vehicleCfg.poles.rightBase.z
    )
  };

  const result: [ModelPoleMount | null, ModelPoleMount | null] = [null, null];
  for (const [idx, node] of ([leftNode, rightNode] as const).entries()) {
    const side: Side = idx === 0 ? 'left' : 'right';
    const base = bases[side];

    // Модели с extras.role: штанга — пивот на своей базе (корма/центр крыши)
    // с наклоном в ноде; выпрямляем и нормируем (см. bindAlignedPoleMount).
    if (nodeRole(node) === 'trolley_pole') {
      result[idx] = bindAlignedPoleMount(node, rootGroup, rootInv, base, side, disposer);
      continue;
    }

    // Мировая матрица ноды → локальная в кадре rootGroup.
    const world = node.matrixWorld.clone();
    const local = rootInv.clone().multiply(world);

    const mount = new THREE.Group();
    mount.name = `model-pole-${side}`;
    mount.position.copy(base);
    rootGroup.add(mount);

    // Репarent с сохранением внешнего вида: node.matrix = translate(-base) * local.
    node.removeFromParent();
    mount.add(node);
    const keep = new THREE.Matrix4().makeTranslation(-base.x, -base.y, -base.z).multiply(local);
    keep.decompose(node.position, node.quaternion, node.scale);

    // restDir: дальний угол габарита штанги от основания (в кадре mount).
    rootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(node).applyMatrix4(
      new THREE.Matrix4().copy(mount.matrixWorld).invert()
    );
    const corners: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
      }
    }
    let tip = corners[0]!;
    let best = -Infinity;
    for (const c of corners) {
      const d = c.lengthSq();
      if (d > best) {
        best = d;
        tip = c;
      }
    }
    if (tip.lengthSq() < 1e-6) return [null, null];
    const restDir = tip.clone().normalize();
    result[idx] = { mount, restDir, stretch: null };
  }
  return result;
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

  // Средняя (ведущая) ось сочленённых моделей (Wheel_Spin_ML/MR) не рулит —
  // относим к задней оси, даже если она стоит чуть впереди центра.
  if (lower.includes('_ml') || lower.includes('middle_left')) {
    side = 'left';
    axle = 'rear';
  } else if (lower.includes('_mr') || lower.includes('middle_right')) {
    side = 'right';
    axle = 'rear';
  } else if (
    lower.includes('fl') ||
    lower.includes('front_left') ||
    lower.includes('wheel_1')
  ) {
    side = 'left';
    axle = 'front';
  } else if (
    lower.includes('fr') ||
    lower.includes('front_right') ||
    lower.includes('wheel_2')
  ) {
    side = 'right';
    axle = 'front';
  } else if (
    lower.includes('rl') ||
    lower.includes('rear_left') ||
    lower.includes('wheel_3')
  ) {
    side = 'left';
    axle = 'rear';
  } else if (
    lower.includes('rr') ||
    lower.includes('rear_right') ||
    lower.includes('wheel_4')
  ) {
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
  // или составные колёса из материалов/именных деталей (bruisel/osnowa/resina_01/obod/disk_01)
  let hasCombinedMesh = false;
  let hasPartMaterialWheel = false;
  const tmpBox = new THREE.Box3();
  const tmpSize = new THREE.Vector3();
  for (const mesh of wheelMeshes) {
    tmpBox.setFromObject(mesh);
    tmpBox.getSize(tmpSize);
    if (tmpSize.x > 1.2 || tmpSize.z > 1.5) {
      hasCombinedMesh = true;
      break;
    }
    const mats = getMaterialNames(mesh);
    if (
      mats.some(
        (m) =>
          m === 'bruisel' ||
          m === 'osnowa' ||
          m === 'resina_01' ||
          m === 'protektor' ||
          m === 'obod' ||
          m === 'disk_01'
      )
    ) {
      hasPartMaterialWheel = true;
    }
  }
  if (!hasCombinedMesh && !hasPartMaterialWheel) return null;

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

/**
 * Колёса моделей с extras.role: нода wheel_steer_pivot (поворотная цапфа,
 * напр. Wheel_Steer_FL) → steerGroup ровно в её позиции; дочерняя wheel_spin
 * (Wheel_Spin_FL) → spinGroup в её позиции (у сочленённого 280T средняя ось
 * ML/MR — wheel_spin без цапфы, тогда steer = spin). Меши колеса переносятся
 * в кадр orientGroup и сдвигаются на −spinPos. Возвращает null, если ролей нет
 * (тогда работает общий путь по именам).
 */
function bindModelWheelsByRoles(
  orientGroup: THREE.Group,
  disposer: RenderDisposer
): { wheels: ModelWheelNode[]; spinAxis: 'x'; spinSign: -1 } | null {
  const spinNodes = collectRoleNodes(orientGroup, 'wheel_spin');
  if (spinNodes.length === 0) return null;
  orientGroup.updateMatrixWorld(true);
  const invOrient = orientGroup.matrixWorld.clone().invert();

  // Каждая нода wheel_spin — своё колесо. Цапфа (wheel_steer_pivot) задаёт
  // точку поворота; у задних колёс моделей без задней управляемой оси цапфы
  // нет (Wheel_Spin_RL/RR лежат прямо под «Wheels») — тогда steer = spin.
  // Одну цапфу убираем из иерархии один раз, после всех её колёс.
  const removedSteers = new Set<THREE.Object3D>();
  const wheels: ModelWheelNode[] = [];
  for (const spinNode of spinNodes) {
    let steerNode: THREE.Object3D | null = null;
    let p: THREE.Object3D | null = spinNode.parent;
    while (p && p !== orientGroup) {
      if (nodeRole(p) === 'wheel_steer_pivot') {
        steerNode = p;
        break;
      }
      p = p.parent;
    }
    const refNode = steerNode ?? spinNode;
    const steerPos = new THREE.Vector3()
      .setFromMatrixPosition(refNode.matrixWorld)
      .applyMatrix4(invOrient);
    const spinPos = new THREE.Vector3()
      .setFromMatrixPosition(spinNode.matrixWorld)
      .applyMatrix4(invOrient);

    const steerGroup = new THREE.Group();
    steerGroup.name = `wheel_steer_${refNode.name}`;
    steerGroup.position.copy(steerPos);
    const spinGroup = new THREE.Group();
    spinGroup.name = `wheel_spin_${spinNode.name}`;
    spinGroup.position.copy(spinPos.clone().sub(steerPos));
    steerGroup.add(spinGroup);

    for (const ch of collectMeshesUnder(spinNode)) {
      const rel = invOrient.clone().multiply(ch.matrixWorld);
      const geo = ch.geometry.clone();
      geo.applyMatrix4(rel);
      geo.translate(-spinPos.x, -spinPos.y, -spinPos.z);
      disposer.track(geo);
      const moved = new THREE.Mesh(geo, ch.material);
      moved.name = ch.name;
      spinGroup.add(moved);
    }
    if (spinGroup.children.length === 0) continue;
    orientGroup.add(steerGroup);
    const { side, axle } = classifyWheelByNameOrPos(spinNode.name, steerPos);
    wheels.push({ side, axle, steerGroup, spinGroup });
    if (steerNode && !removedSteers.has(steerNode)) {
      removedSteers.add(steerNode);
    }
  }
  // Исходные ноды колёс больше не нужны (меши скопированы в spinGroup).
  for (const steerNode of removedSteers) steerNode.parent?.remove(steerNode);
  for (const spinNode of spinNodes) spinNode.parent?.remove(spinNode);
  return wheels.length > 0 ? { wheels, spinAxis: 'x', spinSign: -1 } : null;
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
    if (lower.includes('steering') || lower.includes('rul')) return;
    if (
      lower === 'tyre' ||
      lower === 'rim' ||
      lower.startsWith('tyre') ||
      lower.startsWith('rim')
    ) {
      tyreOrRimMeshes.push(obj);
    } else if (
      lower.includes('wheel') ||
      lower.includes('tyre') ||
      lower.includes('tire') ||
      lower.includes('колес')
    ) {
      // Берём верхний узел колеса (если его родитель уже не в списке)
      let p: THREE.Object3D | null = obj.parent;
      let ancestorIsWheel = false;
      while (p && p !== orientGroup) {
        const pl = p.name.toLowerCase();
        if (pl.includes('wheel') || pl.includes('tyre') || pl.includes('tire')) {
          ancestorIsWheel = true;
          break;
        }
        p = p.parent;
      }
      if (!ancestorIsWheel) {
        namedWheelNodes.push(obj);
      }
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

  // 2. Общий случай для внешних моделей: отдельные узлы wheel / tyre / tire
  if (namedWheelNodes.length > 0) {
    const invOrient = orientGroup.matrixWorld.clone().invert();
    for (const wn of namedWheelNodes) {
      const box = new THREE.Box3().setFromObject(wn);
      if (box.isEmpty()) continue;
      const worldCenter = new THREE.Vector3();
      box.getCenter(worldCenter);
      const orientCenter = worldCenter.clone().applyMatrix4(invOrient);

      // Оборачиваем меши узла в steerGroup/spinGroup с пивотом строго в центре колеса
      const steerGroup = new THREE.Group();
      steerGroup.name = `wheel_steer_${wn.name}`;
      steerGroup.position.copy(orientCenter);
      const spinGroup = new THREE.Group();
      spinGroup.name = `wheel_spin_${wn.name}`;
      steerGroup.add(spinGroup);

      const childMeshes: THREE.Mesh[] = [];
      wn.traverse((ch) => {
        if (ch instanceof THREE.Mesh && ch.geometry) childMeshes.push(ch);
      });
      for (const ch of childMeshes) {
        const relMat = invOrient.clone().multiply(ch.matrixWorld);
        const geo = ch.geometry.clone();
        geo.applyMatrix4(relMat);
        geo.translate(-orientCenter.x, -orientCenter.y, -orientCenter.z);
        disposer.track(geo);
        const moved = new THREE.Mesh(geo, ch.material);
        moved.name = ch.name;
        spinGroup.add(moved);
        ch.parent?.remove(ch);
      }

      if (spinGroup.children.length > 0) {
        orientGroup.add(steerGroup);
        const { side, axle } = classifyWheelByNameOrPos(wn.name, orientCenter);
        wheelNodes.push({ side, axle, steerGroup, spinGroup });
      }
    }
  }

  return {
    wheels: wheelNodes,
    spinAxis: 'x',
    spinSign: -1
  };
}

function isNamedDoorNode(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.includes('dver_cabin')) return false;
  return (
    lower.includes('door') ||
    lower.includes('dver') ||
    lower.includes('entry')
  );
}

function isNamedDoorWithMat(obj: THREE.Object3D): boolean {
  if (isNamedDoorNode(obj.name)) return true;
  const mats = getMaterialNames(obj);
  return mats.some((m) => m.includes('dver') && !m.includes('dver_cabin'));
}

function bindModelDoors(
  orientGroup: THREE.Group,
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): ModelDoorNode[] {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  // 1. Проверяем явные именованные узлы дверей (door / dver / entry, исключая dver_cabin).
  //    В моделях с extras.role створки помечены role=door_pivot (Door1_FrontLeaf_Pivot…):
  //    берём их напрямую — эвристика по именам ниже на такой иерархии (контейнер
  //    Doors → pivot-группа → дочерние меши с тем же именем) находила бы меши
  //    внутри створок вместо самих створок.
  const roleLeaves = collectRoleNodes(orientGroup, 'door_pivot');
  const namedDoors: THREE.Object3D[] = [...roleLeaves];
  const hasDescendantDoor = (node: THREE.Object3D): boolean => {
    for (const ch of node.children) {
      if (isNamedDoorWithMat(ch) || hasDescendantDoor(ch)) return true;
    }
    return false;
  };
  if (roleLeaves.length > 0) {
    // skip name heuristics
  } else orientGroup.traverse((obj) => {
    if (obj === orientGroup || !isNamedDoorWithMat(obj)) return;
    // Если внутри группы двери есть вложенные створки (например Dver_03 -> dvery08, dvery09),
    // берём сами створки, а не общий контейнер проёма
    if (!(obj instanceof THREE.Mesh) && hasDescendantDoor(obj)) return;
    let p: THREE.Object3D | null = obj.parent;
    while (p && p !== orientGroup) {
      // Пропускаем меши внутри уже выбранной листовой створки (напр. dvery08 -> dvery08_blue_0)
      if (isNamedDoorWithMat(p) && !hasDescendantDoor(p)) return;
      if (p instanceof THREE.Object3D && isNamedDoorWithMat(p) && p.children.every((c) => c instanceof THREE.Mesh || !hasDescendantDoor(c))) {
        // Если родитель — сама створка (содержит только меши, а не другие створки), он уже взят
        const hasSiblingDoorNodes = p.children.some(
          (c) => !(c instanceof THREE.Mesh) && isNamedDoorWithMat(c)
        );
        if (!hasSiblingDoorNodes) return;
      }
      p = p.parent;
    }
    namedDoors.push(obj);
  });

  if (namedDoors.length > 0) {
    const scaleZ = Math.max(0.1, orientGroup.scale.z);
    const entries: Array<{ z: number; obj: THREE.Object3D; box: THREE.Box3; orientCenter: THREE.Vector3 }> = [];
    for (const obj of namedDoors) {
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) continue;
      const worldCenter = new THREE.Vector3();
      box.getCenter(worldCenter);
      const orientCenter = worldCenter.clone().applyMatrix4(invOrientWorld);
      entries.push({ z: orientCenter.z, obj, box, orientCenter });
    }
    entries.sort((a, b) => a.z - b.z);

    // Группируем створки в проёмы по реальному расстоянию вдоль Z (в пределах 1.8 м — одна дверь)
    const clusterGapOrientZ = 1.8 / scaleZ;
    const clusters: Array<typeof entries> = [];
    for (const entry of entries) {
      const last = clusters[clusters.length - 1];
      if (!last || Math.abs(entry.z - last[last.length - 1]!.z) > clusterGapOrientZ) {
        clusters.push([entry]);
      } else {
        last.push(entry);
      }
    }

    const doorNodes: ModelDoorNode[] = [];
    for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
      const cluster = clusters[cIdx]!;
      const doorIndex = Math.min(2, cIdx);
      const clusterCenterZ =
        cluster.reduce((acc, item) => acc + item.z, 0) / Math.max(1, cluster.length);

      for (let sIdx = 0; sIdx < cluster.length; sIdx++) {
        const entry = cluster[sIdx]!;
        const group = new THREE.Group();
        group.name = `model-door-${doorIndex}-${sIdx}`;
        group.position.copy(entry.orientCenter);

        const childMeshes: THREE.Mesh[] = [];
        entry.obj.traverse((ch) => {
          if (ch instanceof THREE.Mesh && ch.geometry) childMeshes.push(ch);
        });
        for (const ch of childMeshes) {
          const relMat = invOrientWorld.clone().multiply(ch.matrixWorld);
          const geo = ch.geometry.clone();
          geo.applyMatrix4(relMat);
          geo.translate(-entry.orientCenter.x, -entry.orientCenter.y, -entry.orientCenter.z);
          disposer.track(geo);
          const moved = new THREE.Mesh(geo, ch.material);
          moved.name = ch.name;
          group.add(moved);
          ch.parent?.remove(ch);
        }
        if (group.children.length === 0) continue;
        orientGroup.add(group);

        const size = new THREE.Vector3();
        entry.box.getSize(size);
        const cfgWidth = vehicleCfg.cabin.doors[doorIndex]?.width ?? 1.2;
        const slideDir: 1 | -1 =
          cluster.length > 1 ? (entry.z < clusterCenterZ ? -1 : 1) : 1;
        const physicalSlideM = cluster.length > 1 ? 0.55 : Math.max(0.55, cfgWidth * 0.65);
        doorNodes.push({
          index: doorIndex,
          leafId: entry.obj.name || `door_${doorIndex}_${sIdx}`,
          group,
          closedX: group.position.x,
          closedY: group.position.y,
          closedZ: group.position.z,
          widthM: Math.max(0.35, Math.min(size.z / scaleZ, cfgWidth * 1.4)),
          slideDir,
          slideDistM: physicalSlideM / scaleZ
        });
      }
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
      lowerName.startsWith('rul') ||
      matNames.includes('.010')
    ) {
      target = obj;
    } else if (lowerName === 'object_6') {
      const box = new THREE.Box3().setFromObject(obj);
      const center = new THREE.Vector3();
      box.getCenter(center);
      const orientPos = center.applyMatrix4(invOrientWorld);
      if (orientPos.z < -2.0 && orientPos.x < 0) {
        target = obj;
      }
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
  rightName: string,
  centerX: number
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
    if (cx < centerX) leftIndices.push(i0, i1, i2);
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

/**
 * Свет моделей с extras.role: headlight/drl → фары, indicator (side l/r) →
 * поворотники, brake → стопы, tail → габариты, glow-* → светящиеся квады
 * соответствующих ламп. Берём только меши с материалом-«линзой»: корпус фары
 * может использовать общий кузовной металл (MAT_DarkMetal), и его emissive
 * нельзя трогать. Материалы клонируются на группу (левые/правые поворотники
 * делят один MAT_IndicatorAmber — без клона мигали бы оба борта).
 * Возвращает null, если ролей нет — работает прежний разбор по именам.
 */
function bindModelLightsByRoles(
  orientGroup: THREE.Group,
  disposer: RenderDisposer
): {
  headlightMeshes: THREE.Mesh[];
  headlightPositions: { left: THREE.Vector3; right: THREE.Vector3 } | null;
  turnLeftMeshes: THREE.Mesh[];
  turnRightMeshes: THREE.Mesh[];
  brakeLightMeshes: THREE.Mesh[];
  tailLightMeshes: THREE.Mesh[];
  hasBtzUpperBrakeOnly: boolean;
} | null {
  const roleNodes = [
    'headlight',
    'drl',
    'indicator',
    'brake',
    'tail',
    'glow'
  ].flatMap((r) => collectRoleNodes(orientGroup, r));
  if (roleNodes.length === 0) return null;
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  type Kind = 'headlight' | 'tail' | 'brake' | 'turnLeft' | 'turnRight';
  const buckets: Record<Kind, THREE.Mesh[]> = {
    headlight: [],
    tail: [],
    brake: [],
    turnLeft: [],
    turnRight: []
  };
  // Линзы фар (role=headlight): их габарит задаёт позицию SpotLight'ов.
  // Нода фары может не иметь translation — геометрия запечена в мировых координатах.
  const headlightLensMeshes: THREE.Mesh[] = [];
  const hasBtzUpperBrakeOnly = false;

  for (const node of roleNodes) {
    const role = nodeRole(node);
    let kind: Kind | null = null;
    if (role === 'headlight' || role === 'drl') {
      kind = 'headlight';
    } else if (role === 'tail') {
      kind = 'tail';
    } else if (role === 'brake') {
      kind = 'brake';
    } else if (role === 'indicator') {
      kind = nodeSide(node) === 'right' ? 'turnRight' : 'turnLeft';
    } else if (role === 'glow') {
      const low = node.name.toLowerCase();
      if (low.includes('indicator')) kind = low.endsWith('_r') ? 'turnRight' : 'turnLeft';
      else if (low.includes('brake')) kind = 'brake';
      else if (low.includes('tail')) kind = 'tail';
      else kind = 'headlight'; // Glow_Headlight_*, Glow_Fog_*
    }
    if (!kind) continue;
    for (const mesh of collectMeshesUnder(node)) {
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!mat || !isLightLensMaterial(mat)) continue;
      buckets[kind].push(mesh);
      if (role === 'headlight') headlightLensMeshes.push(mesh);
    }
  }
  if (roleNodes.every((n) => nodeRole(n) === 'glow')) {
    // Только квады без линз — ничего не ведём (не должно случаться).
    return null;
  }

  // Клонирование материалов: один клон на (группу, исходный материал).
  const cloneFor = (kind: Kind, meshes: THREE.Mesh[]): void => {
    const clones = new Map<THREE.Material, THREE.Material>();
    for (const mesh of meshes) {
      const src = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material;
      let mat = clones.get(src);
      if (!mat) {
        mat = disposer.track(src.clone());
        mat.name = `${src.name || 'lens'}_${kind}`;
        const std = mat as THREE.MeshStandardMaterial;
        if (std.emissive) {
          std.emissive.setHex(0x000000);
          std.emissiveIntensity = 0;
        }
        clones.set(src, mat);
      }
      mesh.material = mat;
    }
  };
  for (const kind of Object.keys(buckets) as Kind[]) cloneFor(kind, buckets[kind]);

  let leftHeadlightPos: THREE.Vector3 | null = null;
  let rightHeadlightPos: THREE.Vector3 | null = null;
  for (const mesh of headlightLensMeshes) {
    const box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) continue;
    const c = new THREE.Vector3();
    box.getCenter(c);
    // Габарит в мире → кадр orientGroup → кадр шасси (как в bindModelLights).
    const chassis = c.applyMatrix4(invOrientWorld).multiply(orientGroup.scale).add(orientGroup.position);
    if (chassis.x < 0) {
      if (!leftHeadlightPos) leftHeadlightPos = chassis;
    } else if (!rightHeadlightPos) rightHeadlightPos = chassis;
  }

  return {
    headlightMeshes: buckets.headlight,
    headlightPositions:
      leftHeadlightPos && rightHeadlightPos
        ? { left: leftHeadlightPos, right: rightHeadlightPos }
        : null,
    turnLeftMeshes: buckets.turnLeft,
    turnRightMeshes: buckets.turnRight,
    brakeLightMeshes: buckets.brake,
    tailLightMeshes: buckets.tail,
    hasBtzUpperBrakeOnly
  };
}

function bindModelLights(
  orientGroup: THREE.Group,
  chassisCenterX: number,
  disposer: RenderDisposer
): {
  headlightMeshes: THREE.Mesh[];
  headlightPositions: { left: THREE.Vector3; right: THREE.Vector3 } | null;
  turnLeftMeshes: THREE.Mesh[];
  turnRightMeshes: THREE.Mesh[];
  brakeLightMeshes: THREE.Mesh[];
  tailLightMeshes: THREE.Mesh[];
  hasBtzUpperBrakeOnly: boolean;
} {
  orientGroup.updateMatrixWorld(true);
  const invOrientWorld = orientGroup.matrixWorld.clone().invert();

  const headlightMeshes: THREE.Mesh[] = [];
  const turnLeftMeshes: THREE.Mesh[] = [];
  const turnRightMeshes: THREE.Mesh[] = [];
  const brakeLightMeshes: THREE.Mesh[] = [];
  let hasBtzUpperBrakeOnly = false;

  const toProcess: Array<{ mesh: THREE.Mesh; kind: 'headlight' | 'turn_front' | 'turn_rear' }> = [];
  const brakeCandidates: THREE.Mesh[] = [];
  orientGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
    const matNames = getMaterialNames(obj);
    const lowerName = obj.name.toLowerCase();
    if (
      matNames.includes('.001') ||
      lowerName === 'object_42' ||
      lowerName.includes('steklofari')
    ) {
      toProcess.push({ mesh: obj, kind: 'headlight' });
    } else if (
      matNames.includes('.002') ||
      lowerName === 'object_43' ||
      matNames.includes('opange_glass')
    ) {
      toProcess.push({ mesh: obj, kind: 'turn_front' });
    } else if (matNames.includes('.006') || lowerName === 'object_46') {
      toProcess.push({ mesh: obj, kind: 'turn_rear' });
    } else if (
      matNames.includes('.005') ||
      lowerName === 'object_45' ||
      matNames.includes('glass04') ||
      matNames.includes('material_1337') ||
      matNames.includes('material_1338') ||
      lowerName.includes('brakelight') ||
      lowerName.includes('brake_light') ||
      lowerName.includes('stoplight') ||
      lowerName.includes('stop_light')
    ) {
      if (matNames.includes('material_1337') || matNames.includes('material_1338')) {
        hasBtzUpperBrakeOnly = true;
      }
      brakeCandidates.push(obj);
    } else if (lowerName.includes('turn_left')) {
      turnLeftMeshes.push(obj);
    } else if (lowerName.includes('turn_right')) {
      turnRightMeshes.push(obj);
    } else if (lowerName.includes('headlight')) {
      headlightMeshes.push(obj);
    }
  });

  for (let i = 0; i < brakeCandidates.length; i++) {
    const bm = brakeCandidates[i]!;
    const baseMat = Array.isArray(bm.material) ? bm.material[0] : bm.material;
    if (baseMat) {
      const clonedMat = disposer.track(baseMat.clone());
      clonedMat.name = `${baseMat.name || 'brake'}_cloned_${i}`;
      if (clonedMat instanceof THREE.MeshStandardMaterial) {
        clonedMat.emissive.setHex(0x000000);
        clonedMat.emissiveIntensity = 0;
      }
      bm.material = clonedMat;
    }
    brakeLightMeshes.push(bm);
  }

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
        'model-headlight-right',
        chassisCenterX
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
        `model-${item.kind}-right`,
        chassisCenterX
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
    turnRightMeshes,
    brakeLightMeshes,
    tailLightMeshes: [],
    hasBtzUpperBrakeOnly
  };
}

function tuneVehicleGlazingMaterials(rootGroup: THREE.Group): void {
  const tuned = new Set<string>();
  rootGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const lowerName = obj.name.toLowerCase();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial) || tuned.has(mat.uuid)) continue;
      const matLower = (mat.name ?? '').toLowerCase();
      if (
        matLower === 'glass04' ||
        matLower.includes('fari') ||
        matLower.includes('opange') ||
        matLower.includes('brake')
      ) {
        continue;
      }
      const isGlazingMat =
        matLower === 'material_13' ||
        matLower === 'steklo' ||
        matLower === 'material_51' ||
        matLower.includes('glass') ||
        matLower.includes('windshield') ||
        matLower.includes('window') ||
        (mat.transparent && (lowerName.includes('steklo') || lowerName.includes('glass')));
      if (!isGlazingMat) continue;

      mat.transparent = true;
      mat.opacity = 0.2;
      mat.depthWrite = false;
      mat.roughness = Math.min(mat.roughness, 0.14);
      mat.needsUpdate = true;
      tuned.add(mat.uuid);
    }
  });
}

function isStaticShadowCaster(
  mesh: THREE.Mesh,
  dynamicRoots: ReadonlySet<THREE.Object3D>,
  hasChassisMaterial: boolean
): boolean {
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
  const firstMat = mats[0];
  const matName = (firstMat?.name ?? '').toLowerCase();

  if (insideDynamic) {
    if (hasChassisMaterial) {
      return matName === 'wheel_rf.1';
    }
    return true;
  }

  if (hasChassisMaterial) {
    return matName.includes('chassis') || mesh.name === 'merged-body-chassis';
  }
  return !(firstMat instanceof THREE.MeshStandardMaterial && firstMat.transparent);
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
    // Оставляем материалы кузова с ливреей (.007, .009, .011 и цвета #36796f / #a8091e)
    // незапечёнными, чтобы динамически менять скин (classic / modern / eco).
    const hex = mat.color?.getHex?.() ?? 0;
    // Ливрея: MAT_Paint* (кроме белых/кремовых) остаётся материалом — скин
    // перекрашивает его в рантайме.
    const isLiveryPaint = /^mat_paint(?!white|cream)/.test(matLower);
    if (
      matLower === '.007' ||
      matLower === '.009' ||
      matLower === '.011' ||
      hex === 0xa8091e ||
      hex === 0x36796f ||
      hex === 0x007c5b ||
      isLiveryPaint
    ) {
      continue;
    }
    // Отражающие PBR-материалы (хром, металл, глянец) не запекаем в vertex
    // colors: запекание огрубляет их до roughness 0.55 / metalness 0.
    if (mat.metalness >= 0.4 || mat.roughness <= 0.2) continue;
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

function isColorCloseHex(color: THREE.Color | undefined, targetHex: number): boolean {
  if (!color) return false;
  const target = new THREE.Color(targetHex);
  return (
    Math.abs(color.r - target.r) < 0.04 &&
    Math.abs(color.g - target.g) < 0.04 &&
    Math.abs(color.b - target.b) < 0.04
  );
}

function collectLiveryMaterials(
  rootGroup: THREE.Group,
  disposer: RenderDisposer
): LiveryMaterialsTarget {
  const bodyMain: THREE.MeshStandardMaterial[] = [];
  const skirtAccent: THREE.MeshStandardMaterial[] = [];
  const seen = new Set<string>();

  rootGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material)) return;
    const mat = obj.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;
    if (seen.has(mat.uuid)) return;

    const lower = (mat.name ?? '').toLowerCase();
    if (
      lower === '.009' ||
      isColorCloseHex(mat.color, 0xa8091e)
    ) {
      const cloned = disposer.track(mat.clone());
      cloned.name = mat.name;
      obj.material = cloned;
      seen.add(cloned.uuid);
      skirtAccent.push(cloned);
    } else if (
      lower === '.007' ||
      lower === '.011' ||
      isColorCloseHex(mat.color, 0x36796f) ||
      isColorCloseHex(mat.color, 0x007c5b) ||
      // Модели с MAT_Paint*: ливрея перекрашивает цветной металл, белые/кремовые
      // части (MAT_PaintWhite/Cream) не трогаем.
      /^mat_paint(?!white|cream)/.test(lower)
    ) {
      const cloned = disposer.track(mat.clone());
      cloned.name = mat.name;
      obj.material = cloned;
      seen.add(cloned.uuid);
      bodyMain.push(cloned);
    }
  });

  // Если отдельные части используют общий материал с другим именем (например, после split),
  // синхронизируем все ссылки по имени материала.
  const matNameMap = new Map<string, THREE.MeshStandardMaterial>();
  for (const m of [...bodyMain, ...skirtAccent]) {
    if (m.name) matNameMap.set(m.name.toLowerCase(), m);
  }
  rootGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material)) return;
    const mat = obj.material;
    if (!(mat instanceof THREE.MeshStandardMaterial)) return;
    const mapped = matNameMap.get((mat.name ?? '').toLowerCase());
    if (mapped && mapped !== mat) {
      obj.material = mapped;
    }
  });

  return { bodyMain, skirtAccent };
}

/**
 * Выравнивает загруженную сцену glTF под координаты симулятора (-Z вперёд, +X право,
 * Y=0 контакт с дорогой), масштабирует под TrolleybusConfig и привязывает узлы колёс и дверей.
 */
export function prepareLoadedVehicleScene(
  rawScene: THREE.Object3D,
  vehicleCfg: TrolleybusConfig,
  disposer: RenderDisposer
): LoadedVehicleModel {
  trackSceneResources(rawScene, disposer);
  // Встроенные светильники/лучи/дворники модели — до измерения габаритов
  // (конус луча вытянул бы Box3 вперёд на ~4 м и исказил масштаб).
  stripEmbeddedSceneExtras(rawScene);
  // Нормали + антизеркальность до любых измерений/поворотов.
  normalizeModelGeometry(rawScene);
  // Ноды штанг ищем ДО чистки артефактов и защищаем от удаления —
  // позже они привяжутся к PoleSimulation (см. bindModelPoles).
  const poleCandidates = findPoleNodes(rawScene);
  removeStaticPolesAndArtifacts(rawScene, new Set(poleCandidates));

  // Сохраняем список всех имён мешей исходной модели (для ?debug=1 инспектора внешних GLB)
  const meshNames: string[] = [];
  rawScene.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const matNames = getMaterialNames(obj);
      const label = obj.name || '(unnamed)';
      meshNames.push(matNames.length > 0 ? `${label} [${matNames.join(',')}]` : label);
    }
  });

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

  const bound =
    bindModelWheelsByRoles(orientGroup, disposer) ??
    bindModelWheels(orientGroup, rotatedPlus90, orientedCenter, disposer);
  const boundDoors = bindModelDoors(orientGroup, vehicleCfg, disposer);
  const steeringWheel = bindModelSteeringWheel(orientGroup, disposer);
  const lights =
    bindModelLightsByRoles(orientGroup, disposer) ??
    bindModelLights(orientGroup, orientedCenter.x, disposer);
  const poleMounts = bindModelPoles(rootGroup, poleCandidates, vehicleCfg, disposer);

  // Поиск 3D-мешей зеркал (например Serkalo_Sad01_steklo_0 / Serkalo_Sad12_steklo_0 в ЗиУ-682Г)
  const mirrorCandidates: Array<{ mesh: THREE.Mesh; centerX: number }> = [];
  rootGroup.updateMatrixWorld(true);
  orientGroup.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const low = obj.name.toLowerCase();
    if (!((low.includes('serkalo') || low.includes('mirror')) && low.includes('steklo'))) return;
    const b = new THREE.Box3().setFromObject(obj);
    const c = new THREE.Vector3();
    b.getCenter(c);
    mirrorCandidates.push({ mesh: obj, centerX: c.x });
  });
  let mirrorLeft: THREE.Mesh | null =
    mirrorCandidates.find((m) => m.centerX < 0)?.mesh ?? null;
  let mirrorRight: THREE.Mesh | null =
    mirrorCandidates.find((m) => m.centerX >= 0)?.mesh ?? null;
  // role=mirror: нода зеркала (корпус + стекло) — берём меш со стеклом
  // (материал *MirrorGlass*), иначе крайний меш ноды.
  for (const mNode of collectRoleNodes(rootGroup, 'mirror')) {
    let glass: THREE.Mesh | null = null;
    let fallback: THREE.Mesh | null = null;
    for (const ch of collectMeshesUnder(mNode)) {
      if (!fallback) fallback = ch;
      if (getMaterialNames(ch).some((m) => m.includes('mirror'))) glass = ch;
    }
    const pick = glass ?? fallback;
    if (!pick) continue;
    if (nodeSide(mNode) === 'right') mirrorRight = pick;
    else mirrorLeft = pick;
  }

  for (const mMesh of [mirrorLeft, mirrorRight]) {
    if (!mMesh || !mMesh.geometry) continue;
    const posAttr = mMesh.geometry.getAttribute('position');
    if (posAttr && posAttr.count > 0) {
      const box = new THREE.Box3().setFromBufferAttribute(posAttr as THREE.BufferAttribute);
      const sz = new THREE.Vector3();
      box.getSize(sz);
      const uvs = new Float32Array(posAttr.count * 2);
      const spanU = Math.max(1e-4, Math.max(sz.x, sz.z));
      const spanV = Math.max(1e-4, sz.y);
      const useZ = sz.z >= sz.x;
      const minU = useZ ? box.min.z : box.min.x;
      for (let vi = 0; vi < posAttr.count; vi++) {
        const uCoord = useZ ? posAttr.getZ(vi) : posAttr.getX(vi);
        const vCoord = posAttr.getY(vi);
        uvs[vi * 2] = 1 - (uCoord - minU) / spanU;
        uvs[vi * 2 + 1] = (vCoord - box.min.y) / spanV;
      }
      mMesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    }
  }

  const dynamicRoots = new Set<THREE.Object3D>();
  for (const w of bound.wheels) dynamicRoots.add(w.steerGroup);
  for (const d of boundDoors) dynamicRoots.add(d.group);
  if (steeringWheel) dynamicRoots.add(steeringWheel.pivot);
  if (mirrorLeft) dynamicRoots.add(mirrorLeft);
  if (mirrorRight) dynamicRoots.add(mirrorRight);
  for (const hm of lights.headlightMeshes) dynamicRoots.add(hm);
  for (const tl of lights.turnLeftMeshes) dynamicRoots.add(tl);
  for (const tr of lights.turnRightMeshes) dynamicRoots.add(tr);
  for (const bl of lights.brakeLightMeshes) dynamicRoots.add(bl);
  for (const tl of lights.tailLightMeshes) dynamicRoots.add(tl);

  mergeStaticBodyMeshes(orientGroup, dynamicRoots, disposer);

  if (lights.hasBtzUpperBrakeOnly) {
    rootGroup.updateMatrixWorld(true);
    const btzBox = new THREE.Box3().setFromObject(rootGroup);
    const lensGeo = disposer.track(new THREE.BoxGeometry(0.24, 0.09, 0.03));
    const lensY = dim.floorHeight + 0.34;
    const lensZ = btzBox.max.z - 0.03;
    for (const [idx, sx] of [-0.88, 0.88].entries()) {
      const lensMat = disposer.track(
        new THREE.MeshStandardMaterial({
          color: 0x991b1b,
          emissive: 0x000000,
          emissiveIntensity: 0,
          roughness: 0.25
        })
      );
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.name = idx === 0 ? 'btz-brake-lens-left' : 'btz-brake-lens-right';
      lens.position.set(sx, lensY, lensZ);
      rootGroup.add(lens);
      lights.brakeLightMeshes.push(lens);
      dynamicRoots.add(lens);
    }
  }

  tuneVehicleGlazingMaterials(rootGroup);

  let hasChassisMaterial = false;
  rootGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const matNames = getMaterialNames(obj);
      if (obj.name === 'merged-body-chassis' || matNames.some((n) => n.includes('chassis'))) {
        hasChassisMaterial = true;
      }
    }
  });

  rootGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = isStaticShadowCaster(obj, dynamicRoots, hasChassisMaterial);
      obj.receiveShadow = true;
    }
  });

  const liveryMaterials = collectLiveryMaterials(rootGroup, disposer);

  return {
    group: rootGroup,
    poleMounts,
    wheels: bound.wheels,
    doors: boundDoors,
    steeringWheel,
    headlightMeshes: lights.headlightMeshes,
    headlightPositions: lights.headlightPositions,
    turnLeftMeshes: lights.turnLeftMeshes,
    turnRightMeshes: lights.turnRightMeshes,
    brakeLightMeshes: lights.brakeLightMeshes,
    tailLightMeshes: lights.tailLightMeshes,
    mirrorMeshes: {
      left: mirrorLeft,
      right: mirrorRight
    },
    liveryMaterials,
    meshNames,
    spinAxis: bound.spinAxis,
    spinSign: bound.spinSign
  };
}

/**
 * Загружает исходную glTF-сцену по URL (локальный путь или внешняя ссылка).
 */
export async function loadVehicleRawScene(url: string): Promise<THREE.Object3D | null> {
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
    return gltf.scene ?? null;
  } catch (err) {
    console.warn(`[TrolleybusVisual] Не удалось загрузить 3D-модель (${url}):`, err);
    return null;
  }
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
  const scene = await loadVehicleRawScene(url);
  if (!scene) return null;
  return prepareLoadedVehicleScene(scene, vehicleCfg, disposer);
}
