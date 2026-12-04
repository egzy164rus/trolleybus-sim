import * as THREE from 'three';
import type { RenderDisposer } from '../memory/disposer';

function createAxisBar(
  dir: THREE.Vector3,
  length: number,
  color: number,
  disposer: RenderDisposer
): THREE.Group {
  const axisGroup = new THREE.Group();
  const radius = Math.max(0.03, length * 0.025);
  const shaftLen = length * 0.82;
  const tipLen = length * 0.18;

  const shaftGeo = disposer.track(new THREE.CylinderGeometry(radius, radius, shaftLen, 8));
  const tipGeo = disposer.track(new THREE.ConeGeometry(radius * 2.2, tipLen, 10));
  const mat = disposer.track(new THREE.MeshBasicMaterial({ color }));

  const shaft = new THREE.Mesh(shaftGeo, mat);
  shaft.position.y = shaftLen * 0.5;
  axisGroup.add(shaft);

  const tip = new THREE.Mesh(tipGeo, mat);
  tip.position.y = shaftLen + tipLen * 0.5;
  axisGroup.add(tip);

  const up = new THREE.Vector3(0, 1, 0);
  axisGroup.quaternion.setFromUnitVectors(up, dir.clone().normalize());
  return axisGroup;
}

/**
 * Создаёт гизмо осей в НАШЕЙ системе координат:
 * - Красный: +X (Право / Восток)
 * - Зелёный: +Y (Вверх)
 * - Синий:   -Z (Вперёд / Север) — стрелка направлена именно в -Z, в отличие от стандартного AxesHelper!
 */
export function createDirectionalAxesGizmo(
  length: number,
  disposer: RenderDisposer
): THREE.Group {
  const root = new THREE.Group();
  root.name = 'directional-axes-gizmo';

  root.add(createAxisBar(new THREE.Vector3(1, 0, 0), length, 0xff4d4f, disposer)); // +X право
  root.add(createAxisBar(new THREE.Vector3(0, 1, 0), length, 0x52c41a, disposer)); // +Y вверх
  root.add(createAxisBar(new THREE.Vector3(0, 0, -1), length, 0x1890ff, disposer)); // -Z вперёд (Север)

  return root;
}
