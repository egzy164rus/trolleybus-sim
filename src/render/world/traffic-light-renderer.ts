import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type {
  TrafficLightColor,
  TrafficLightPostView,
  TrafficLightProvider
} from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

const MAX_TRAFFIC_LIGHTS = 128;

const COLOR_RED_ON = new THREE.Color(0xff2020);
const COLOR_RED_OFF = new THREE.Color(0x280808);
const COLOR_YELLOW_ON = new THREE.Color(0xffbe0b);
const COLOR_YELLOW_OFF = new THREE.Color(0x2a2005);
const COLOR_GREEN_ON = new THREE.Color(0x18e858);
const COLOR_GREEN_OFF = new THREE.Color(0x062410);

/**
 * 3D-светофоры на перекрёстках города (Фаза 21.1).
 * Использует InstancedMesh:
 *  - 1 InstancedMesh для столбов и корпусов;
 *  - 3 InstancedMesh для красной, жёлтой и зелёной сфер сигналов.
 */
export class TrafficLightRenderer {
  public readonly group: THREE.Group;
  private readonly poleMesh: THREE.InstancedMesh;
  private readonly redLensMesh: THREE.InstancedMesh;
  private readonly yellowLensMesh: THREE.InstancedMesh;
  private readonly greenLensMesh: THREE.InstancedMesh;
  private posts: readonly TrafficLightPostView[] = [];
  private lastColors: TrafficLightColor[] = [];

  public constructor(disposer: RenderDisposer) {
    this.group = new THREE.Group();
    this.group.name = 'traffic-lights-group';
    this.group.visible = false;

    const poleGeo = new THREE.CylinderGeometry(0.08, 0.1, 4.4, 8);
    poleGeo.translate(0, 2.2, 0);
    const armGeo = new THREE.BoxGeometry(0.14, 0.14, 0.45);
    armGeo.translate(0, 4.1, 0.22);
    const housingGeo = new THREE.BoxGeometry(0.42, 1.18, 0.34);
    housingGeo.translate(0, 4.1, 0.45);

    const mergedPoleGeo = mergeGeometries([poleGeo, armGeo, housingGeo], false);
    poleGeo.dispose();
    armGeo.dispose();
    housingGeo.dispose();

    const trackedPoleGeo = disposer.track(mergedPoleGeo ?? new THREE.BoxGeometry(0.3, 4.4, 0.3));
    const poleMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.65,
        metalness: 0.45
      })
    );

    const lensGeo = disposer.track(new THREE.SphereGeometry(0.13, 10, 8));
    // MeshBasicMaterial с instanceColor даёт чёткое самосвечение независимо от освещения
    const lensMat = disposer.track(
      new THREE.MeshBasicMaterial({
        color: 0xffffff
      })
    );

    this.poleMesh = new THREE.InstancedMesh(trackedPoleGeo, poleMat, MAX_TRAFFIC_LIGHTS);
    this.poleMesh.name = 'traffic-light-poles';
    this.poleMesh.count = 0;
    this.poleMesh.frustumCulled = false;

    this.redLensMesh = new THREE.InstancedMesh(lensGeo, lensMat, MAX_TRAFFIC_LIGHTS);
    this.redLensMesh.name = 'traffic-light-red';
    this.redLensMesh.count = 0;
    this.redLensMesh.frustumCulled = false;

    this.yellowLensMesh = new THREE.InstancedMesh(lensGeo, lensMat, MAX_TRAFFIC_LIGHTS);
    this.yellowLensMesh.name = 'traffic-light-yellow';
    this.yellowLensMesh.count = 0;
    this.yellowLensMesh.frustumCulled = false;

    this.greenLensMesh = new THREE.InstancedMesh(lensGeo, lensMat, MAX_TRAFFIC_LIGHTS);
    this.greenLensMesh.name = 'traffic-light-green';
    this.greenLensMesh.count = 0;
    this.greenLensMesh.frustumCulled = false;

    this.group.add(this.poleMesh, this.redLensMesh, this.yellowLensMesh, this.greenLensMesh);
  }

  public initPosts(posts: readonly TrafficLightPostView[]): void {
    const count = Math.min(MAX_TRAFFIC_LIGHTS, posts.length);
    this.posts = posts.slice(0, count);
    this.lastColors = new Array<TrafficLightColor>(count);

    const dummy = new THREE.Object3D();
    const localVec = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const yAxis = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < count; i++) {
      const p = this.posts[i]!;
      // Корпус смотрит навстречу подъезжающему транспорту (approachDir)
      const faceYaw = Math.atan2(-p.approachDirX, -p.approachDirZ);
      q.setFromAxisAngle(yAxis, faceYaw);

      dummy.position.set(p.postX, 0, p.postZ);
      dummy.quaternion.copy(q);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      this.poleMesh.setMatrixAt(i, dummy.matrix);

      const placeLens = (mesh: THREE.InstancedMesh, localY: number) => {
        localVec.set(0, localY, 0.62).applyQuaternion(q);
        dummy.position.set(p.postX + localVec.x, localVec.y, p.postZ + localVec.z);
        dummy.quaternion.copy(q);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      };

      placeLens(this.redLensMesh, 4.42);
      placeLens(this.yellowLensMesh, 4.10);
      placeLens(this.greenLensMesh, 3.78);

      this.redLensMesh.setColorAt(i, COLOR_RED_OFF);
      this.yellowLensMesh.setColorAt(i, COLOR_YELLOW_OFF);
      this.greenLensMesh.setColorAt(i, COLOR_GREEN_ON);
    }

    this.poleMesh.count = count;
    this.redLensMesh.count = count;
    this.yellowLensMesh.count = count;
    this.greenLensMesh.count = count;

    this.poleMesh.instanceMatrix.needsUpdate = true;
    this.redLensMesh.instanceMatrix.needsUpdate = true;
    this.yellowLensMesh.instanceMatrix.needsUpdate = true;
    this.greenLensMesh.instanceMatrix.needsUpdate = true;
    if (this.redLensMesh.instanceColor) this.redLensMesh.instanceColor.needsUpdate = true;
    if (this.yellowLensMesh.instanceColor) this.yellowLensMesh.instanceColor.needsUpdate = true;
    if (this.greenLensMesh.instanceColor) this.greenLensMesh.instanceColor.needsUpdate = true;

    this.group.visible = count > 0;
  }

  public update(system: TrafficLightProvider | null): void {
    if (!system || this.posts.length === 0) return;

    let changed = false;
    for (let i = 0; i < this.posts.length; i++) {
      const color = system.getPostColor(this.posts[i]!);
      if (this.lastColors[i] === color) continue;
      this.lastColors[i] = color;
      changed = true;

      this.redLensMesh.setColorAt(i, color === 'red' ? COLOR_RED_ON : COLOR_RED_OFF);
      this.yellowLensMesh.setColorAt(i, color === 'yellow' ? COLOR_YELLOW_ON : COLOR_YELLOW_OFF);
      this.greenLensMesh.setColorAt(i, color === 'green' ? COLOR_GREEN_ON : COLOR_GREEN_OFF);
    }

    if (changed) {
      if (this.redLensMesh.instanceColor) this.redLensMesh.instanceColor.needsUpdate = true;
      if (this.yellowLensMesh.instanceColor) this.yellowLensMesh.instanceColor.needsUpdate = true;
      if (this.greenLensMesh.instanceColor) this.greenLensMesh.instanceColor.needsUpdate = true;
    }
  }
}
