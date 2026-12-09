import * as THREE from 'three';
import type { TrolleybusConfig } from '@config/index';
import type { SimSnapshot } from '@shared/index';
import { createDirectionalAxesGizmo } from '../debug/axes-gizmo';
import { RenderDisposer } from '../memory/disposer';
import { PoleVisualAnimator } from '../trolleybus/pole-visual';
import {
  type LoadedVehicleModel,
  type ModelDoorNode,
  type ModelPoleMount,
  loadVehicleRawScene,
  prepareLoadedVehicleScene
} from './model-loader';
import { buildProceduralSinaraModel } from './procedural-sinara';

export type TurnSignalState = 'off' | 'left' | 'right' | 'hazard';
/** GLB-модели из public/models (без процедурной «Синары»). */
export type GlbVehicleModelType =
  | 'ziu9'
  | 'ziu682_blue'
  | 'btz5276'
  | 'ziu682'
  | 'trolza5265'
  | 'trollino12'
  | 'sinara_v2'
  | 'cityliner'
  | 'ikarus260t'
  | 'ikarus280t';
export type VehicleModelType = GlbVehicleModelType | 'sinara';
export type VehicleLiveryType = 'classic' | 'modern' | 'eco';

export const PARK_MODEL_META: Record<
  GlbVehicleModelType,
  { readonly url: string; readonly label: string }
> = {
  ziu9: { url: './models/ziu9.glb', label: 'ЗиУ-682' },
  ziu682_blue: { url: './models/ziu682-blue.glb', label: 'ЗиУ-682Г' },
  btz5276: { url: './models/btz.glb', label: 'БТЗ-5276' },
  // Модели из архива trolleybus_all_models (extras.role, текстуры вшиты, 0,8–1,1 МБ).
  ziu682: { url: './models/ziu-682.glb', label: 'ЗиУ-682 (классик)' },
  trolza5265: { url: './models/trolza-5265.glb', label: 'ТролЗа 5265' },
  trollino12: { url: './models/trollino-12.glb', label: 'Solaris Trollino 12' },
  sinara_v2: { url: './models/sinara-v2.glb', label: 'Синара v2' },
  cityliner: { url: './models/cityliner-electric.glb', label: 'Cityliner Electric' },
  ikarus260t: { url: './models/ikarus-260t.glb', label: 'Ikarus 260T' },
  ikarus280t: { url: './models/ikarus-280t.glb', label: 'Ikarus 280T' }
};

/** Резервные URL, если основной файл ещё не загружен в public/models/. */
const MODEL_URL_FALLBACKS: Record<GlbVehicleModelType, readonly string[]> = {
  ziu9: ['./models/trolleybus.glb'],
  ziu682_blue: [],
  btz5276: ['./models/btz-5276-04.glb'],
  ziu682: [],
  trolza5265: [],
  trollino12: [],
  sinara_v2: [],
  cityliner: [],
  ikarus260t: [],
  ikarus280t: []
};

/** Порядок перебора кнопкой «Сменить троллейбус». */
const MODEL_CYCLE_ORDER: readonly VehicleModelType[] = [
  'ziu9',
  'ziu682_blue',
  'btz5276',
  'ziu682',
  'trolza5265',
  'trollino12',
  'sinara_v2',
  'cityliner',
  'ikarus260t',
  'ikarus280t'
];

export const LIVERY_PALETTE: Record<
  VehicleLiveryType,
  { readonly bodyMainHex: number; readonly skirtAccentHex: number; readonly label: string }
