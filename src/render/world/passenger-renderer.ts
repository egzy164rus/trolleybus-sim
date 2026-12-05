import * as THREE from 'three';
import type { StopsConfig } from '@config/index';
import type { SimSnapshot } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

interface WaitingPassengerSlot {
  readonly stopId: string;
  readonly stopX: number;
  readonly stopZ: number;
  readonly baseX: number;
  readonly baseZ: number;
  readonly boardX: number;
  readonly boardZ: number;
  readonly yawRad: number;
  readonly heightScale: number;
  readonly colorHex: number;
  progress: number; // 1 = стоит на остановке, 0 = сел в троллейбус
}

const JACKET_COLORS = [
  0x2563eb, 0xdc2626, 0x059669, 0xd97706, 0x7c3aed, 0x0891b2, 0x475569, 0xdb2777
];
const MAX_PASSENGER_SLOTS = 240;

/**
 * Низкополигональные 3D-пассажиры на остановках (Фаза 20.1).
 * Использует два InstancedMesh (туловище-капсула + голова-сфера) — 2 draw calls на все остановки.
 */
export class PassengerRenderer {
  public readonly group: THREE.Group;
  private readonly bodyMesh: THREE.InstancedMesh;
  private readonly headMesh: THREE.InstancedMesh;
  private readonly slots: WaitingPassengerSlot[] = [];
  private readonly dummyObj = new THREE.Object3D();
  private freeRoamHidden = false;

  public constructor(disposer: RenderDisposer) {
    this.group = new THREE.Group();
    this.group.name = 'passengers-group';
    this.group.visible = false;

    const bodyGeo = disposer.track(new THREE.CapsuleGeometry(0.18, 0.72, 4, 8));
    const headGeo = disposer.track(new THREE.SphereGeometry(0.15, 8, 6));

    const bodyMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.75,
        metalness: 0.05
      })
    );
    const headMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xf1c29b,
        roughness: 0.65,
        metalness: 0.02
      })
    );

    this.bodyMesh = new THREE.InstancedMesh(bodyGeo, bodyMat, MAX_PASSENGER_SLOTS);
    this.bodyMesh.name = 'passengers-bodies';
    this.bodyMesh.count = 0;
    this.bodyMesh.frustumCulled = false;

    this.headMesh = new THREE.InstancedMesh(headGeo, headMat, MAX_PASSENGER_SLOTS);
    this.headMesh.name = 'passengers-heads';
    this.headMesh.count = 0;
    this.headMesh.frustumCulled = false;

    this.group.add(this.bodyMesh, this.headMesh);
  }

  public initFromStops(stopsCfg?: StopsConfig): void {
    this.slots.length = 0;
    if (!stopsCfg || stopsCfg.stops.length === 0) {
      this.bodyMesh.count = 0;
      this.headMesh.count = 0;
      this.group.visible = false;
      return;
    }

    const tmpColor = new THREE.Color();
    for (let s = 0; s < stopsCfg.stops.length; s++) {
      const stop = stopsCfg.stops[s]!;
      const count = Math.min(8, Math.max(3, stop.waitingPassengers || 5));
      const cos = Math.cos(stop.forwardYawRad);
      const sin = Math.sin(stop.forwardYawRad);

      for (let k = 0; k < count; k++) {
        if (this.slots.length >= MAX_PASSENGER_SLOTS) break;
        const localX = 2.65 + (k % 2) * 0.55;
        const localZ = ((k - (count - 1) * 0.5) / Math.max(1, count)) * Math.min(stop.lengthM * 0.65, 9);
        const worldX = stop.position.x + localX * cos + localZ * sin;
        const worldZ = stop.position.z - localX * sin + localZ * cos;

        // Точка посадки ближе к бордюру
        const boardLocalX = 1.45;
        const boardX = stop.position.x + boardLocalX * cos + localZ * sin;
        const boardZ = stop.position.z - boardLocalX * sin + localZ * cos;

        const idx = this.slots.length;
        const colorHex = JACKET_COLORS[(s * 3 + k) % JACKET_COLORS.length]!;
        tmpColor.setHex(colorHex);
        this.bodyMesh.setColorAt(idx, tmpColor);

        this.slots.push({
          stopId: stop.id,
          stopX: stop.position.x,
          stopZ: stop.position.z,
          baseX: worldX,
          baseZ: worldZ,
          boardX,
          boardZ,
          yawRad: stop.forwardYawRad - Math.PI * 0.5,
          heightScale: 0.92 + ((s + k) % 4) * 0.05,
          colorHex,
          progress: 1
        });
      }
    }

    this.bodyMesh.count = this.slots.length;
    this.headMesh.count = this.slots.length;
    if (this.bodyMesh.instanceColor) {
      this.bodyMesh.instanceColor.needsUpdate = true;
    }
    this.syncMatrices(0);
    this.group.visible = !this.freeRoamHidden && this.slots.length > 0;
  }

  public setFreeRoam(enabled: boolean): void {
    this.freeRoamHidden = enabled;
    this.group.visible = !enabled && this.slots.length > 0;
  }

  public getInstanceCount(): number {
    return this.slots.length;
  }

  public update(snapshot: SimSnapshot, dtSec: number): void {
    if (this.freeRoamHidden || this.slots.length === 0) return;

    const dt = Math.max(0, Math.min(0.1, dtSec));
    const doorsOpen = snapshot.doors.some((d) => d.openRatio > 0.25);
    const activeStopId = snapshot.stopState.inStopZone ? snapshot.stopState.activeStopId : null;

    let dirty = false;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      const isBoarding = activeStopId === slot.stopId && doorsOpen;
      const target = isBoarding ? 0 : 1;

      if (Math.abs(slot.progress - target) > 0.005) {
        const rate = isBoarding ? 1.35 : 0.45;
        if (slot.progress > target) {
          slot.progress = Math.max(target, slot.progress - rate * dt);
        } else {
          slot.progress = Math.min(target, slot.progress + rate * dt);
        }
        dirty = true;
      }
    }

    if (dirty) {
      this.syncMatrices(snapshot.simTimeSec);
    }
  }

  private syncMatrices(timeSec: number): void {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      const p = slot.progress;
      const scale = p <= 0.02 ? 0.0001 : slot.heightScale * Math.min(1, p * 1.15);
      const tWalk = 1 - p;
      const x = slot.baseX + (slot.boardX - slot.baseX) * tWalk;
      const z = slot.baseZ + (slot.boardZ - slot.baseZ) * tWalk;
      const bob = tWalk > 0.02 && p > 0.05 ? Math.abs(Math.sin(timeSec * 11 + i)) * 0.06 : 0;

      // Тело (центр капсулы на y = 0.72 + platform 0.16)
      this.dummyObj.position.set(x, 0.16 + 0.68 * scale + bob, z);
      this.dummyObj.rotation.set(0, slot.yawRad, 0);
      this.dummyObj.scale.set(scale, scale, scale);
      this.dummyObj.updateMatrix();
      this.bodyMesh.setMatrixAt(i, this.dummyObj.matrix);

      // Голова
      this.dummyObj.position.set(x, 0.16 + 1.42 * scale + bob, z);
      this.dummyObj.scale.set(scale, scale, scale);
      this.dummyObj.updateMatrix();
      this.headMesh.setMatrixAt(i, this.dummyObj.matrix);
    }
    this.bodyMesh.instanceMatrix.needsUpdate = true;
    this.headMesh.instanceMatrix.needsUpdate = true;
  }
}
