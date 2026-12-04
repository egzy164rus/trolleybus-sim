import * as THREE from 'three';
import type { TrolleybusConfig } from '@config/index';

export type CameraMode = 'chase' | 'cockpit' | 'top-down';

const CAMERA_MODES: readonly CameraMode[] = ['chase', 'cockpit', 'top-down'];

/**
 * Камерная установка с 3 режимами:
 * - 'chase': вид сзади-сверху (+Z -> -Z), левый борт слева на экране;
 * - 'cockpit': из кабины водителя (driverSeat, X<0, взгляд в -Z);
 * - 'top-down': строго сверху на XZ-плоскость, Север (-Z) вверху экрана, Восток (+X) справа.
 */
export class CameraRig {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly driverSeat: THREE.Vector3;
  private mode: CameraMode = 'chase';

  // Scratch-векторы (без аллокаций в update()).
  private readonly chaseOffset = new THREE.Vector3(2.35, 2.95, 13.6);
  private readonly chaseTargetOffset = new THREE.Vector3(0, 2.35, -3.5);
  private readonly cockpitTargetOffset = new THREE.Vector3(0, -0.1, -25.0);
  private readonly worldPos = new THREE.Vector3();
  private readonly worldTarget = new THREE.Vector3();
  private readonly rotatedOffset = new THREE.Vector3();

  public constructor(camera: THREE.PerspectiveCamera, vehicleCfg: TrolleybusConfig) {
    this.camera = camera;
    this.driverSeat = new THREE.Vector3(
      vehicleCfg.cabin.driverSeat.x,
      vehicleCfg.cabin.driverSeat.y + 0.45,
      vehicleCfg.cabin.driverSeat.z
    );
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
  }

  public cycleMode(): CameraMode {
    const idx = CAMERA_MODES.indexOf(this.mode);
    const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length] ?? 'chase';
    this.mode = next;
    return next;
  }

  public update(vehiclePos: THREE.Vector3, vehicleQuat: THREE.Quaternion): void {
    if (this.mode === 'top-down') {
      // В top-down Север (-Z_world) должен быть вверху экрана, +X_world справа.
      this.camera.up.set(0, 0, -1);
      this.camera.position.set(vehiclePos.x, vehiclePos.y + 34, vehiclePos.z);
      this.camera.lookAt(vehiclePos.x, vehiclePos.y, vehiclePos.z);
      return;
    }

    this.camera.up.set(0, 1, 0);

    if (this.mode === 'cockpit') {
      this.rotatedOffset.copy(this.driverSeat).applyQuaternion(vehicleQuat);
      this.worldPos.copy(vehiclePos).add(this.rotatedOffset);

      this.rotatedOffset
        .copy(this.driverSeat)
        .add(this.cockpitTargetOffset)
        .applyQuaternion(vehicleQuat);
      this.worldTarget.copy(vehiclePos).add(this.rotatedOffset);

      this.camera.position.copy(this.worldPos);
      this.camera.lookAt(this.worldTarget);
      return;
    }

    // Режим 'chase': строго позади (+Z) со взглядом вперёд (-Z).
    this.rotatedOffset.copy(this.chaseOffset).applyQuaternion(vehicleQuat);
    this.worldPos.copy(vehiclePos).add(this.rotatedOffset);

    this.rotatedOffset.copy(this.chaseTargetOffset).applyQuaternion(vehicleQuat);
    this.worldTarget.copy(vehiclePos).add(this.rotatedOffset);

    this.camera.position.copy(this.worldPos);
    this.camera.lookAt(this.worldTarget);
  }
}
