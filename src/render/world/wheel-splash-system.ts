import * as THREE from 'three';
import type { WheelSnapshot } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

const MAX_SPLASH_PARTICLES = 140;

/**
 * Система водных брызг из-под колёс на мокрой дороге (Фаза 22.2).
 * 1 draw call (THREE.Points), без аллокаций в игровом цикле.
 */
export class WheelSplashSystem {
  public readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly life: Float32Array;
  private readonly positionAttr: THREE.BufferAttribute;
  private spawnCursor = 0;

  public constructor(disposer: RenderDisposer) {
    this.positions = new Float32Array(MAX_SPLASH_PARTICLES * 3);
    this.velocities = new Float32Array(MAX_SPLASH_PARTICLES * 3);
    this.life = new Float32Array(MAX_SPLASH_PARTICLES);

    const geo = disposer.track(new THREE.BufferGeometry());
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    geo.setAttribute('position', this.positionAttr);

    const mat = disposer.track(
      new THREE.PointsMaterial({
        color: 0xcbd5e1,
        size: 0.22,
        transparent: true,
        opacity: 0.62,
        depthWrite: false
      })
    );

    this.points = new THREE.Points(geo, mat);
    this.points.name = 'wheel-water-splash';
    this.points.visible = false;
    this.points.frustumCulled = false;
  }

  public update(
    dtSec: number,
    rainIntensity: number,
    wheels: readonly WheelSnapshot[],
    forwardSpeedMps: number
  ): void {
    const dt = Math.max(0, Math.min(0.05, dtSec));
    const speedAbs = Math.abs(forwardSpeedMps);
    const activeRain = rainIntensity > 0.15 && speedAbs > 1.8;

    if (activeRain) {
      const spawnsPerFrame = Math.min(8, Math.ceil((speedAbs / 5) * rainIntensity * 3));
      for (let s = 0; s < spawnsPerFrame; s++) {
        const w = wheels[s % wheels.length];
        if (!w || !w.isGrounded) continue;
        const idx = this.spawnCursor;
        this.spawnCursor = (this.spawnCursor + 1) % MAX_SPLASH_PARTICLES;

        const i3 = idx * 3;
        const spreadX = (Math.random() - 0.5) * 0.45;
        const spreadZ = (Math.random() - 0.5) * 0.45;
        this.positions[i3] = w.worldPosition.x + spreadX;
        this.positions[i3 + 1] = Math.max(0.06, w.worldPosition.y - 0.35);
        this.positions[i3 + 2] = w.worldPosition.z + spreadZ;

        this.velocities[i3] = (w.side === 'left' ? -1 : 1) * (0.6 + Math.random() * 1.1);
        this.velocities[i3 + 1] = 1.2 + Math.min(2.2, speedAbs * 0.14) + Math.random() * 0.8;
        this.velocities[i3 + 2] = (Math.random() - 0.5) * 1.4;
        this.life[idx] = 0.32 + Math.random() * 0.24;
      }
    }

    let anyAlive = false;
    for (let i = 0; i < MAX_SPLASH_PARTICLES; i++) {
      const l = this.life[i]!;
      if (l <= 0) {
        this.positions[i * 3 + 1] = -999;
        continue;
      }
      anyAlive = true;
      this.life[i] = l - dt;
      const i3 = i * 3;
      this.velocities[i3 + 1]! -= 9.5 * dt;
      this.positions[i3]! += this.velocities[i3]! * dt;
      this.positions[i3 + 1]! += this.velocities[i3 + 1]! * dt;
      this.positions[i3 + 2]! += this.velocities[i3 + 2]! * dt;
    }

    this.points.visible = anyAlive;
    if (anyAlive) {
      this.positionAttr.needsUpdate = true;
    }
  }
}
