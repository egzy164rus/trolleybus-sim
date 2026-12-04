import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CityMapConfig, GraphicsSettingsConfig, RoadsideCategory, RoadsideConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';
import {
  buildRoadsideBlockersFromCityMap,
  generateRoadsideDescriptors,
  RoadsideBudgetExceededError,
  type RoadsideObjectDescriptor
} from './roadside-generator';

export const ROADSIDE_CATEGORIES: readonly RoadsideCategory[] = ['building', 'curb', 'tree'];

const BUILDING_PALETTE: readonly number[] = [0xcbd5e1, 0xd6d3d1, 0xe2d5c3, 0xb8c4d0];
const CURB_PALETTE: readonly number[] = [0x94a3b8, 0x8a97a8];
const TREE_TINT_PALETTE: readonly number[] = [0xffffff, 0xe8f5e9, 0xf1f8e9];

function applyVertexColor(geometry: THREE.BufferGeometry, hexColor: number): void {
  const pos = geometry.getAttribute('position');
  const count = pos.count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(hexColor);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function createCategoryGeometry(
  category: RoadsideCategory,
  disposer: RenderDisposer
): THREE.BufferGeometry {
  if (category === 'building' || category === 'curb') {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    return disposer.track(geo);
  }

  // Дерево: нормализованная по высоте [0..1] геометрия (цилиндр ствола + конус кроны)
  // в одном InstancedMesh (1 draw call на все деревья).
  const trunk = new THREE.CylinderGeometry(0.11, 0.15, 0.35, 6);
  trunk.translate(0, 0.175, 0);
  applyVertexColor(trunk, 0x6b4f3a);

  const crown = new THREE.ConeGeometry(0.5, 0.68, 7);
  crown.translate(0, 0.66, 0);
  applyVertexColor(crown, 0x4d7c4f);

  const merged = mergeGeometries([trunk, crown], false);
  trunk.dispose();
  crown.dispose();

  if (!merged) {
    const fallback = new THREE.ConeGeometry(0.5, 1, 7);
    fallback.translate(0, 0.5, 0);
    applyVertexColor(fallback, 0x4d7c4f);
    return disposer.track(fallback);
  }
  return disposer.track(merged);
}

function createCategoryMaterial(
  category: RoadsideCategory,
  disposer: RenderDisposer
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: category === 'tree'
  });
  return disposer.track(mat);
}

function getPaletteColorHex(category: RoadsideCategory, variant: number): number {
  const palette =
    category === 'building'
      ? BUILDING_PALETTE
      : category === 'curb'
        ? CURB_PALETTE
        : TREE_TINT_PALETTE;
  const idx = Math.abs(variant) % palette.length;
  return palette[idx]!;
}

/**
 * Создаёт 3D-группу придорожного окружения на базе InstancedMesh (ровно 1 InstancedMesh на категорию:
 * building, curb, tree). Использует только простые примитивы и MeshLambertMaterial без теней.
 * При нарушении бюджета до создания GPU-ресурсов выбрасывает RoadsideBudgetExceededError.
 */
export function createRoadsideMesh(
  config: RoadsideConfig,
  graphics: GraphicsSettingsConfig | undefined,
  disposer: RenderDisposer,
  cityMap?: CityMapConfig
): THREE.Group {
  const budget = graphics?.roadsideBudget;
  if (budget && ROADSIDE_CATEGORIES.length > budget.maxDrawCalls) {
    throw new RoadsideBudgetExceededError(
      `Превышен бюджет draw calls для roadside: требуется минимум ${ROADSIDE_CATEGORIES.length} InstancedMesh, лимит ${budget.maxDrawCalls}`
    );
  }

  const blockers =
    graphics?.cityRoads === true && cityMap ? buildRoadsideBlockersFromCityMap(cityMap) : undefined;
  const descriptors = generateRoadsideDescriptors(config, config.seed, budget, blockers);

  const byCategory: Record<RoadsideCategory, RoadsideObjectDescriptor[]> = {
    building: [],
    curb: [],
    tree: []
  };
  for (let i = 0; i < descriptors.length; i++) {
    const d = descriptors[i]!;
    byCategory[d.category].push(d);
  }

  const group = new THREE.Group();
  group.name = 'roadside-group';

  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();

  for (const category of ROADSIDE_CATEGORIES) {
    const items = byCategory[category];
    const capacity = Math.max(1, items.length);
    const geometry = createCategoryGeometry(category, disposer);
    const material = createCategoryMaterial(category, disposer);

    const instanced = new THREE.InstancedMesh(geometry, material, capacity);
    instanced.name = `roadside-${category}`;
    instanced.castShadow = false;
    instanced.receiveShadow = false;
    instanced.count = items.length;

    for (let i = 0; i < items.length; i++) {
      const desc = items[i]!;
      pos.set(desc.position.x, desc.position.y, desc.position.z);
      quat.setFromAxisAngle(yAxis, desc.rotationYRad);
      scale.set(desc.scale.x, desc.scale.y, desc.scale.z);
      matrix.compose(pos, quat, scale);
      instanced.setMatrixAt(i, matrix);

      color.setHex(getPaletteColorHex(category, desc.variant));
      instanced.setColorAt(i, color);
    }

    instanced.instanceMatrix.needsUpdate = true;
    if (instanced.instanceColor) {
      instanced.instanceColor.needsUpdate = true;
    }
    if (items.length > 0) {
      instanced.computeBoundingSphere();
    }

    group.add(instanced);
  }

  return group;
}
