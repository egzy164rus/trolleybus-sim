import * as THREE from 'three';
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

export interface LoadedVehicleModel {
  readonly group: THREE.Group;
  readonly wheels: readonly ModelWheelNode[];
  readonly spinAxis: 'x' | 'z';
  readonly spinSign: 1 | -1;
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

function bindModelWheels(
  orientGroup: THREE.Group,
  modelRotatedPlus90: boolean
): { wheels: ModelWheelNode[]; spinAxis: 'x' | 'z'; spinSign: 1 | -1 } {
  orientGroup.updateMatrixWorld(true);
  const wheelNodes: ModelWheelNode[] = [];

  // 1. Ищем составные колёса tyre/rim (структура Quaternius / toftoy bus.glb)
  const tyreOrRimMeshes: THREE.Object3D[] = [];
  const namedWheelNodes: THREE.Object3D[] = [];

  orientGroup.traverse((obj) => {
    if (obj === orientGroup) return;
    const lower = obj.name.toLowerCase();
    if (lower === 'tyre' || lower === 'rim' || lower.startsWith('tyre') || lower.startsWith('rim')) {
      tyreOrRimMeshes.push(obj);
    } else if (lower.startsWith('wheel_') || lower.startsWith('wheel-') || /^wheel\d+$/.test(lower)) {
      namedWheelNodes.push(obj);
    }
  });

  if (tyreOrRimMeshes.length >= 4) {
    // Группируем совпадающие по (x, z) меши tyre + rim в один колесный узел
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

      // Вычисляем позицию в координатах orientGroup (-Z вперёд, +X право)
      const worldLike = c.pos.clone().applyQuaternion(orientGroup.children[0]?.quaternion ?? new THREE.Quaternion());
      const side: Side = worldLike.x < 0 ? 'left' : 'right';
      const axle: AxleType = worldLike.z < 0 ? 'front' : 'rear';
      wheelNodes.push({ side, axle, steerGroup, spinGroup });
    }

    // В bus.glb (+X вперёд) локальная ось вращения колеса внутри модели — Z, качение вперёд = -spin.
    return {
      wheels: wheelNodes,
      spinAxis: modelRotatedPlus90 ? 'z' : 'x',
      spinSign: modelRotatedPlus90 ? -1 : 1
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
    spinSign: modelRotatedPlus90 ? -1 : 1
  };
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

  // Определяем ориентацию исходной модели по её Box3
  rawScene.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(rawScene);
  const rawSize = new THREE.Vector3();
  rawBox.getSize(rawSize);

  const orientGroup = new THREE.Group();
  orientGroup.name = 'loaded-vehicle-orient';

  let rotatedPlus90 = false;
  if (rawSize.x > rawSize.z * 1.35) {
    // Модель вытянута вдоль X (+X вперёд, как в bus.glb): поворачиваем на +90° вокруг Y -> -Z вперёд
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
  const scaleX = orientedSize.x > 0.01 ? dim.width / orientedSize.x : 1;
  const scaleZ = orientedSize.z > 0.01 ? dim.length / orientedSize.z : 1;
  const scaleY =
    orientedSize.y > 0.01
      ? Math.min(scaleX, scaleZ, (dim.roofHeight + 0.15) / orientedSize.y)
      : 1;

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

  const bound = bindModelWheels(orientGroup, rotatedPlus90);

  return {
    group: rootGroup,
    wheels: bound.wheels,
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
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return null;
  }

  try {
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(url);
    if (!gltf.scene) return null;
    return prepareLoadedVehicleScene(gltf.scene, vehicleCfg, disposer);
  } catch (err) {
    console.warn(`[ModelLoader] Не удалось загрузить 3D-модель (${url}), используется fallback:`, err);
    return null;
  }
}
