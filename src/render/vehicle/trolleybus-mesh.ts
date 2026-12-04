import * as THREE from 'three';
import type { TrolleybusConfig } from '@config/index';
import type { SimSnapshot } from '@shared/index';
import { createDirectionalAxesGizmo } from '../debug/axes-gizmo';
import type { RenderDisposer } from '../memory/disposer';
import { PoleVisualAnimator } from '../trolleybus/pole-visual';
import {
  type LoadedVehicleModel,
  type ModelDoorNode,
  loadVehicleModel
} from './model-loader';

export type TurnSignalState = 'off' | 'left' | 'right' | 'hazard';

interface WheelVisual {
  readonly id: string;
  readonly side: 'left' | 'right';
  readonly axle: 'front' | 'rear';
  readonly steerGroup: THREE.Group;
  readonly spinGroup: THREE.Group;
  readonly radius: number;
}

interface BoundModelWheel {
  readonly wheelIndex: number;
  readonly steerGroup: THREE.Group;
  readonly spinGroup: THREE.Group;
}

interface PoleVisual {
  readonly group: THREE.Group;
  readonly rodMesh: THREE.Mesh;
  readonly shoeMesh: THREE.Mesh;
}

interface DoorVisual {
  readonly mesh: THREE.Mesh;
  readonly closedX: number;
  readonly closedY: number;
  readonly closedZ: number;
  readonly width: number;
}

const DEFAULT_MODEL_URL = './models/trolleybus.glb';

/**
 * 3D-представление троллейбуса (построено строго по TrolleybusConfig, без хардкодов).
 * При успешной загрузке public/models/trolleybus.glb заменяет серые примитивы на 3D-модель
 * с привязкой колёс/дверей к физике, а также добавляет фары, свет кабины, поворотники и дворники.
 */
export class TrolleybusVisual {
  public readonly root: THREE.Group;
  public readonly chassisGroup: THREE.Group;
  private readonly fallbackBodyGroup: THREE.Group;
  private readonly wheels: WheelVisual[] = [];
  private readonly poles: PoleVisual[] = [];
  private readonly poleAnimators: [PoleVisualAnimator, PoleVisualAnimator] = [
    new PoleVisualAnimator(),
    new PoleVisualAnimator()
  ];
  private readonly doors: DoorVisual[] = [];
  private readonly poleLengthM: number;
  private readonly leftBaseLocal = new THREE.Vector3();
  private readonly rightBaseLocal = new THREE.Vector3();

  // Световое оборудование и дворники
  private readonly headlightSpots: THREE.SpotLight[] = [];
  private readonly headlightMat: THREE.MeshStandardMaterial;
  private readonly cabinLight: THREE.PointLight;
  private readonly leftTurnMat: THREE.MeshStandardMaterial;
  private readonly rightTurnMat: THREE.MeshStandardMaterial;
  private readonly wiperPivots: THREE.Group[] = [];
  private readonly readyPromise: Promise<void>;

  private headlightsEnabled = true;
  private turnSignalState: TurnSignalState = 'off';
  private wipersEnabled = false;
  private wiperAngleRad = 0.08;
  private wiperLastUpdateMs = 0;
  private wiperPhaseRad = 0;

  private loadedModel: LoadedVehicleModel | null = null;
  private readonly modelWheels: BoundModelWheel[] = [];
  private readonly modelDoors: ModelDoorNode[] = [];
  private disposed = false;

