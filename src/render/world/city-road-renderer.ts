import * as THREE from 'three';
import type { CityMapConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';
import {
  buildCityRenderDescriptors,
  type CityQuadDescriptor,
  type CityRenderLayer
} from './city-map-geometry';

const LAYERS: readonly CityRenderLayer[] = [
  'zone',
  'depot',
  'asphalt',
  'median',
  'sidewalk',
  'marking'
];

function createLayerGeometry(layer: CityRenderLayer, disposer: RenderDisposer): THREE.BufferGeometry {
  if (layer === 'sidewalk') {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);
    return disposer.track(geo);
  }
  const plane = new THREE.PlaneGeometry(1, 1);
  plane.rotateX(-Math.PI * 0.5);
  return disposer.track(plane);
}

function createLayerMaterial(
  layer: CityRenderLayer,
  disposer: RenderDisposer
): THREE.MeshLambertMaterial {
  const offsetFactor =
    layer === 'marking'
      ? -4
      : layer === 'median'
        ? -3
        : layer === 'asphalt'
          ? -2
          : -1;
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    ...(layer !== 'sidewalk'
      ? {
          polygonOffset: true,
          polygonOffsetFactor: offsetFactor,
          polygonOffsetUnits: offsetFactor
        }
      : {})
  });
  return disposer.track(mat);
}

/**
 * Создаёт 3D-группу карты города из city-map.json на базе InstancedMesh:
 * - zone (синие озёра, зелёные парки),
 * - depot (серый бетонный двор депо),
 * - asphalt (широкие проспекты 20-30 м),
 * - median (разделительный газон),
 * - sidewalk (серые тротуары),
 * - marking (разметка двух полос + визуализация разворотных колец депо).
 * Подключается строго при graphics.cityRoads === true.
 */
export function createCityRoadMesh(
  cityMap: CityMapConfig,
  disposer: RenderDisposer
): THREE.Group {
  const descriptors = buildCityRenderDescriptors(cityMap);
  const byLayer: Record<CityRenderLayer, CityQuadDescriptor[]> = {
    zone: [],
    depot: [],
    asphalt: [],
    median: [],
    sidewalk: [],
    marking: []
  };
  for (let i = 0; i < descriptors.length; i++) {
    const d = descriptors[i]!;
    byLayer[d.layer].push(d);
  }

  const group = new THREE.Group();
  group.name = 'city-road-group';

  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const color = new THREE.Color();

  for (const layer of LAYERS) {
    const items = byLayer[layer];
    if (items.length === 0) continue;

    const geo = createLayerGeometry(layer, disposer);
    const mat = createLayerMaterial(layer, disposer);
    const inst = new THREE.InstancedMesh(geo, mat, items.length);
    inst.name = `city-${layer}-instanced`;
    inst.castShadow = false;
    inst.receiveShadow = layer !== 'marking';

    for (let i = 0; i < items.length; i++) {
      const d = items[i]!;
      pos.set(d.position.x, d.position.y, d.position.z);
      quat.setFromAxisAngle(yAxis, d.yawRad);
      scale.set(d.size.width, layer === 'sidewalk' ? d.size.height : 1, d.size.depth);
      matrix.compose(pos, quat, scale);
      inst.setMatrixAt(i, matrix);
      color.setHex(d.colorHex);
      inst.setColorAt(i, color);
    }

    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) {
      inst.instanceColor.needsUpdate = true;
    }
    inst.computeBoundingSphere();
    group.add(inst);
  }

  return group;
}
