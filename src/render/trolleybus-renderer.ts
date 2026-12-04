import * as THREE from 'three';
import type {
  CatenaryConfig,
  SimSettingsConfig,
  StopsConfig,
  TrolleybusConfig
} from '@config/index';
import type { Side, SimSnapshot } from '@shared/index';
import { createRendererBackend, type RendererBackendInfo } from './backend/renderer-factory';
import { type CameraMode, CameraRig } from './camera/camera-rig';
import { createDirectionalAxesGizmo } from './debug/axes-gizmo';
import { RenderDisposer } from './memory/disposer';
import { TrolleybusVisual } from './vehicle/trolleybus-mesh';
import { createCatenaryMesh, type CatenaryVisual } from './world/catenary-mesh';
import { createGroundMesh } from './world/ground-mesh';
import { createStopsMesh } from './world/stops-mesh';

/**
 * Единая точка входа слоя render.
 * Инкапсулирует сцену Three.js, WebGL2-рендерер, дорогу, контактную сеть,
 * кузов троллейбуса, камеры и управление GPU-памятью.
 */
export class TrolleybusRenderer {
  private readonly disposer = new RenderDisposer();
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly backendInfo: RendererBackendInfo;
  private readonly groundGroup: THREE.Group;
  private readonly catenaryVisual: CatenaryVisual | null = null;
  private readonly stopsGroup: THREE.Group | null = null;
  private readonly vehicleVisual: TrolleybusVisual;
  private readonly cameraRig: CameraRig;

  public constructor(
    canvas: HTMLCanvasElement | null,
    vehicleCfg: TrolleybusConfig,
    simSettings: SimSettingsConfig,
    catenaryCfg?: CatenaryConfig,
    stopsCfg?: StopsConfig
  ) {
    this.scene.background = new THREE.Color(0x0f172a);
    this.scene.fog = new THREE.Fog(0x0f172a, 120, 450);

    const width = canvas ? Math.max(1, canvas.clientWidth) : 1280;
    const height = canvas ? Math.max(1, canvas.clientHeight) : 720;
    this.camera = new THREE.PerspectiveCamera(58, width / height, 0.1, 800);

    if (canvas) {
      const instance = createRendererBackend(canvas);
      this.renderer = instance.renderer;
      this.backendInfo = instance.info;
      this.renderer.setSize(width, height, false);
    } else {
      // Headless-режим только для unit-тестов без WebGL-контекста.
      this.renderer = null;
      this.backendInfo = { backend: 'webgl2', webGpuAvailable: false };
    }

    const hemi = new THREE.HemisphereLight(0xe2e8f0, 0x334155, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(35, 60, 25);
    this.scene.add(sun);

    this.groundGroup = createGroundMesh(simSettings.groundY, this.disposer);
    this.scene.add(this.groundGroup);

    if (catenaryCfg) {
      this.catenaryVisual = createCatenaryMesh(catenaryCfg, this.disposer);
      this.scene.add(this.catenaryVisual.group);
    }

    if (stopsCfg) {
      this.stopsGroup = createStopsMesh(stopsCfg, simSettings.groundY, this.disposer);
      this.scene.add(this.stopsGroup);
    }

    // Мировое гизмо осей рядом с местом старта (+X восток/право, +Y вверх, -Z север/вперёд).
    const worldGizmo = createDirectionalAxesGizmo(2.2, this.disposer);
    worldGizmo.position.set(-3.5, simSettings.groundY + 0.04, 0);
    this.scene.add(worldGizmo);

    this.vehicleVisual = new TrolleybusVisual(vehicleCfg, this.disposer);
    this.scene.add(this.vehicleVisual.root);

    this.cameraRig = new CameraRig(this.camera, vehicleCfg);
  }

  public getBackendInfo(): RendererBackendInfo {
    return this.backendInfo;
  }

  public getCameraMode(): CameraMode {
    return this.cameraRig.getMode();
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
  }

  public cycleCameraMode(): CameraMode {
    return this.cameraRig.cycleMode();
  }

  public resize(width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer?.setSize(safeW, safeH, false);
  }

  /**
   * Обновление сцены с интерполяцией между prev и curr по alpha ∈ [0..1].
   * Строго без аллокаций в кадре.
   */
  public update(prev: SimSnapshot, curr: SimSnapshot, alpha: number): void {
    this.vehicleVisual.update(prev, curr, alpha);
    this.catenaryVisual?.updateSwitches(curr.switches);
    this.cameraRig.update(
      this.vehicleVisual.chassisGroup.position,
      this.vehicleVisual.chassisGroup.quaternion
    );
  }

  public render(): void {
    this.renderer?.render(this.scene, this.camera);
  }

  /** Инспекционные методы для unit-тестов геометрии (groundY и контакт колёс). */
  public getGroundPlaneY(): number {
    const plane = this.groundGroup.getObjectByName('ground-plane');
    return plane ? plane.position.y : Number.NaN;
  }

  public getWheelBottomY(index: number): number {
    return this.vehicleVisual.getWheelWorldY(index) - this.vehicleVisual.getWheelRadius(index);
  }

  public getCatenaryWireX(segmentId: string, side: Side): number {
    const obj = this.catenaryVisual?.group.getObjectByName(`wire-${segmentId}-${side}`);
    if (!obj) return Number.NaN;
    if (obj instanceof THREE.Mesh && obj.position.x === 0) {
      obj.geometry.computeBoundingBox();
      const bb = obj.geometry.boundingBox;
      if (bb) return (bb.min.x + bb.max.x) * 0.5;
    }
    return obj.position.x;
  }

  public getSwitchMarkerColorHex(switchId: string): number {
    const obj = this.catenaryVisual?.group.getObjectByName(`switch-marker-${switchId}`);
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshBasicMaterial) {
      return obj.material.color.getHex();
    }
    return Number.NaN;
  }

  public getDoorLocalZ(index: number): number {
    return this.vehicleVisual.getDoorLocalZ(index);
  }

  public getStopPositionX(stopId: string): number {
    const obj = this.stopsGroup?.getObjectByName(`stop-${stopId}`);
    return obj ? obj.position.x : Number.NaN;
  }

  public dispose(): void {
    this.vehicleVisual.dispose();
    this.disposer.disposeAll();
    this.renderer?.dispose();
  }
}
