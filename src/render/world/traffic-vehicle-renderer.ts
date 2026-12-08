import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { TrafficVehicleView } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

const MAX_TRAFFIC_CARS = 48;
const CAR_PALETTE = [0xe2e8f0, 0x3b82f6, 0xef4444, 0x10b981, 0xf59e0b, 0x64748b];

/**
 * Рендерер уличного AI-трафика через InstancedMesh (Фаза 22.1).
 * Всего 2 draw calls (кузова с разной окраской + тёмные стёкла/колёса).
 */
export class TrafficVehicleRenderer {
  public readonly group: THREE.Group;
  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly trimMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private initializedColors = false;

  public constructor(disposer: RenderDisposer) {
    this.group = new THREE.Group();
    this.group.name = 'ai-traffic-group';
    this.group.visible = false;

    // Кузов легковушки (нижняя часть + верх крыши)
    const lowerGeo = new THREE.BoxGeometry(1.82, 0.68, 4.3);
    lowerGeo.translate(0, 0.56, 0);
    const cabinGeo = new THREE.BoxGeometry(1.62, 0.55, 2.25);
    cabinGeo.translate(0, 1.15, 0.15);
    const bodyGeo = disposer.track(
      mergeGeometries([lowerGeo, cabinGeo], false) ?? new THREE.BoxGeometry(1.82, 1.1, 4.3)
    );
    lowerGeo.dispose();
    cabinGeo.dispose();

    // Колёса и лобовое стекло (тёмная обводка)
    const wheelOffsets: Array<[number, number]> = [
      [-0.86, -1.32],
      [0.86, -1.32],
      [-0.86, 1.32],
      [0.86, 1.32]
    ];
    const trimParts: THREE.BufferGeometry[] = [];
    for (const [wx, wz] of wheelOffsets) {
      const wg = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 10);
      wg.rotateZ(Math.PI * 0.5);
      wg.translate(wx, 0.32, wz);
      trimParts.push(wg);
    }
    const glassGeo = new THREE.BoxGeometry(1.66, 0.42, 2.3);
    glassGeo.translate(0, 1.12, 0.15);
    trimParts.push(glassGeo);

    const trimGeo = disposer.track(
      mergeGeometries(trimParts, false) ?? new THREE.BoxGeometry(1.84, 0.4, 2.3)
    );
    for (const p of trimParts) p.dispose();

    const bodyMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.4,
        metalness: 0.25
      })
    );
    const trimMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.8,
        metalness: 0.1
      })
    );

    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, MAX_TRAFFIC_CARS);
    this.bodyMesh.name = 'ai-traffic-bodies';
    this.bodyMesh.count = 0;
    this.bodyMesh.frustumCulled = false;
    // Тень от корпуса (InstancedMesh — один draw в теневом проходе).
    this.bodyMesh.castShadow = true;

    this.trimMesh = new THREE.InstancedMesh(trimGeo, trimMat, MAX_TRAFFIC_CARS);
    this.trimMesh.name = 'ai-traffic-trims';
    this.trimMesh.count = 0;
    this.trimMesh.frustumCulled = false;

    this.group.add(this.bodyMesh, this.trimMesh);
  }

  public update(vehicles: readonly TrafficVehicleView[]): void {
    const count = Math.min(MAX_TRAFFIC_CARS, vehicles.length);
    if (count === 0) {
      this.bodyMesh.count = 0;
      this.trimMesh.count = 0;
      this.group.visible = false;
      return;
    }

    this.group.visible = true;
    this.bodyMesh.count = count;
    this.trimMesh.count = count;

    if (!this.initializedColors) {
      for (let i = 0; i < count; i++) {
        this.tmpColor.setHex(CAR_PALETTE[vehicles[i]!.colorIndex % CAR_PALETTE.length]!);
        this.bodyMesh.setColorAt(i, this.tmpColor);
      }
      if (this.bodyMesh.instanceColor) {
        this.bodyMesh.instanceColor.needsUpdate = true;
      }
      this.initializedColors = true;
    }

    for (let i = 0; i < count; i++) {
      const v = vehicles[i]!;
      this.dummy.position.set(v.x, 0, v.z);
      this.dummy.rotation.set(0, v.yawRad, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.bodyMesh.setMatrixAt(i, this.dummy.matrix);
      this.trimMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.trimMesh.instanceMatrix.needsUpdate = true;
  }
}
