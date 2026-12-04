import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RenderDisposer } from '../memory/disposer';

function createColoredAxisGeometries(
  dir: THREE.Vector3,
  length: number,
  hexColor: number
): THREE.BufferGeometry[] {
  const radius = Math.max(0.03, length * 0.025);
  const shaftLen = length * 0.82;
  const tipLen = length * 0.18;

  const shaftGeo = new THREE.CylinderGeometry(radius, radius, shaftLen, 8);
  shaftGeo.translate(0, shaftLen * 0.5, 0);

  const tipGeo = new THREE.ConeGeometry(radius * 2.2, tipLen, 10);
  tipGeo.translate(0, shaftLen + tipLen * 0.5, 0);

  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.clone().normalize()
  );
  const mat4 = new THREE.Matrix4().makeRotationFromQuaternion(quat);
  shaftGeo.applyMatrix4(mat4);
  tipGeo.applyMatrix4(mat4);

  const color = new THREE.Color(hexColor);
  const result: THREE.BufferGeometry[] = [];
  for (const g of [shaftGeo, tipGeo]) {
    const nonIdx = g.toNonIndexed();
    g.dispose();
    const count = nonIdx.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    result.push(nonIdx);
  }
  return result;
}

/**
 * Создаёт гизмо осей в НАШЕЙ системе координат в одном draw call (merged mesh + vertexColors):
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

  const parts = [
    ...createColoredAxisGeometries(new THREE.Vector3(1, 0, 0), length, 0xff4d4f),
    ...createColoredAxisGeometries(new THREE.Vector3(0, 1, 0), length, 0x52c41a),
    ...createColoredAxisGeometries(new THREE.Vector3(0, 0, -1), length, 0x1890ff)
  ];

  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }

  if (merged) {
    const geo = disposer.track(merged);
    const mat = disposer.track(new THREE.MeshBasicMaterial({ vertexColors: true }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'directional-axes-merged';
    root.add(mesh);
  }

  return root;
}