> = {
  classic: { bodyMainHex: 0xc81e1e, skirtAccentHex: 0xa8091e, label: 'Классика' },
  modern: { bodyMainHex: 0x1d4ed8, skirtAccentHex: 0x0284c7, label: 'Модерн' },
  eco: { bodyMainHex: 0x15803d, skirtAccentHex: 0x16a34a, label: 'Эко' }
};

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
 * 3D-представление троллейбуса с поддержкой двух моделей:
 * - 'ziu9': доработанная GLB-модель ЗиУ-682 (5 створок дверей, поворотный руль Object_6, фары/поворотники по бортам);
 * - 'sinara': процедурная обтекаемая модель «Синара» (ExtrudeGeometry, скруглённая крыша, 6 створок дверей, руль TorusGeometry, круглые фары).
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
  // Штанги из GLB-модели (если ноды найдены) — иначе рисуются процедурные.
  private modelPoleMounts: [ModelPoleMount | null, ModelPoleMount | null] = [null, null];
  private readonly poleBaseLocal = new THREE.Vector3();
  private readonly poleDirLocal = new THREE.Vector3();
  private readonly chassisInvQuat = new THREE.Quaternion();
  private readonly doors: DoorVisual[] = [];
  private readonly poleLengthM: number;
  private readonly leftBaseLocal = new THREE.Vector3();
  private readonly rightBaseLocal = new THREE.Vector3();
  private readonly defaultLeftHeadlightPos = new THREE.Vector3();
  private readonly defaultRightHeadlightPos = new THREE.Vector3();

  // Световое оборудование и дворники (без примитивных наклеенных квадратиков!)
  private readonly headlightSpots: THREE.SpotLight[] = [];
  private readonly headlightFillLight: THREE.PointLight;
  private readonly cabinLight: THREE.PointLight;
  private readonly salonLight: THREE.PointLight;
  private readonly externalMirrorGroup: THREE.Group;
  private readonly leftMirrorMat: THREE.MeshBasicMaterial;
  private readonly rightMirrorMat: THREE.MeshBasicMaterial;
  private readonly wiperPivots: THREE.Group[] = [];
  private readonly wiperGroup: THREE.Group;
  private readonly frontZ: number;
  private readonly floorHeight: number;
  private readonly readyPromise: Promise<void>;

  private headlightsEnabled = true;
  private interiorLightEnabled = false;
  private interiorLightManualOverride: boolean | null = null;
  private brakeLightsActive = false;
  private turnSignalState: TurnSignalState = 'off';
  private wipersEnabled = false;
  private wiperAngleRad = 0.08;
  private wiperLastUpdateMs = 0;
  private wiperPhaseRad = 0;
  private lastSteeringAngleApplied = 0;

  private requestedModelType: VehicleModelType;
  private liveryType: VehicleLiveryType;
  private readonly cfg: TrolleybusConfig;
  private readonly disposer: RenderDisposer;
  private readonly customModelUrl: string | undefined;
  private readonly fallbackStripeMat: THREE.MeshStandardMaterial;
  private readonly loadedModels: Partial<Record<VehicleModelType, LoadedVehicleModel>> = {};
  private readonly modelDisposers: Partial<Record<VehicleModelType, RenderDisposer>> = {};
  private readonly loadingModels: Partial<Record<VehicleModelType, Promise<LoadedVehicleModel | null>>> = {};
  private readonly sinaraModel: LoadedVehicleModel;
  private activeModel: LoadedVehicleModel | null = null;
  private readonly modelWheels: BoundModelWheel[] = [];
  private readonly modelDoors: ModelDoorNode[] = [];
  private readonly doorSmoothRatios: number[] = [0, 0, 0];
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
  private worldOriginX = 0;
  private worldOriginZ = 0;
  private readonly stowedFallbackQuat = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    Math.PI * 0.48
  );

  public constructor(
    cfg: TrolleybusConfig,
    disposer: RenderDisposer,
    initialModelType: VehicleModelType = 'ziu9',
    initialLiveryType: VehicleLiveryType = 'classic',
    customModelUrl?: string
  ) {
    this.cfg = cfg;
    this.disposer = disposer;
    this.requestedModelType = initialModelType;
    this.liveryType = initialLiveryType;
    this.customModelUrl = customModelUrl?.trim() ? customModelUrl.trim() : undefined;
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
    this.frontZ = frontZ;
    this.floorHeight = dim.floorHeight;
    const bodyCenterZ = (frontZ + rearZ) * 0.5;
    const bodyCenterX = (dim.leftSideX + dim.rightSideX) * 0.5;

    // Fallback кузов (на случай, если выбран ziu9, а GLB не загрузился)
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
      new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.6 })
    );
    this.fallbackStripeMat = stripeMat;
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

    // ================= Световое оборудование (SpotLight + PointLight кабины) =================
    // Примитивные квадратные плафоны убраны; emissive управляется на реальных мешах фар/поворотников модели!
    this.defaultLeftHeadlightPos.set(dim.leftSideX + 0.36, dim.floorHeight + 0.36, frontZ - 0.06);
    this.defaultRightHeadlightPos.set(dim.rightSideX - 0.36, dim.floorHeight + 0.36, frontZ - 0.06);

    const spotPositions = [this.defaultLeftHeadlightPos, this.defaultRightHeadlightPos];
    for (let i = 0; i < spotPositions.length; i++) {
      const sp = spotPositions[i]!;
      const spot = new THREE.SpotLight(0xfffbeb, 85, 95, Math.PI / 4.2, 0.48, 1.1);
      spot.name = i === 0 ? 'headlight-spot-left' : 'headlight-spot-right';
      spot.castShadow = false;
      spot.position.set(sp.x, sp.y, sp.z - 0.12);
      spot.target.position.set(sp.x * 0.85, 0, frontZ - 32);
      this.chassisGroup.add(spot, spot.target);
      this.headlightSpots.push(spot);
    }

    this.headlightFillLight = new THREE.PointLight(0xfffbeb, 18, 24, 1.15);
    this.headlightFillLight.name = 'headlight-near-fill';
    this.headlightFillLight.castShadow = false;
    this.headlightFillLight.position.set(bodyCenterX, dim.floorHeight + 0.5, frontZ - 2.2);
    this.chassisGroup.add(this.headlightFillLight);

    this.cabinLight = new THREE.PointLight(0xffe4b5, 0.4, 7.5, 1.4);
    this.cabinLight.name = 'cabin-interior-light';
    this.cabinLight.castShadow = false;
    this.cabinLight.position.set(
      cfg.cabin.driverSeat.x + 0.38,
      cfg.cabin.driverSeat.y + 0.82,
      cfg.cabin.driverSeat.z + 0.45
    );
    this.chassisGroup.add(this.cabinLight);

    this.salonLight = new THREE.PointLight(0xfff1c9, 0, 12.5, 1.3);
    this.salonLight.name = 'salon-interior-light';
    this.salonLight.castShadow = false;
    this.salonLight.position.set(bodyCenterX, dim.roofHeight - 0.28, bodyCenterZ + 0.4);
    this.chassisGroup.add(this.salonLight);

    // ================= Встроенные 3D-зеркала для моделей без отдельных мешей (ЗиУ-682 / БТЗ) =================
    this.leftMirrorMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x94a3b8 }));
    this.rightMirrorMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x94a3b8 }));

    this.externalMirrorGroup = new THREE.Group();
    this.externalMirrorGroup.name = 'trolley-external-3d-mirrors';
    const mArmGeo = disposer.track(new THREE.BoxGeometry(0.24, 0.035, 0.04));
    const mCaseGeo = disposer.track(new THREE.BoxGeometry(0.05, 0.3, 0.16));
    const mGlassGeo = disposer.track(new THREE.PlaneGeometry(0.14, 0.27));
    const mCaseMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6, metalness: 0.25 })
    );

    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? -1 : 1;
      const mX = sign * (dim.width * 0.5 + 0.18);
      const mY = dim.roofHeight - 0.62;
      const mZ = frontZ - 0.08;

      const arm = new THREE.Mesh(mArmGeo, mCaseMat);
      arm.position.set(sign * (dim.width * 0.5 + 0.08), mY + 0.08, mZ);
      const housing = new THREE.Mesh(mCaseGeo, mCaseMat);
      housing.position.set(mX, mY, mZ);
      housing.rotation.y = sign * -0.25;

      const glass = new THREE.Mesh(
        mGlassGeo,
        side === 'left' ? this.leftMirrorMat : this.rightMirrorMat
      );
      glass.name = `trolley-3d-mirror-${side}`;
      glass.position.set(mX - sign * 0.015, mY, mZ + 0.032);
      glass.rotation.y = sign * -0.25;
      // Горизонтальное зеркалирование изображения как в настоящем боковом зеркале
      glass.scale.x = -1;

      this.externalMirrorGroup.add(arm, housing, glass);
    }
    this.chassisGroup.add(this.externalMirrorGroup);

    // ================= Дворники лобового стекла (два тонких BoxGeometry с анимацией по дуге) =================
    this.wiperGroup = new THREE.Group();
    this.wiperGroup.name = 'windshield-wipers-group';
    this.wiperGroup.position.set(0, dim.floorHeight + 0.82, frontZ - 0.05);
    this.chassisGroup.add(this.wiperGroup);

    const wiperMat = disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.45, metalness: 0.4 })
    );
    const armGeo = disposer.track(new THREE.BoxGeometry(0.026, 0.56, 0.018));
    armGeo.translate(0, 0.28, 0);
    const bladeGeo = disposer.track(new THREE.BoxGeometry(0.02, 0.48, 0.024));
    bladeGeo.translate(0.015, 0.52, -0.008);

    const wiperXs = [bodyCenterX - 0.52, bodyCenterX + 0.46];
    for (let i = 0; i < wiperXs.length; i++) {
      const pivot = new THREE.Group();
      pivot.name = i === 0 ? 'windshield-wiper-left' : 'windshield-wiper-right';
      pivot.position.set(wiperXs[i]!, 0, 0);
      pivot.rotation.z = this.wiperAngleRad;
      const arm = new THREE.Mesh(armGeo, wiperMat);
      const blade = new THREE.Mesh(bladeGeo, wiperMat);
      pivot.add(arm, blade);
      this.wiperGroup.add(pivot);
      this.wiperPivots.push(pivot);
    }

    // Двери fallback (скрываются при активной модели ЗиУ или Синары)
    const doorMat = disposer.track(new THREE.MeshStandardMaterial({ color: 0x06b6d4, roughness: 0.4 }));
    for (const d of cfg.cabin.doors) {
      const doorGeo = disposer.track(new THREE.BoxGeometry(0.06, d.height, d.width));
      const doorMesh = new THREE.Mesh(doorGeo, doorMat);
      doorMesh.name = `door-${d.id}`;
      const closedX = d.position.x + 0.02;
      const closedY = d.position.y + d.height * 0.5;
      const closedZ = d.position.z;
      doorMesh.position.set(closedX, closedY, closedZ);
      this.fallbackBodyGroup.add(doorMesh);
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

    // Колёса fallback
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
    for (const p of this.poles) {
      p.shoeMesh.castShadow = false;
    }

    // 1. Создаём процедурную модель Синары (скрыта, оставлена только для совместимости / deepDebug)
    this.sinaraModel = buildProceduralSinaraModel(cfg, disposer);
    this.sinaraModel.group.visible = false;
    this.chassisGroup.add(this.sinaraModel.group);

    if (this.requestedModelType === 'sinara') {
      this.activateModel(this.sinaraModel, 'sinara');
    }

    // 2. Асинхронно загружаем выбранную GLB-модель (customModelUrl или модель из парка)
    if (this.requestedModelType === 'sinara') {
      this.readyPromise = this.ensureGlbModelLoaded('ziu9').then(() => undefined);
    } else {
      const startType = this.requestedModelType;
      const overrideUrl = this.customModelUrl;
      this.readyPromise = this.ensureGlbModelLoaded(startType, overrideUrl).then((loaded) => {
        if (!loaded || this.disposed) return;
        if (this.requestedModelType === startType) {
          this.activateModel(loaded, startType);
        }
      });
    }

    this.setLivery(this.liveryType);
  }

  private disposeOtherGlbModels(keepType: VehicleModelType): void {
    for (const key of Object.keys(this.loadedModels) as VehicleModelType[]) {
      if (key === keepType) continue;
      const model = this.loadedModels[key];
      if (model) {
        if (this.activeModel === model) {
          this.activateModel(null, key);
        }
        this.chassisGroup.remove(model.group);
        delete this.loadedModels[key];
      }
      const disp = this.modelDisposers[key];
      if (disp) {
        disp.disposeAll();
        delete this.modelDisposers[key];
      }
      delete this.loadingModels[key];
    }
  }

  private ensureGlbModelLoaded(
    type: VehicleModelType,
    overrideUrl?: string
  ): Promise<LoadedVehicleModel | null> {
    if (type === 'sinara') return Promise.resolve(this.sinaraModel);
    const cached = this.loadedModels[type];
    if (cached) return Promise.resolve(cached);
    const inFlight = this.loadingModels[type];
    if (inFlight) return inFlight;

    // Перед загрузкой и декодированием новой тяжёлой GLB-модели выгружаем предыдущую из RAM/VRAM (критично для iOS Safari!)
    this.disposeOtherGlbModels(type);

    const primaryUrl = overrideUrl ?? PARK_MODEL_META[type].url;
    // Цепочка URL: основной файл (например ziu9.glb) → резервные → стандартный.
    const urlChain = [primaryUrl];
    if (!overrideUrl) {
      for (const u of MODEL_URL_FALLBACKS[type]) {
        if (!urlChain.includes(u)) urlChain.push(u);
      }
      if (!urlChain.includes(DEFAULT_MODEL_URL)) urlChain.push(DEFAULT_MODEL_URL);
    }
    const promise = (async () => {
      for (let i = 0; i < urlChain.length; i++) {
        const url = urlChain[i]!;
        const raw = await loadVehicleRawScene(url);
        if (raw) {
          if (i > 0) {
            console.warn(`[TrolleybusVisual] Откат на модель ${url} после сбоя ${primaryUrl}`);
          }
          return { raw, url };
        }
      }
      return null;
    })()
      .then((res) => {
        if (!res || this.disposed) return null;
        const { raw, url } = res;
        const localDisposer = new RenderDisposer();
        try {
          const prepared = prepareLoadedVehicleScene(raw, this.cfg, localDisposer);
          prepared.group.visible = false;
          this.chassisGroup.add(prepared.group);
          this.applyLiveryToModel(prepared, this.liveryType);
          this.loadedModels[type] = prepared;
          this.modelDisposers[type] = localDisposer;
          return prepared;
        } catch (err) {
          localDisposer.disposeAll();
          console.warn(`[TrolleybusVisual] Ошибка подготовки 3D-модели (${url}):`, err);
          return null;
        }
      })
      .finally(() => {
        delete this.loadingModels[type];
      });
    this.loadingModels[type] = promise;
    return promise;
  }

  /**
   * Ведёт mount-группы штанг из GLB-модели: позиция = основание (base),
   * поворот — от restDir (покой) к текущему направлению base→shoe.
   * Кадр: локальный кадр шасси (mount — потомок model.group).
   */
  private applyModelPoleMount(
    index: number,
    baseWorld: THREE.Vector3,
    dirWorld: THREE.Vector3,
    lengthM: number
  ): void {
    const m = this.modelPoleMounts[index];
    if (!m) return;
    this.chassisInvQuat.copy(this.chassisGroup.quaternion).invert();
    this.poleBaseLocal
      .copy(baseWorld)
      .sub(this.chassisGroup.position)
      .applyQuaternion(this.chassisInvQuat);
    this.poleDirLocal.copy(dirWorld).applyQuaternion(this.chassisInvQuat);
    m.mount.position.copy(this.poleBaseLocal);
    m.mount.quaternion.setFromUnitVectors(m.restDir, this.poleDirLocal);
    // Модели с extras.role: геометрия штанги единичная вдоль restDir —
    // растягиваем до фактического расстояния base→shoe (наконечник на проводе).
    if (m.stretch) m.stretch.scale.y = Math.max(0.1, lengthM);
  }

  private activateModel(model: LoadedVehicleModel | null, type: VehicleModelType): void {
    for (const m of Object.values(this.loadedModels)) {
      if (m) m.group.visible = false;
    }
    this.sinaraModel.group.visible = false;

    this.activeModel = model;
    this.modelWheels.length = 0;
    this.modelDoors.length = 0;

    // Штанги: если в GLB нашлись ноды штанг — прячем процедурные и ведём mount'ы.
    this.modelPoleMounts = model?.poleMounts
      ? [model.poleMounts[0] ?? null, model.poleMounts[1] ?? null]
      : [null, null];
    for (let i = 0; i < this.poles.length; i++) {
      this.poles[i]!.group.visible = this.modelPoleMounts[i] === null;
    }

    if (model) {
      model.group.visible = true;
      this.fallbackBodyGroup.visible = false;
      for (let i = 0; i < this.wheels.length; i++) {
        this.wheels[i]!.spinGroup.visible = false;
      }
      for (const mw of model.wheels) {
        const idx = this.wheels.findIndex((w) => w.side === mw.side && w.axle === mw.axle);
        if (idx >= 0) {
          this.modelWheels.push({
            wheelIndex: idx,
            steerGroup: mw.steerGroup,
            spinGroup: mw.spinGroup
          });
        }
      }
      for (const md of model.doors) {
        this.modelDoors.push(md);
      }

      // Привязываем SpotLight к позициям фар активной модели
      const hlPos = model.headlightPositions;
      const leftPos = hlPos ? hlPos.left : this.defaultLeftHeadlightPos;
      const rightPos = hlPos ? hlPos.right : this.defaultRightHeadlightPos;
      if (this.headlightSpots[0]) {
        this.headlightSpots[0].position.set(leftPos.x, leftPos.y, leftPos.z - 0.12);
        this.headlightSpots[0].target.position.set(leftPos.x * 0.85, 0, this.frontZ - 32);
      }
      if (this.headlightSpots[1]) {
        this.headlightSpots[1].position.set(rightPos.x, rightPos.y, rightPos.z - 0.12);
        this.headlightSpots[1].target.position.set(rightPos.x * 0.85, 0, this.frontZ - 32);
      }

      // Позиция и наклон дворников под лобовое стекло активной модели
      if (type === 'sinara') {
        this.wiperGroup.position.set(0, this.floorHeight + 0.56, this.frontZ + 0.02);
        this.wiperGroup.rotation.x = -0.18;
      } else {
        this.wiperGroup.position.set(0, this.floorHeight + 0.82, this.frontZ - 0.05);
        this.wiperGroup.rotation.x = 0;
      }

      // Привязка текстур 3D-зеркал к мешам модели (если есть) или отображение встроенных 3D-зеркал
      const hasNativeMirrors = Boolean(model.mirrorMeshes?.left && model.mirrorMeshes?.right);
      if (hasNativeMirrors && model.mirrorMeshes) {
        if (model.mirrorMeshes.left) model.mirrorMeshes.left.material = this.leftMirrorMat;
        if (model.mirrorMeshes.right) model.mirrorMeshes.right.material = this.rightMirrorMat;
        this.externalMirrorGroup.visible = false;
      } else {
        this.externalMirrorGroup.visible = true;
      }
    } else {
      this.fallbackBodyGroup.visible = true;
      this.externalMirrorGroup.visible = true;
      for (let i = 0; i < this.wheels.length; i++) {
        this.wheels[i]!.spinGroup.visible = true;
      }
    }

    this.applyHeadlightsEmissive(this.headlightsEnabled);
    this.applyBrakeLightsEmissive(this.brakeLightsActive);
    this.setTurnSignalState(this.turnSignalState);
  }

  public getVehicleModelType(): VehicleModelType {
    return this.requestedModelType;
  }

  public setVehicleModel(type: VehicleModelType): VehicleModelType {
    this.requestedModelType = type;
    if (type === 'sinara') {
      this.activateModel(this.sinaraModel, 'sinara');
    } else {
      const cached = this.loadedModels[type];
      if (cached) {
        this.activateModel(cached, type);
      } else {
        void this.ensureGlbModelLoaded(type).then((loaded) => {
          if (loaded && !this.disposed && this.requestedModelType === type) {
            this.activateModel(loaded, type);
          }
        });
      }
    }
    return this.requestedModelType;
  }

  public cycleVehicleModel(): VehicleModelType {
    const idx = MODEL_CYCLE_ORDER.indexOf(this.requestedModelType);
    const next = MODEL_CYCLE_ORDER[(idx + 1) % MODEL_CYCLE_ORDER.length] ?? 'ziu9';
    return this.setVehicleModel(next);
  }

  public getModelMeshNames(): readonly string[] {
    if (this.activeModel?.meshNames && this.activeModel.meshNames.length > 0) {
      return this.activeModel.meshNames;
    }
    const names: string[] = [];
    this.chassisGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.visible) {
        names.push(obj.name || '(unnamed)');
      }
    });
    return names;
  }

  private applyLiveryToModel(model: LoadedVehicleModel | null, livery: VehicleLiveryType): void {
    if (!model?.liveryMaterials) return;
    const palette = LIVERY_PALETTE[livery];
    for (const mat of model.liveryMaterials.bodyMain) {
      mat.color.setHex(palette.bodyMainHex);
      mat.needsUpdate = true;
    }
    for (const mat of model.liveryMaterials.skirtAccent) {
      mat.color.setHex(palette.skirtAccentHex);
      mat.needsUpdate = true;
    }
  }

  public getLivery(): VehicleLiveryType {
    return this.liveryType;
  }

  public setLivery(livery: VehicleLiveryType): VehicleLiveryType {
    this.liveryType = livery;
    const palette = LIVERY_PALETTE[livery];
    this.fallbackStripeMat.color.setHex(palette.bodyMainHex);
    for (const m of Object.values(this.loadedModels)) {
      if (m) this.applyLiveryToModel(m, livery);
    }
    return this.liveryType;
  }

  public cycleLivery(): VehicleLiveryType {
    const order: readonly VehicleLiveryType[] = ['classic', 'modern', 'eco'];
    const idx = order.indexOf(this.liveryType);
    const next = order[(idx + 1) % order.length] ?? 'classic';
    return this.setLivery(next);
  }

  public whenReady(): Promise<void> {
    return this.readyPromise;
  }

  public isHeadlightsEnabled(): boolean {
    return this.headlightsEnabled;
  }

  private applyHeadlightsEmissive(enabled: boolean): void {
    const models = [...Object.values(this.loadedModels), this.sinaraModel];
    for (let mIdx = 0; mIdx < models.length; mIdx++) {
      const m = models[mIdx];
      if (!m) continue;
      for (let i = 0; i < m.headlightMeshes.length; i++) {
        const mat = m.headlightMeshes[i]!.material as THREE.MeshStandardMaterial;
        if (mat && 'emissive' in mat && mat.emissive) {
          mat.emissive.setHex(enabled ? 0xfff7d6 : 0x000000);
          mat.emissiveIntensity = enabled ? 2.4 : 0;
        }
      }
      // Габаритные огни (role=tail в новых моделях) — красные, вместе с фарами.
      for (let i = 0; i < m.tailLightMeshes.length; i++) {
        const mat = m.tailLightMeshes[i]!.material as THREE.MeshStandardMaterial;
        if (mat && 'emissive' in mat && mat.emissive) {
          mat.emissive.setHex(enabled ? 0xff2a1a : 0x000000);
          mat.emissiveIntensity = enabled ? 1.6 : 0;
        }
      }
    }
  }

  public bindMirrorRenderTargets(leftTex: THREE.Texture, rightTex: THREE.Texture): void {
    this.leftMirrorMat.map = leftTex;
    this.leftMirrorMat.color.setHex(0xffffff);
    this.leftMirrorMat.needsUpdate = true;

    this.rightMirrorMat.map = rightTex;
    this.rightMirrorMat.color.setHex(0xffffff);
    this.rightMirrorMat.needsUpdate = true;
  }

  public isInteriorLightEnabled(): boolean {
    return this.interiorLightEnabled;
  }

  public setInteriorLightEnabled(enabled: boolean, manual = true): boolean {
    if (manual) {
      this.interiorLightManualOverride = enabled;
    }
    this.interiorLightEnabled = enabled;
    this.salonLight.intensity = enabled ? 2.6 : 0;
    this.cabinLight.intensity = enabled ? 2.4 : this.headlightsEnabled ? 0.9 : 0.35;
    return this.interiorLightEnabled;
  }

  public syncNightInteriorLight(isNight: boolean): boolean {
    if (this.interiorLightManualOverride === null) {
      this.setInteriorLightEnabled(isNight, false);
    }
    return this.interiorLightEnabled;
  }

  public setHeadlightsEnabled(enabled: boolean): boolean {
    this.headlightsEnabled = enabled;
    for (let i = 0; i < this.headlightSpots.length; i++) {
      this.headlightSpots[i]!.intensity = enabled ? 85 : 0;
    }
    this.headlightFillLight.intensity = enabled ? 18 : 0;
    if (!this.interiorLightEnabled) {
      this.cabinLight.intensity = enabled ? 0.9 : 0.35;
    }
    this.applyHeadlightsEmissive(enabled);
    return this.headlightsEnabled;
  }

  public isBrakeLightsActive(): boolean {
    return this.brakeLightsActive;
  }

  private applyBrakeLightsEmissive(active: boolean): void {
    const models = [...Object.values(this.loadedModels), this.sinaraModel];
    for (let mIdx = 0; mIdx < models.length; mIdx++) {
      const m = models[mIdx];
      if (!m) continue;
      for (let i = 0; i < m.brakeLightMeshes.length; i++) {
        const mat = m.brakeLightMeshes[i]!.material as THREE.MeshStandardMaterial;
        if (mat && 'emissive' in mat && mat.emissive) {
          mat.emissive.setHex(active ? 0xff1111 : 0x000000);
          mat.emissiveIntensity = active ? 3.8 : 0;
        }
      }
    }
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
    const targetModel = this.activeModel;
    if (!targetModel) return;

    for (let i = 0; i < targetModel.turnLeftMeshes.length; i++) {
      const mat = targetModel.turnLeftMeshes[i]!.material as THREE.MeshStandardMaterial;
      if (mat && 'emissive' in mat && mat.emissive) {
        mat.emissive.setHex(leftOn ? 0xf97316 : 0x000000);
        mat.emissiveIntensity = leftOn ? 3.0 : 0;
      }
    }
    for (let i = 0; i < targetModel.turnRightMeshes.length; i++) {
      const mat = targetModel.turnRightMeshes[i]!.material as THREE.MeshStandardMaterial;
      if (mat && 'emissive' in mat && mat.emissive) {
        mat.emissive.setHex(rightOn ? 0xf97316 : 0x000000);
        mat.emissiveIntensity = rightOn ? 3.0 : 0;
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
    if (this.activeModel !== null) {
      const leaf =
        this.modelDoors.find((d) => d.index === index && d.slideDir > 0) ??
        this.modelDoors.find((d) => d.index === index) ??
        this.modelDoors[index];
      if (leaf) return leaf.group.position.z;
    }
    return this.doors[index]?.mesh.position.z ?? Number.NaN;
  }

  public getDoorLeafCount(): number {
    if (this.activeModel !== null) return this.modelDoors.length;
    return this.doors.length;
  }

  public getDoorLeafLocalZ(leafIdx: number): number {
    if (this.activeModel !== null && this.modelDoors[leafIdx]) {
      return this.modelDoors[leafIdx]!.group.position.z;
    }
    return this.doors[leafIdx]?.mesh.position.z ?? Number.NaN;
  }

  public getSteeringWheelAngleRad(): number {
    return this.lastSteeringAngleApplied;
  }

  public setWorldOriginOffset(originX: number, originZ: number): void {
    this.worldOriginX = originX;
    this.worldOriginZ = originZ;
  }

  public dispose(): void {
    this.disposed = true;
    for (const disp of Object.values(this.modelDisposers)) {
      disp?.disposeAll();
    }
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
    this.interpPos.x -= this.worldOriginX;
    this.interpPos.z -= this.worldOriginZ;

    this.prevQuat.set(pv.rotation.x, pv.rotation.y, pv.rotation.z, pv.rotation.w);
    this.currQuat.set(cv.rotation.x, cv.rotation.y, cv.rotation.z, cv.rotation.w);
    this.interpQuat.slerpQuaternions(this.prevQuat, this.currQuat, alpha);

    this.chassisGroup.position.copy(this.interpPos);
    this.chassisGroup.quaternion.copy(this.interpQuat);

    // Задние стоп-сигналы: загораются ярко-красным при нажатии педали тормоза (brake > 0)
    const isBraking =
      (cv.brakePedal ?? 0) > 0.01 ||
      (cv.pneumaticBrakePressureBar > 0.25 && !cv.handbrakeActive) ||
      cv.regenBrakeTorqueNm > 10;
    if (isBraking !== this.brakeLightsActive) {
      this.brakeLightsActive = isBraking;
      this.applyBrakeLightsEmissive(isBraking);
    }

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

    const dtMs =
      this.wiperLastUpdateMs > 0 ? Math.min(80, Math.max(0, nowMs - this.wiperLastUpdateMs)) : 16;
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

    // Вращение 3D-руля в кабине: полный выворот руля = 720° (2 оборота в
    // каждую сторону): maxSteerAngleRad 0.68 × 18.48 = 12.566 рад = 720°.
    // Передние колёса = руль / 18.48 (делитель в диапазоне15–20).
    const vehicleSteerRad = pv.steerAngleRad + (cv.steerAngleRad - pv.steerAngleRad) * alpha;
    const wheelVisualAngle = vehicleSteerRad * 18.48;
    this.lastSteeringAngleApplied = wheelVisualAngle;
    if (this.activeModel?.steeringWheel) {
      this.activeModel.steeringWheel.pivot.quaternion.setFromAxisAngle(
        this.activeModel.steeringWheel.axis,
        wheelVisualAngle
      );
    }

    for (let i = 0; i < this.wheels.length; i++) {
      const wVis = this.wheels[i]!;
      const pw = prev.wheels[i]!;
      const cw = curr.wheels[i]!;

      this.wheelPrevPos.set(pw.worldPosition.x, pw.worldPosition.y, pw.worldPosition.z);
      this.wheelCurrPos.set(cw.worldPosition.x, cw.worldPosition.y, cw.worldPosition.z);
      wVis.steerGroup.position.lerpVectors(this.wheelPrevPos, this.wheelCurrPos, alpha);
      wVis.steerGroup.position.x -= this.worldOriginX;
      wVis.steerGroup.position.z -= this.worldOriginZ;

      const steerAngle = pw.steerAngleRad + (cw.steerAngleRad - pw.steerAngleRad) * alpha;
      const spinAngle = pw.spinAngleRad + (cw.spinAngleRad - pw.spinAngleRad) * alpha;

      const halfSteer = steerAngle * 0.5;
      this.steerQuat.set(0, Math.sin(halfSteer), 0, Math.cos(halfSteer));
      wVis.steerGroup.quaternion.copy(this.interpQuat).multiply(this.steerQuat);

      const halfSpin = spinAngle * 0.5;
      wVis.spinGroup.quaternion.set(Math.sin(halfSpin), 0, 0, Math.cos(halfSpin));
    }

    if (this.activeModel !== null) {
      const spinAxis = this.activeModel.spinAxis;
      const spinSign = this.activeModel.spinSign;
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
      this.poleBase.x -= this.worldOriginX;
      this.poleBase.z -= this.worldOriginZ;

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
        this.applyModelPoleMount(i, this.poleBase, this.poleDir, this.poleLengthM);
        continue;
      }

      this.polePrevShoe.set(pp.shoeWorld.x, pp.shoeWorld.y, pp.shoeWorld.z);
      this.poleCurrShoe.set(cp.shoeWorld.x, cp.shoeWorld.y, cp.shoeWorld.z);
      this.poleShoe.lerpVectors(this.polePrevShoe, this.poleCurrShoe, alpha);
      this.poleShoe.x -= this.worldOriginX;
      this.poleShoe.z -= this.worldOriginZ;

      this.poleDir.subVectors(this.poleShoe, this.poleBase);
      const len = this.poleDir.length();

      if (len >= 0.1) {
        pVis.group.position.copy(this.poleBase);
        this.poleDir.divideScalar(len);
        pVis.group.quaternion.setFromUnitVectors(this.upAxis, this.poleDir);
        pVis.rodMesh.scale.y = len;
        pVis.shoeMesh.position.set(0, len, 0);
        this.applyModelPoleMount(i, this.poleBase, this.poleDir, len);
      } else {
        const localBase = i === 0 ? this.leftBaseLocal : this.rightBaseLocal;
        pVis.group.position.copy(localBase).applyQuaternion(this.interpQuat).add(this.interpPos);
        pVis.group.quaternion.copy(this.interpQuat).multiply(this.stowedFallbackQuat);
        pVis.rodMesh.scale.y = this.poleLengthM;
        pVis.shoeMesh.position.set(0, this.poleLengthM, 0);
        this.poleBase
          .copy(localBase)
          .applyQuaternion(this.interpQuat)
          .add(this.interpPos);
        this.poleDir
          .copy(this.upAxis)
          .applyQuaternion(this.stowedFallbackQuat)
          .applyQuaternion(this.interpQuat);
        this.applyModelPoleMount(i, this.poleBase, this.poleDir, this.poleLengthM);
      }
    }

    // Плавная интерполяция разъезжания створок дверей (openRatio уже плавно меняется в SimulationCore)
    for (let dIdx = 0; dIdx < 3; dIdx++) {
      const pd = prev.doors[dIdx] ?? prev.doors[0];
      const cd = curr.doors[dIdx] ?? curr.doors[0];
      this.doorSmoothRatios[dIdx] =
        pd && cd ? pd.openRatio + (cd.openRatio - pd.openRatio) * alpha : 0;
    }

    if (this.activeModel !== null && this.modelDoors.length > 0) {
      for (let i = 0; i < this.modelDoors.length; i++) {
        const md = this.modelDoors[i]!;
        const ratio = this.doorSmoothRatios[md.index] ?? this.doorSmoothRatios[0] ?? 0;
        md.group.position.set(
          md.closedX + 0.055 * ratio,
          md.closedY,
          md.closedZ + md.slideDir * md.slideDistM * ratio
        );
      }
    } else {
      for (let i = 0; i < this.doors.length; i++) {
        const dVis = this.doors[i]!;
        const ratio = this.doorSmoothRatios[i] ?? this.doorSmoothRatios[0] ?? 0;
        dVis.mesh.position.set(
          dVis.closedX + 0.06 * ratio,
          dVis.closedY,
          dVis.closedZ + dVis.width * 0.72 * ratio
        );
      }
    }
  }
}