  // Преаллоцированные scratch-объекты (0 аллокаций в update()).
  private readonly prevPos = new THREE.Vector3();
  private readonly currPos = new THREE.Vector3();
  private readonly interpPos = new THREE.Vector3();
  private readonly prevQuat = new THREE.Quaternion();
  private readonly currQuat = new THREE.Quaternion();
  private readonly interpQuat = new THREE.Quaternion();
  private readonly steerQuat = new THREE.Quaternion();
  private readonly wheelPrevPos = new THREE.Vector3();
  private readonly wheelCurrPos = new THREE.Vector3();
  private readonly polePrevBase = new THREE.Vector3();
  private readonly poleCurrBase = new THREE.Vector3();
  private readonly poleBase = new THREE.Vector3();
  private readonly polePrevShoe = new THREE.Vector3();
  private readonly poleCurrShoe = new THREE.Vector3();
  private readonly poleShoe = new THREE.Vector3();
  private readonly poleDir = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly stowedFallbackQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    Math.PI * 0.48
  );

  public constructor(cfg: TrolleybusConfig, disposer: RenderDisposer) {
    this.root = new THREE.Group();
    this.root.name = 'trolleybus-visual-root';

    this.poleLengthM = cfg.poles.poleLengthM;
    this.leftBaseLocal.set(cfg.poles.leftBase.x, cfg.poles.leftBase.y, cfg.poles.leftBase.z);
    this.rightBaseLocal.set(cfg.poles.rightBase.x, cfg.poles.rightBase.y, cfg.poles.rightBase.z);

    this.chassisGroup = new THREE.Group();
    this.chassisGroup.name = 'trolleybus-chassis';
    this.root.add(this.chassisGroup);

    this.fallbackBodyGroup = new THREE.Group();
    this.fallbackBodyGroup.name = 'trolleybus-fallback-body';
    this.chassisGroup.add(this.fallbackBodyGroup);

    const dim = cfg.dimensions;
    const frontZ = dim.frontAxleZ - dim.frontOverhang;
    const rearZ = dim.rearAxleZ + dim.rearOverhang;
    const bodyCenterZ = (frontZ + rearZ) * 0.5;
    const bodyCenterX = (dim.leftSideX + dim.rightSideX) * 0.5;

    // Нижняя юбка + основной кузов fallback (строго от floorHeight до roofHeight)
    const bodyHeight = dim.roofHeight - dim.floorHeight;
    const bodyCenterY = (dim.floorHeight + dim.roofHeight) * 0.5;

    const bodyGeo = disposer.track(new THREE.BoxGeometry(dim.width, bodyHeight, dim.length));
    const bodyMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xe6edf5,
        roughness: 0.55,
        metalness: 0.1
      })
    );
    const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
    bodyMesh.position.set(bodyCenterX, bodyCenterY, bodyCenterZ);
    this.fallbackBodyGroup.add(bodyMesh);

    const skirtHeight = Math.max(0.15, dim.floorHeight - 0.42);
    const skirtY = dim.floorHeight - skirtHeight * 0.5;
    const skirtWidth = Math.min(dim.frontTrackWidth, dim.rearTrackWidth) - 0.45;
    const skirtGeo = disposer.track(
      new THREE.BoxGeometry(Math.max(0.8, skirtWidth), skirtHeight, dim.length - 0.2)
    );
    const skirtMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 })
    );
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.position.set(bodyCenterX, skirtY, bodyCenterZ);
    this.fallbackBodyGroup.add(skirtMesh);

    const stripeGeo = disposer.track(
      new THREE.BoxGeometry(dim.width + 0.02, 0.45, dim.length + 0.02)
    );
    const stripeMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.6 })
    );
    const stripeMesh = new THREE.Mesh(stripeGeo, stripeMat);
    stripeMesh.position.set(bodyCenterX, dim.floorHeight + 0.55, bodyCenterZ);
    this.fallbackBodyGroup.add(stripeMesh);

    const glassGeo = disposer.track(new THREE.BoxGeometry(dim.width * 0.88, 0.95, 0.05));
    const glassMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.2, metalness: 0.4 })
    );
    const windshield = new THREE.Mesh(glassGeo, glassMat);
    windshield.position.set(bodyCenterX, dim.roofHeight - 0.65, frontZ - 0.01);
    this.fallbackBodyGroup.add(windshield);

    const taillightGeo = disposer.track(new THREE.BoxGeometry(0.28, 0.18, 0.06));
    const taillightMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xef4444 }));
    const tlLeft = new THREE.Mesh(taillightGeo, taillightMat);
    tlLeft.position.set(dim.leftSideX + 0.35, dim.floorHeight + 0.4, rearZ + 0.02);
    const tlRight = new THREE.Mesh(taillightGeo, taillightMat);
    tlRight.position.set(dim.rightSideX - 0.35, dim.floorHeight + 0.4, rearZ + 0.02);
    this.fallbackBodyGroup.add(tlLeft, tlRight);

    const driverGeo = disposer.track(new THREE.BoxGeometry(0.55, 0.35, 0.65));
    const driverMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
    const driverMarker = new THREE.Mesh(driverGeo, driverMat);
    driverMarker.name = 'driver-seat-marker';
    driverMarker.position.set(
      cfg.cabin.driverSeat.x,
      dim.roofHeight + 0.06,
      cfg.cabin.driverSeat.z
    );
    this.fallbackBodyGroup.add(driverMarker);

    // ================= Световое оборудование (работает и с GLB, и с fallback) =================
    // 1. Передние фары: emissive-плафоны + 2 SpotLight на асфальт
    const hlGeo = disposer.track(new THREE.BoxGeometry(0.26, 0.16, 0.06));
    this.headlightMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xfef9c3,
        emissive: 0xfef08a,
        emissiveIntensity: 1.6,
        roughness: 0.25
      })
    );
    const hlLeft = new THREE.Mesh(hlGeo, this.headlightMat);
    hlLeft.name = 'headlight-lamp-left';
    hlLeft.position.set(dim.leftSideX + 0.36, dim.floorHeight + 0.36, frontZ - 0.03);
    const hlRight = new THREE.Mesh(hlGeo, this.headlightMat);
    hlRight.name = 'headlight-lamp-right';
    hlRight.position.set(dim.rightSideX - 0.36, dim.floorHeight + 0.36, frontZ - 0.03);
    this.chassisGroup.add(hlLeft, hlRight);

    const spotPositionsX = [dim.leftSideX + 0.38, dim.rightSideX - 0.38];
    for (let i = 0; i < spotPositionsX.length; i++) {
      const sx = spotPositionsX[i]!;
      const spot = new THREE.SpotLight(0xfffbeb, 4.5, 55, Math.PI / 5.2, 0.45, 1.3);
      spot.name = i === 0 ? 'headlight-spot-left' : 'headlight-spot-right';
      spot.castShadow = false;
      spot.position.set(sx, dim.floorHeight + 0.36, frontZ - 0.06);
      spot.target.position.set(sx * 0.85, 0, frontZ - 26);
      this.chassisGroup.add(spot, spot.target);
      this.headlightSpots.push(spot);
    }

    // 2. Внутренний свет кабины водителя
    this.cabinLight = new THREE.PointLight(0xffe4b5, 1.4, 6.5, 1.6);
    this.cabinLight.name = 'cabin-interior-light';
    this.cabinLight.castShadow = false;
    this.cabinLight.position.set(
      cfg.cabin.driverSeat.x + 0.38,
      cfg.cabin.driverSeat.y + 0.82,
      cfg.cabin.driverSeat.z + 0.45
    );
    this.chassisGroup.add(this.cabinLight);

    // 3. Поворотники (перед/зад, левый/правый)
    const turnGeo = disposer.track(new THREE.BoxGeometry(0.14, 0.12, 0.07));
    this.leftTurnMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xb45309,
        emissive: 0xf97316,
        emissiveIntensity: 0,
        roughness: 0.3
      })
    );
    this.rightTurnMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xb45309,
        emissive: 0xf97316,
        emissiveIntensity: 0,
        roughness: 0.3
      })
    );

    const turnFrontLeft = new THREE.Mesh(turnGeo, this.leftTurnMat);
    turnFrontLeft.name = 'turn-signal-front-left';
    turnFrontLeft.position.set(dim.leftSideX + 0.14, dim.floorHeight + 0.36, frontZ - 0.03);
    const turnRearLeft = new THREE.Mesh(turnGeo, this.leftTurnMat);
    turnRearLeft.name = 'turn-signal-rear-left';
    turnRearLeft.position.set(dim.leftSideX + 0.14, dim.floorHeight + 0.42, rearZ + 0.03);

    const turnFrontRight = new THREE.Mesh(turnGeo, this.rightTurnMat);
    turnFrontRight.name = 'turn-signal-front-right';
    turnFrontRight.position.set(dim.rightSideX - 0.14, dim.floorHeight + 0.36, frontZ - 0.03);
    const turnRearRight = new THREE.Mesh(turnGeo, this.rightTurnMat);
    turnRearRight.name = 'turn-signal-rear-right';
    turnRearRight.position.set(dim.rightSideX - 0.14, dim.floorHeight + 0.42, rearZ + 0.03);

    this.chassisGroup.add(turnFrontLeft, turnRearLeft, turnFrontRight, turnRearRight);

    // 4. Дворники лобового стекла (2 поворотные группы с рычагом и щёткой)
    const wiperMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.35 })
    );
    const armGeo = disposer.track(new THREE.BoxGeometry(0.032, 0.56, 0.022));
    armGeo.translate(0, 0.28, 0);
    const bladeGeo = disposer.track(new THREE.BoxGeometry(0.024, 0.48, 0.03));
    bladeGeo.translate(0.02, 0.52, -0.01);

    const wiperXs = [bodyCenterX - 0.52, bodyCenterX + 0.46];
    for (let i = 0; i < wiperXs.length; i++) {
      const pivot = new THREE.Group();
      pivot.name = i === 0 ? 'windshield-wiper-left' : 'windshield-wiper-right';
      pivot.position.set(wiperXs[i]!, dim.floorHeight + 0.92, frontZ - 0.06);
      pivot.rotation.z = this.wiperAngleRad;
      const arm = new THREE.Mesh(armGeo, wiperMat);
      const blade = new THREE.Mesh(bladeGeo, wiperMat);
      pivot.add(arm, blade);
      this.chassisGroup.add(pivot);
      this.wiperPivots.push(pivot);
    }

    // Двери пассажиров (строго правый борт X > 0) остаются видимыми и с 3D-моделью
    const doorMat = disposer.track(new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4 }));
    for (const d of cfg.cabin.doors) {
      const doorGeo = disposer.track(new THREE.BoxGeometry(0.06, d.height, d.width));
      const doorMesh = new THREE.Mesh(doorGeo, doorMat);
      doorMesh.name = `door-${d.id}`;
      const closedX = d.position.x + 0.02;
      const closedY = d.position.y + d.height * 0.5;
      const closedZ = d.position.z;
      doorMesh.position.set(closedX, closedY, closedZ);
      this.chassisGroup.add(doorMesh);
      this.doors.push({ mesh: doorMesh, closedX, closedY, closedZ, width: d.width });
    }

    // Основания штанг на крыше: левая X < 0 (голубая), правая X > 0 (оранжевая)
    const baseGeo = disposer.track(new THREE.CylinderGeometry(0.14, 0.18, 0.16, 12));
    const leftPoleMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    const rightPoleMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xf97316 }));

    const leftBaseMesh = new THREE.Mesh(baseGeo, leftPoleMat);
    leftBaseMesh.name = 'left-pole-base';
    leftBaseMesh.position.set(cfg.poles.leftBase.x, cfg.poles.leftBase.y, cfg.poles.leftBase.z);
    const rightBaseMesh = new THREE.Mesh(baseGeo, rightPoleMat);
    rightBaseMesh.name = 'right-pole-base';
    rightBaseMesh.position.set(cfg.poles.rightBase.x, cfg.poles.rightBase.y, cfg.poles.rightBase.z);
    this.chassisGroup.add(leftBaseMesh, rightBaseMesh);

    const localGizmo = createDirectionalAxesGizmo(1.1, disposer);
    localGizmo.position.set(0, dim.roofHeight + 0.14, 0);
    this.fallbackBodyGroup.add(localGizmo);

    // Колёса fallback (4 физических + визуальный двойной скат для visualDual === true)
    const tireMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.75 })
    );
    const rimMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.45 })
    );

    for (const w of cfg.wheels) {
      const steerGroup = new THREE.Group();
      steerGroup.name = `wheel-steer-${w.id}`;

      const spinGroup = new THREE.Group();
      spinGroup.name = `wheel-spin-${w.id}`;
      steerGroup.add(spinGroup);

      const tireGeo = disposer.track(new THREE.CylinderGeometry(w.radius, w.radius, w.width, 24));
      tireGeo.rotateZ(Math.PI / 2);

      const rimGeo = disposer.track(
        new THREE.CylinderGeometry(w.radius * 0.56, w.radius * 0.56, w.width + 0.02, 16)
      );
      rimGeo.rotateZ(Math.PI / 2);

      if (w.visualDual) {
        const halfOffset = w.width * 0.55;
        const outerTire = new THREE.Mesh(tireGeo, tireMat);
        outerTire.position.x = w.side === 'left' ? -halfOffset : halfOffset;
        const outerRim = new THREE.Mesh(rimGeo, rimMat);
        outerRim.position.x = outerTire.position.x;

        const innerTire = new THREE.Mesh(tireGeo, tireMat);
        innerTire.position.x = w.side === 'left' ? halfOffset : -halfOffset;
        spinGroup.add(outerTire, outerRim, innerTire);
      } else {
        const outerTire = new THREE.Mesh(tireGeo, tireMat);
        const outerRim = new THREE.Mesh(rimGeo, rimMat);
        spinGroup.add(outerTire, outerRim);
      }

      this.root.add(steerGroup);
      this.wheels.push({
        id: w.id,
        side: w.side,
        axle: w.axle,
        steerGroup,
        spinGroup,
        radius: w.radius
      });
    }

    // Две штанги токоприёмников
    const poleRodGeo = disposer.track(new THREE.CylinderGeometry(0.025, 0.032, 1, 8));
    poleRodGeo.translate(0, 0.5, 0);
    const shoeGeo = disposer.track(new THREE.BoxGeometry(0.1, 0.08, 0.22));
    const leftShoeMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    const rightShoeMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xf97316 }));
    const rodMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.4, metalness: 0.5 })
    );

    const poleSides: ReadonlyArray<{ name: string; shoeMat: THREE.Material }> = [
      { name: 'left', shoeMat: leftShoeMat },
      { name: 'right', shoeMat: rightShoeMat }
    ];
    for (const p of poleSides) {
      const group = new THREE.Group();
      group.name = `pole-visual-${p.name}`;
      const rodMesh = new THREE.Mesh(poleRodGeo, rodMat);
      const shoeMesh = new THREE.Mesh(shoeGeo, p.shoeMat);
      group.add(rodMesh, shoeMesh);
      this.root.add(group);
      this.poles.push({ group, rodMesh, shoeMesh });
    }

    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    leftBaseMesh.castShadow = false;
    rightBaseMesh.castShadow = false;
    hlLeft.castShadow = false;
    hlRight.castShadow = false;
    turnFrontLeft.castShadow = false;
    turnRearLeft.castShadow = false;
    turnFrontRight.castShadow = false;
    turnRearRight.castShadow = false;
    for (const p of this.poles) {
      p.shoeMesh.castShadow = false;
    }

    // Асинхронная загрузка реальной 3D-модели (.glb); до завершения или при ошибке работает fallback.
    this.readyPromise = loadVehicleModel(DEFAULT_MODEL_URL, cfg, disposer).then((loaded) => {
      if (!loaded || this.disposed) return;
      this.loadedModel = loaded;
      this.fallbackBodyGroup.visible = false;
      for (let i = 0; i < this.wheels.length; i++) {
        this.wheels[i]!.spinGroup.visible = false;
      }
      for (let i = 0; i < this.doors.length; i++) {
        this.doors[i]!.mesh.visible = false;
      }
      for (const mw of loaded.wheels) {
        const idx = this.wheels.findIndex((w) => w.side === mw.side && w.axle === mw.axle);
        if (idx >= 0) {
          this.modelWheels.push({
            wheelIndex: idx,
            steerGroup: mw.steerGroup,
            spinGroup: mw.spinGroup
          });
        }
      }
      for (const md of loaded.doors) {
        this.modelDoors.push(md);
      }
      this.chassisGroup.add(loaded.group);
    });
  }

  public whenReady(): Promise<void> {
    return this.readyPromise;
  }

  public isHeadlightsEnabled(): boolean {
    return this.headlightsEnabled;
  }

  public setHeadlightsEnabled(enabled: boolean): boolean {
    this.headlightsEnabled = enabled;
    for (let i = 0; i < this.headlightSpots.length; i++) {
      this.headlightSpots[i]!.intensity = enabled ? 4.5 : 0;
    }
    this.headlightMat.emissiveIntensity = enabled ? 1.6 : 0;
    this.cabinLight.intensity = enabled ? 1.4 : 0.45;
    return this.headlightsEnabled;
  }

  public getTurnSignalState(): TurnSignalState {
    return this.turnSignalState;
  }

  public setTurnSignalState(state: TurnSignalState): TurnSignalState {
    this.turnSignalState = state;
    if (state === 'off') {
      this.applyTurnSignalEmissive(false, false);
    }
    return this.turnSignalState;
  }

  public isWipersEnabled(): boolean {
    return this.wipersEnabled;
  }

  public setWipersEnabled(enabled: boolean): boolean {
    this.wipersEnabled = enabled;
    return this.wipersEnabled;
  }

  private applyTurnSignalEmissive(leftOn: boolean, rightOn: boolean): void {
    this.leftTurnMat.emissiveIntensity = leftOn ? 2.5 : 0;
    this.rightTurnMat.emissiveIntensity = rightOn ? 2.5 : 0;

    if (this.loadedModel) {
      for (let i = 0; i < this.loadedModel.turnLeftMeshes.length; i++) {
        const mat = this.loadedModel.turnLeftMeshes[i]!.material as THREE.MeshStandardMaterial;
        if (mat && 'emissive' in mat && mat.emissive) {
          mat.emissive.setHex(leftOn ? 0xf97316 : 0x000000);
          mat.emissiveIntensity = leftOn ? 2.2 : 0;
        }
      }
      for (let i = 0; i < this.loadedModel.turnRightMeshes.length; i++) {
        const mat = this.loadedModel.turnRightMeshes[i]!.material as THREE.MeshStandardMaterial;
        if (mat && 'emissive' in mat && mat.emissive) {
          mat.emissive.setHex(rightOn ? 0xf97316 : 0x000000);
          mat.emissiveIntensity = rightOn ? 2.2 : 0;
        }
      }
    }
  }

  public getWheelRadius(index: number): number {
    return this.wheels[index]?.radius ?? 0;
  }

  public getWheelWorldY(index: number): number {
    return this.wheels[index]?.steerGroup.position.y ?? 0;
  }

  public getDoorLocalZ(index: number): number {
    if (this.loadedModel !== null && this.modelDoors[index]) {
      return this.modelDoors[index]!.group.position.z;
    }
    return this.doors[index]?.mesh.position.z ?? Number.NaN;
  }

  public dispose(): void {
    this.disposed = true;
  }

  /**
   * Обновляет визуальное состояние по паре снимков { prev, curr } и коэффициенту alpha ∈ [0..1].
   * Строго без аллокаций (new запрещён правилом ESLint).
   */
  public update(prev: SimSnapshot, curr: SimSnapshot, alpha: number): void {
    const pv = prev.vehicle;
    const cv = curr.vehicle;

    this.prevPos.set(pv.position.x, pv.position.y, pv.position.z);
    this.currPos.set(cv.position.x, cv.position.y, cv.position.z);
    this.interpPos.lerpVectors(this.prevPos, this.currPos, alpha);

    this.prevQuat.set(pv.rotation.x, pv.rotation.y, pv.rotation.z, pv.rotation.w);
    this.currQuat.set(cv.rotation.x, cv.rotation.y, cv.rotation.z, cv.rotation.w);
    this.interpQuat.slerpQuaternions(this.prevQuat, this.currQuat, alpha);

    this.chassisGroup.position.copy(this.interpPos);
    this.chassisGroup.quaternion.copy(this.interpQuat);

    // Анимация поворотников (мигание 1.6 Гц) и дворников
    const nowMs = typeof performance !== 'undefined' ? performance.now() : curr.simTimeSec * 1000;
    const blinkOn = (Math.floor(nowMs / 320) & 1) === 0;
    if (this.turnSignalState === 'left') {
      this.applyTurnSignalEmissive(blinkOn, false);
    } else if (this.turnSignalState === 'right') {
      this.applyTurnSignalEmissive(false, blinkOn);
    } else if (this.turnSignalState === 'hazard') {
      this.applyTurnSignalEmissive(blinkOn, blinkOn);
    }

    const dtMs = this.wiperLastUpdateMs > 0 ? Math.min(80, Math.max(0, nowMs - this.wiperLastUpdateMs)) : 16;
    this.wiperLastUpdateMs = nowMs;
    const dtSec = dtMs / 1000;
    if (this.wipersEnabled) {
      this.wiperPhaseRad += dtSec * 4.5;
      this.wiperAngleRad = 0.08 + (Math.sin(this.wiperPhaseRad) * 0.5 + 0.5) * 0.88;
    } else {
      this.wiperAngleRad += (0.08 - this.wiperAngleRad) * Math.min(1, dtSec * 8);
    }
    for (let i = 0; i < this.wiperPivots.length; i++) {
      this.wiperPivots[i]!.rotation.z = this.wiperAngleRad;
    }

    for (let i = 0; i < this.wheels.length; i++) {
      const wVis = this.wheels[i]!;
      const pw = prev.wheels[i]!;
      const cw = curr.wheels[i]!;

      this.wheelPrevPos.set(pw.worldPosition.x, pw.worldPosition.y, pw.worldPosition.z);
      this.wheelCurrPos.set(cw.worldPosition.x, cw.worldPosition.y, cw.worldPosition.z);
      wVis.steerGroup.position.lerpVectors(this.wheelPrevPos, this.wheelCurrPos, alpha);

      const steerAngle = pw.steerAngleRad + (cw.steerAngleRad - pw.steerAngleRad) * alpha;
      const spinAngle = pw.spinAngleRad + (cw.spinAngleRad - pw.spinAngleRad) * alpha;

      const halfSteer = steerAngle * 0.5;
      this.steerQuat.set(0, Math.sin(halfSteer), 0, Math.cos(halfSteer));
      wVis.steerGroup.quaternion.copy(this.interpQuat).multiply(this.steerQuat);

      const halfSpin = spinAngle * 0.5;
      wVis.spinGroup.quaternion.set(Math.sin(halfSpin), 0, 0, Math.cos(halfSpin));
    }

    if (this.loadedModel !== null) {
      const spinAxis = this.loadedModel.spinAxis;
      const spinSign = this.loadedModel.spinSign;
      for (let i = 0; i < this.modelWheels.length; i++) {
        const mw = this.modelWheels[i]!;
        const pw = prev.wheels[mw.wheelIndex]!;
        const cw = curr.wheels[mw.wheelIndex]!;
        const steerAngle = pw.steerAngleRad + (cw.steerAngleRad - pw.steerAngleRad) * alpha;
        const spinAngle =
          (pw.spinAngleRad + (cw.spinAngleRad - pw.spinAngleRad) * alpha) * spinSign;

        const halfSteer = steerAngle * 0.5;
        mw.steerGroup.quaternion.set(0, Math.sin(halfSteer), 0, Math.cos(halfSteer));

        const halfSpin = spinAngle * 0.5;
        if (spinAxis === 'z') {
          mw.spinGroup.quaternion.set(0, 0, Math.sin(halfSpin), Math.cos(halfSpin));
        } else {
          mw.spinGroup.quaternion.set(Math.sin(halfSpin), 0, 0, Math.cos(halfSpin));
        }
      }
    }

    const interpNowS = prev.simTimeSec + (curr.simTimeSec - prev.simTimeSec) * alpha;
    for (let i = 0; i < this.poles.length; i++) {
      const pVis = this.poles[i]!;
      const pp = prev.poles[i]!;
      const cp = curr.poles[i]!;
      const animator = this.poleAnimators[i]!;

      const interpPitch = pp.pitchRad + (cp.pitchRad - pp.pitchRad) * alpha;
      const visualPitch = animator.update(cp.contactState, interpPitch, interpNowS);

      this.polePrevBase.set(pp.baseWorld.x, pp.baseWorld.y, pp.baseWorld.z);
      this.poleCurrBase.set(cp.baseWorld.x, cp.baseWorld.y, cp.baseWorld.z);
      this.poleBase.lerpVectors(this.polePrevBase, this.poleCurrBase, alpha);

      if (cp.contactState === 'dewired' || animator.isAnimating()) {
        const interpYaw = pp.yawOffsetRad + (cp.yawOffsetRad - pp.yawOffsetRad) * alpha;
        const cosP = Math.cos(visualPitch);
        this.poleDir
          .set(-cosP * Math.sin(interpYaw), Math.sin(visualPitch), cosP * Math.cos(interpYaw))
          .applyQuaternion(this.interpQuat)
          .normalize();
        pVis.group.position.copy(this.poleBase);
        pVis.group.quaternion.setFromUnitVectors(this.upAxis, this.poleDir);
        pVis.rodMesh.scale.y = this.poleLengthM;
        pVis.shoeMesh.position.set(0, this.poleLengthM, 0);
        continue;
      }

      this.polePrevShoe.set(pp.shoeWorld.x, pp.shoeWorld.y, pp.shoeWorld.z);
      this.poleCurrShoe.set(cp.shoeWorld.x, cp.shoeWorld.y, cp.shoeWorld.z);
      this.poleShoe.lerpVectors(this.polePrevShoe, this.poleCurrShoe, alpha);

      this.poleDir.subVectors(this.poleShoe, this.poleBase);
      const len = this.poleDir.length();

      if (len >= 0.1) {
        pVis.group.position.copy(this.poleBase);
        this.poleDir.divideScalar(len);
        pVis.group.quaternion.setFromUnitVectors(this.upAxis, this.poleDir);
        pVis.rodMesh.scale.y = len;
        pVis.shoeMesh.position.set(0, len, 0);
      } else {
        const localBase = i === 0 ? this.leftBaseLocal : this.rightBaseLocal;
        pVis.group.position.copy(localBase).applyQuaternion(this.interpQuat).add(this.interpPos);
        pVis.group.quaternion.copy(this.interpQuat).multiply(this.stowedFallbackQuat);
        pVis.rodMesh.scale.y = this.poleLengthM;
        pVis.shoeMesh.position.set(0, this.poleLengthM, 0);
      }
    }

    if (this.loadedModel !== null && this.modelDoors.length > 0) {
      for (let i = 0; i < this.modelDoors.length; i++) {
        const md = this.modelDoors[i]!;
        const pd = prev.doors[i] ?? prev.doors[0];
        const cd = curr.doors[i] ?? curr.doors[0];
        const ratio = pd && cd ? pd.openRatio + (cd.openRatio - pd.openRatio) * alpha : 0;
        md.group.position.set(
          md.closedX + 0.08 * ratio,
          md.closedY,
          md.closedZ + md.widthM * 0.78 * ratio
        );
      }
    } else {
      for (let i = 0; i < this.doors.length; i++) {
        const dVis = this.doors[i]!;
        const pd = prev.doors[i];
        const cd = curr.doors[i];
        const ratio = pd && cd ? pd.openRatio + (cd.openRatio - pd.openRatio) * alpha : 0;
        dVis.mesh.position.set(
          dVis.closedX + 0.08 * ratio,
          dVis.closedY,
          dVis.closedZ + dVis.width * 0.72 * ratio
        );
      }
    }
  }
}
