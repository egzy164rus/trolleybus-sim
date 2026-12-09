import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import type {
  CatenaryConfig,
  CityMapConfig,
  RoadsideConfig,
  SimSettingsConfig,
  StopsConfig,
  TrolleybusConfig,
  WireGraph
} from '@config/index';
import type {
  Side,
  SimSnapshot,
  StaticCityWorldData,
  TrafficLightPostView,
  TrafficLightProvider,
  TrafficVehicleView
} from '@shared/index';
import {
  createRendererBackend,
  type RendererBackendInfo,
  type ResolvedShadowProfile,
  resolveShadowProfile
} from './backend/renderer-factory';
import { CameraController } from './camera/camera-controller';
import { type CameraMode, CameraRig } from './camera/camera-rig';
import { createDirectionalAxesGizmo } from './debug/axes-gizmo';
import { RenderDisposer } from './memory/disposer';
import {
  type TurnSignalState,
  TrolleybusVisual,
  type VehicleLiveryType,
  type VehicleModelType
} from './vehicle/trolleybus-mesh';
import { createCatenaryMesh, type CatenaryVisual } from './world/catenary-mesh';
import { createCityRoadMesh } from './world/city-road-renderer';
import { createCityZoneMesh } from './world/city-zone-renderer';
import { DepotUpgradeRenderer } from './world/depot-renderer';
import {
  type DayNightMode,
  EnvironmentSystem,
  type WeatherMode
} from './world/environment-system';
import { createGroundMesh, syncGroundOriginOffset } from './world/ground-mesh';
import { OriginShiftManager } from './world/origin-shift';
import { StaticCityChunkStreamer } from './world/static-city-chunks';
import {
  NewMapTrafficSystem,
  type TrafficCorridorInput
} from './world/newmap-traffic';
import { PedestrianSystem, type SidewalkPathInput } from './world/pedestrian-system';
import { PostFx, resolvePostFxTier } from './backend/post-fx';
import { TileManager, type TileManagerEvent, type TileManifest } from './world/tiles/tile-manager';
import type { TileSource } from './world/tiles/tile-source';
import type { TileData } from './world/tiles/tile-geometry';
import { createRoadsideMesh } from './world/roadside-renderer';
import { createStopsMesh } from './world/stops-mesh';
import { PassengerRenderer } from './world/passenger-renderer';
import { StreetLightSystem } from './world/street-light-renderer';
import { TrafficLightRenderer } from './world/traffic-light-renderer';
import { TrafficVehicleRenderer } from './world/traffic-vehicle-renderer';
import { WheelSplashSystem } from './world/wheel-splash-system';
import { createWireGraphDebugMesh } from './world/wire-graph-debug-mesh';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Единая точка входа слоя render.
 * Инкапсулирует сцену Three.js, WebGL2-рендерер, дневное небо Sky, свет/тени,
 * дорогу, контактную сеть, кузов троллейбуса, камеры и управление GPU-памятью.
 */
export class TrolleybusRenderer {
  private readonly disposer = new RenderDisposer();
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly backendInfo: RendererBackendInfo;
  private readonly shadowProfile: ResolvedShadowProfile;
  private readonly sky: Sky;
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly sunOffset = new THREE.Vector3(24, 38, 18);
  private readonly groundGroup: THREE.Group;
  private readonly catenaryVisual: CatenaryVisual | null = null;
  private readonly stopsGroup: THREE.Group | null = null;
  private readonly wireGraphDebugGroup: THREE.Group | null = null;
  private readonly roadsideGroup: THREE.Group | null = null;
  private readonly cityRoadGroup: THREE.Group | null = null;
  private readonly cityZoneGroup: THREE.Group | null = null;
  private readonly streetLightSystem: StreetLightSystem;
  private readonly passengerRenderer: PassengerRenderer;
  private readonly trafficLightRenderer: TrafficLightRenderer;
  private readonly trafficVehicleRenderer: TrafficVehicleRenderer;
  /** Блок4: трафик по коридорам core (новая карта) + пешеходы на тротуарах. */
  private readonly newMapTraffic = new NewMapTrafficSystem();
  private readonly pedestrianSystem: PedestrianSystem;
  /** Блок5: пост-обработка основной камеры (SMAA + Bloom + Output). */
  private postFx: PostFx | null = null;
  private readonly wheelSplashSystem: WheelSplashSystem;
  private readonly depotRenderer: DepotUpgradeRenderer;
  private readonly environmentSystem: EnvironmentSystem;
  private readonly originShift = new OriginShiftManager(400, 200);
  private chunkStreamer: StaticCityChunkStreamer | null = null;
  private tileManager: TileManager | null = null;
  private readonly groundY: number;
  private lastCamFar = 500;
  private readonly vehicleVisual: TrolleybusVisual;
  private readonly cameraRig: CameraRig;
  private readonly cameraController: CameraController | null = null;
  private readonly leftMirrorCamera: THREE.PerspectiveCamera;
  private readonly rightMirrorCamera: THREE.PerspectiveCamera;
  private readonly leftMirrorRT: THREE.WebGLRenderTarget;
  private readonly rightMirrorRT: THREE.WebGLRenderTarget;
  private readonly mirrorHalfW: number;
  private readonly mirrorFrontZ: number;
  private readonly mirrorRearZ: number;
  private readonly mirrorPosTmp = new THREE.Vector3();
  private readonly mirrorLookTmp = new THREE.Vector3();
  private mirrorsEnabled = false;
  private shadowsEnabled: boolean;
  private lastEnvWallMs = 0;
  private lastEnvSimS = -1;
  private onAutoHeadlightsChange: ((enabled: boolean) => void) | undefined = undefined;

  public constructor(
    canvas: HTMLCanvasElement | null,
    vehicleCfg: TrolleybusConfig,
    simSettings: SimSettingsConfig,
    catenaryCfg?: CatenaryConfig,
    stopsCfg?: StopsConfig,
    wireGraphCfg?: WireGraph,
    roadsideCfg?: RoadsideConfig,
    cityMapCfg?: CityMapConfig,
    customModelUrlOverride?: string
  ) {
    this.scene.background = new THREE.Color(0xc5dcf0);
    this.scene.fog = new THREE.Fog(0xd8e6f2, 220, 780);

    const width = canvas ? Math.max(1, canvas.clientWidth) : 1280;
    const height = canvas ? Math.max(1, canvas.clientHeight) : 720;
    // far = 500 согласован с fog.far = 440 для раннего frustum culling дальних объектов
    this.camera = new THREE.PerspectiveCamera(58, width / height, 0.1, 500);

    if (canvas) {
      const instance = createRendererBackend(canvas, simSettings.graphics);
      this.renderer = instance.renderer;
      this.backendInfo = instance.info;
      this.shadowProfile = instance.shadowProfile;
      this.renderer.setSize(width, height, false);
    } else {
      // Headless-режим только для unit-тестов без WebGL-контекста.
      this.renderer = null;
      this.backendInfo = { backend: 'webgl2', webGpuAvailable: false };
      this.shadowProfile = resolveShadowProfile(simSettings.graphics, false);
    }
    this.shadowsEnabled = this.shadowProfile.enabled;
    this.groundY = simSettings.groundY;
    // Блок5: пост-обработка (SMAA + Bloom + OutputPass). На мобильном тире
    // (pointer: coarse) — только MSAA-мишень, см. resolvePostFxTier. В
    // headless-тестах renderer — мок без getSize/getPixelRatio → без PostFx.
    if (
      this.renderer &&
      simSettings.graphics?.postFx !== false &&
      typeof this.renderer.getSize === 'function' &&
      typeof this.renderer.getPixelRatio === 'function'
    ) {
      this.postFx = new PostFx(
        this.renderer,
        this.scene,
        this.camera,
        resolvePostFxTier(this.shadowProfile.isMobileCoarse),
        this.disposer
      );
    }

    // Процедурное дневное небо (Sky) в пределах camera.far
    this.sky = new Sky();
    this.sky.name = 'procedural-sky';
    this.sky.scale.setScalar(420);
    this.disposer.track(this.sky.geometry);
    this.disposer.track(this.sky.material);
    const skyUniforms = this.sky.material.uniforms as Record<string, THREE.IUniform>;
    if (skyUniforms['turbidity']) skyUniforms['turbidity'].value = 3.5;
    if (skyUniforms['rayleigh']) skyUniforms['rayleigh'].value = 1.6;
    if (skyUniforms['mieCoefficient']) skyUniforms['mieCoefficient'].value = 0.004;
    if (skyUniforms['mieDirectionalG']) skyUniforms['mieDirectionalG'].value = 0.8;
    if (skyUniforms['cloudCoverage']) {
      // Облака: на десктопе плотные, на мобильном тире — редкие (шидер неба
      // считается по пикселям, полный fbm на iPhone не по бюджету).
      skyUniforms['cloudCoverage'].value = this.shadowProfile.isMobileCoarse ? 0.16 : 0.52;
    }
    if (skyUniforms['cloudDensity']) skyUniforms['cloudDensity'].value = 0.55;
    if (skyUniforms['cloudElevation']) skyUniforms['cloudElevation'].value = 0.55;
    if (skyUniforms['cloudSpeed']) skyUniforms['cloudSpeed'].value = 0.00004;
    if (skyUniforms['showSunDisc']) skyUniforms['showSunDisc'].value = 1;
    if (skyUniforms['sunPosition']) {
      (skyUniforms['sunPosition'].value as THREE.Vector3)
        .copy(this.sunOffset)
        .normalize()
        .multiplyScalar(450000);
    }
    this.scene.add(this.sky);

    this.hemi = new THREE.HemisphereLight(0xdbeafe, 0x64748b, 1.15);
    this.scene.add(this.hemi);

    // Солнечный свет с динамическим shadow-фрустумом ±100 м вокруг троллейбуса
    // (Блок1: тени от домов и деревьев в радиусе ~100 м, камера следует за игроком).
    this.sun = new THREE.DirectionalLight(0xfff7ed, 2.2);
    this.sun.name = 'sun-light';
    this.sun.position.copy(this.sunOffset);
    this.sun.castShadow = this.shadowsEnabled;
    this.sun.shadow.mapSize.set(this.shadowProfile.mapSize, this.shadowProfile.mapSize);
    this.sun.shadow.camera.left = -100;
    this.sun.shadow.camera.right = 100;
    this.sun.shadow.camera.top = 100;
    this.sun.shadow.camera.bottom = -100;
    this.sun.shadow.camera.near = 5;
    // Дальность: длина offset солнца (~49 м) + диагональ коробки (~283 м) + запас.
    this.sun.shadow.camera.far = 360;
    this.sun.shadow.bias = -0.0004;
    // При коробке200 м нормаль-сдвиг чуть больше, чтобы не было «плавающих» теней.
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target);

    // Блок1: процедурный IBL — RoomEnvironment → PMREM. Металл и стекло
    // (окна, кузов, хром) ловят реалистичные блики; интенсивность по суткам
    // глушит EnvironmentSystem (ночь =0.15, день =1.0).
    if (this.renderer) {
      try {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const room = new RoomEnvironment();
        const envTarget = pmrem.fromScene(room, 0.04);
        this.scene.environment = envTarget.texture;
        this.disposer.track(envTarget);
        room.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry) mesh.geometry.dispose();
          const mat = mesh.material;
          if (Array.isArray(mat)) {
            for (const m of mat) m.dispose();
          } else if (mat) {
            (mat as THREE.Material).dispose();
          }
        });
        pmrem.dispose();
      } catch (err) {
        // Мок-рендерер в тестах или неполный WebGL-контекст — IBL не критичен.
        console.warn('[render] PMREM-окружение не создано:', err);
      }
    }

    const isStaticCity =
      simSettings.graphics?.cityRoads === true || simSettings.graphics?.staticCity === true;
    this.groundGroup = createGroundMesh(
      simSettings.groundY,
      this.disposer,
      // В режиме статической карты демо-осевые полосы вдоль X=0/X=2.2 не нужны:
      // они выглядят как случайная разметка поверх реальных улиц «Челябы 2».
      isStaticCity,
      // Грунт во дворах: натуральная земля вместо чертёжной синьки.
      isStaticCity ? 'terrain' : 'road-grid',
      // Статический город: подложка опущена на 0.5 м под полосы улиц
      // (z-fighting «провалов» дороги), в демо грунт = дорога, не трогаем.
      isStaticCity ? 0.5 : 0
    );
    this.scene.add(this.groundGroup);

    if (catenaryCfg) {
      this.catenaryVisual = createCatenaryMesh(
        catenaryCfg,
        this.disposer,
        simSettings.groundY,
        this.sunOffset
      );
      this.catenaryVisual.setShadowsEnabled(this.shadowsEnabled);
      this.scene.add(this.catenaryVisual.group);
    }

    if (stopsCfg) {
      this.stopsGroup = createStopsMesh(stopsCfg, simSettings.groundY, this.disposer);
      this.scene.add(this.stopsGroup);
    }

    if (simSettings.graphics?.debugWireGraph === true && wireGraphCfg) {
      this.wireGraphDebugGroup = createWireGraphDebugMesh(wireGraphCfg, this.disposer);
      this.scene.add(this.wireGraphDebugGroup);
    }

    if (simSettings.graphics?.roadside === true && roadsideCfg) {
      this.roadsideGroup = createRoadsideMesh(
        roadsideCfg,
        simSettings.graphics,
        this.disposer,
        cityMapCfg
      );
      this.scene.add(this.roadsideGroup);
    }

    if (simSettings.graphics?.cityRoads === true && cityMapCfg) {
      this.cityRoadGroup = createCityRoadMesh(cityMapCfg, this.disposer);
      this.scene.add(this.cityRoadGroup);
    }

    if (simSettings.graphics?.cityDetails === true && cityMapCfg) {
      this.cityZoneGroup = createCityZoneMesh(cityMapCfg, this.disposer);
      this.scene.add(this.cityZoneGroup);
    }

    this.streetLightSystem = new StreetLightSystem(
      simSettings.graphics?.cityRoads === true,
      this.disposer,
      cityMapCfg
    );
    this.scene.add(this.streetLightSystem.group);

    this.passengerRenderer = new PassengerRenderer(this.disposer);
    this.trafficLightRenderer = new TrafficLightRenderer(this.disposer);
    this.trafficVehicleRenderer = new TrafficVehicleRenderer(this.disposer);
    this.pedestrianSystem = new PedestrianSystem(this.disposer);
    this.scene.add(this.pedestrianSystem.group);
    this.wheelSplashSystem = new WheelSplashSystem(this.disposer);
    this.depotRenderer = new DepotUpgradeRenderer(this.disposer);
    this.scene.add(
      this.passengerRenderer.group,
      this.trafficLightRenderer.group,
      this.trafficVehicleRenderer.group,
      this.wheelSplashSystem.points,
      this.depotRenderer.group
    );

    // Мировое гизмо осей рядом с местом старта (+X восток/право, +Y вверх, -Z север/вперёд).
    const worldGizmo = createDirectionalAxesGizmo(2.2, this.disposer);
    worldGizmo.position.set(-3.5, simSettings.groundY + 0.04, 0);
    this.scene.add(worldGizmo);

    this.vehicleVisual = new TrolleybusVisual(
      vehicleCfg,
      this.disposer,
      simSettings.vehicle?.model ?? 'ziu9',
      simSettings.vehicle?.livery ?? 'classic',
      customModelUrlOverride ?? simSettings.vehicle?.customModelUrl
    );
    this.scene.add(this.vehicleVisual.root);

    this.environmentSystem = new EnvironmentSystem({
      scene: this.scene,
      sky: this.sky,
      sun: this.sun,
      hemi: this.hemi,
      sunOffset: this.sunOffset,
      disposer: this.disposer,
      groundGroup: this.groundGroup,
      cityRoadGroup: this.cityRoadGroup,
      timeScale: simSettings.environment?.timeScale ?? 0.0018,
      dynamicWeather: simSettings.environment?.dynamicWeather ?? true
    });

    this.cameraRig = new CameraRig(this.camera, vehicleCfg, simSettings.groundY);
    this.leftMirrorCamera = new THREE.PerspectiveCamera(48, 108 / 64, 0.25, 160);
    this.rightMirrorCamera = new THREE.PerspectiveCamera(48, 108 / 64, 0.25, 160);
    this.leftMirrorRT = this.disposer.track(
      new THREE.WebGLRenderTarget(192, 128, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter
      })
    );
    this.rightMirrorRT = this.disposer.track(
      new THREE.WebGLRenderTarget(192, 128, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter
      })
    );
    this.vehicleVisual.bindMirrorRenderTargets(
      this.leftMirrorRT.texture,
      this.rightMirrorRT.texture
    );
    this.mirrorHalfW = vehicleCfg.dimensions.width * 0.5;
    this.mirrorFrontZ =
      vehicleCfg.dimensions.frontAxleZ - vehicleCfg.dimensions.frontOverhang;
    this.mirrorRearZ =
      vehicleCfg.dimensions.rearAxleZ + vehicleCfg.dimensions.rearOverhang;

    if (
      canvas &&
      typeof canvas.addEventListener === 'function' &&
      typeof window !== 'undefined'
    ) {
      this.cameraController = new CameraController({
        element: canvas,
        rig: this.cameraRig
      });
    }
  }

  public whenVehicleReady(): Promise<void> {
    return this.vehicleVisual.whenReady();
  }

  public getCameraRig(): CameraRig {
    return this.cameraRig;
  }

  public isHeadlightsEnabled(): boolean {
    return this.vehicleVisual.isHeadlightsEnabled();
  }

  public setHeadlightsEnabled(enabled: boolean): boolean {
    return this.vehicleVisual.setHeadlightsEnabled(enabled);
  }

  public toggleHeadlights(): boolean {
    return this.vehicleVisual.setHeadlightsEnabled(!this.vehicleVisual.isHeadlightsEnabled());
  }

  public isBrakeLightsActive(): boolean {
    return this.vehicleVisual.isBrakeLightsActive();
  }

  public getStreetLightSystem(): StreetLightSystem {
    return this.streetLightSystem;
  }

  /** Пересчёт смещения опор КС по индексу ширины дорог (бордюр). */
  public refreshCatenaryMasts(widthAt: (x: number, z: number) => number): void {
    this.catenaryVisual?.refreshMasts(widthAt);
  }

  /**
   * Фонари улиц из тайлов новой карты (слой street_lamps) — вместо
   * демо-полосы, которая для newmap стоит не в тех координатах.
   */
  public setTileStreetLamps(
    entries: readonly { x: number; z: number; inwardX: number; inwardZ: number }[]
  ): void {
    this.streetLightSystem.setTileSpots(entries);
  }

  public getTurnSignalState(): TurnSignalState {
    return this.vehicleVisual.getTurnSignalState();
  }

  public setTurnSignalState(state: TurnSignalState): TurnSignalState {
    return this.vehicleVisual.setTurnSignalState(state);
  }

  public isWipersEnabled(): boolean {
    return this.vehicleVisual.isWipersEnabled();
  }

  public setWipersEnabled(enabled: boolean): boolean {
    return this.vehicleVisual.setWipersEnabled(enabled);
  }

  public toggleWipers(): boolean {
    return this.vehicleVisual.setWipersEnabled(!this.vehicleVisual.isWipersEnabled());
  }

  public getVehicleModelType(): VehicleModelType {
    return this.vehicleVisual.getVehicleModelType();
  }

  public setVehicleModel(type: VehicleModelType): VehicleModelType {
    return this.vehicleVisual.setVehicleModel(type);
  }

  public toggleVehicleModel(): VehicleModelType {
    return this.vehicleVisual.cycleVehicleModel();
  }

  public getModelMeshNames(): readonly string[] {
    return this.vehicleVisual.getModelMeshNames();
  }

  public getVehicleLivery(): VehicleLiveryType {
    return this.vehicleVisual.getLivery();
  }

  public setVehicleLivery(livery: VehicleLiveryType): VehicleLiveryType {
    return this.vehicleVisual.setLivery(livery);
  }

  public cycleVehicleLivery(): VehicleLiveryType {
    return this.vehicleVisual.cycleLivery();
  }

  public getEnvironmentSystem(): EnvironmentSystem {
    return this.environmentSystem;
  }

  public initCityLife(
    stopsCfg?: StopsConfig,
    trafficPosts?: readonly TrafficLightPostView[],
    cityMapCfg?: CityMapConfig
  ): void {
    if (stopsCfg) {
      this.passengerRenderer.initFromStops(stopsCfg);
    }
    if (trafficPosts && trafficPosts.length > 0) {
      this.trafficLightRenderer.initPosts(trafficPosts);
    }
    if (cityMapCfg) {
      this.depotRenderer.initFromCityMap(cityMapCfg);
    }
  }

  public initStaticCity(
    worldData: StaticCityWorldData,
    chunkRadius = 2,
    initialWorldX = 0,
    initialWorldZ = 0
  ): void {
    if (this.chunkStreamer) {
      this.scene.remove(this.chunkStreamer.group);
      this.chunkStreamer.dispose();
      this.chunkStreamer = null;
    }
    this.chunkStreamer = new StaticCityChunkStreamer(worldData, this.groundY, chunkRadius);
    this.scene.add(this.chunkStreamer.group);
    this.cameraRig.setTopDownHeightM(560);

    const shiftRes = this.originShift.snapTo(initialWorldX, initialWorldZ);
    this.vehicleVisual.setWorldOriginOffset(shiftRes.originX, shiftRes.originZ);
    this.chunkStreamer.update(initialWorldX, initialWorldZ, shiftRes.originX, shiftRes.originZ);
    syncGroundOriginOffset(this.groundGroup, shiftRes.originX, shiftRes.originZ);
  }

  public getChunkStreamer(): StaticCityChunkStreamer | null {
    return this.chunkStreamer;
  }

  /**
   * Потоковая загрузка тайлов LOD новой карты (TileManager).
   * По сути дублирует контракт initStaticCity: свойство group в сцене,
   * origin-shift, первый вызов update для прогрева 3×3 сетки.
   */
  public initTileStreaming(
    manifest: TileManifest,
    source: TileSource,
    parseTile: (bytes: Uint8Array) => TileData,
    initialWorldX = 0,
    initialWorldZ = 0,
    onEvent?: (event: TileManagerEvent) => void
  ): void {
    if (this.tileManager) {
      this.scene.remove(this.tileManager.group);
      this.tileManager.dispose();
      this.tileManager = null;
    }
    this.tileManager = new TileManager({
      manifest,
      source,
      parseTile,
      groundY: this.groundY,
      onEvent
    });
    this.scene.add(this.tileManager.group);
    this.cameraRig.setTopDownHeightM(560);

    const shiftRes = this.originShift.snapTo(initialWorldX, initialWorldZ);
    this.vehicleVisual.setWorldOriginOffset(shiftRes.originX, shiftRes.originZ);
    this.tileManager.update(initialWorldX, initialWorldZ, shiftRes.originX, shiftRes.originZ);
    syncGroundOriginOffset(this.groundGroup, shiftRes.originX, shiftRes.originZ);
  }

  /**
   * Отладочная линия поверх сцены (?debug=1): контактные полилинии
   * из core.json — видно, где фактически лежит КС относительно дорог
   * и нарисованных проводов. depthTest=false → рисуется поверх всего.
   */
  public addDebugPolyline(
    points: readonly (readonly [number, number])[],
    color = 0xff2bd6,
    y = 6.1
  ): void {
    if (points.length < 2) return;
    const geo = this.disposer.track(
      new THREE.BufferGeometry().setFromPoints(
        points.map((p) => new THREE.Vector3(p[0], y, p[1]))
      )
    );
    const mat = this.disposer.track(
      new THREE.LineBasicMaterial({ color, depthTest: false })
    );
    const line = new THREE.Line(geo, mat);
    line.name = 'debug-contact-polyline';
    line.renderOrder = 999;
    this.scene.add(line);
    console.log(
      `[debug-line] added p0=(${points[0]![0]}, ${points[0]![1]}) → world=(${line.position.x}, ${line.position.z})`
    );
  }

  /** Диагностика: снимок всех координатных рамок в текущем кадре. */
  public getDiagInfo(): Record<string, unknown> {
    const camW = new THREE.Vector3();
    this.camera.getWorldPosition(camW);
    const camMat = this.camera.matrixWorld.elements;
    let lineV0: number[] | null = null;
    let lineParent = '';
    let lineMatT: number[] | null = null;
    let lineCulled: boolean | null = null;
    this.scene.traverse((obj) => {
      if (lineV0 || obj.name !== 'debug-contact-polyline') return;
      const line = obj as THREE.Line;
      const pos = line.geometry.getAttribute('position');
      if (!pos) return;
      const v = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0));
      line.updateWorldMatrix(true, false);
      v.applyMatrix4(line.matrixWorld);
      lineV0 = [v.x, v.y, v.z];
      lineParent = line.parent?.name || line.parent?.type || 'none';
      const m = line.matrixWorld.elements;
      lineMatT = [m[12], m[13], m[14]];
      lineCulled = line.frustumCulled;
    });
    const ch = this.vehicleVisual.chassisGroup.position;
    // Первая вершина КС (провод) + её NDC.
    let catV0: number[] | null = null;
    let catNdc: number[] | null = null;
    const cg = this.catenaryVisual?.group;
    if (cg) {
      cg.traverse((obj) => {
        if (catV0 || !(obj instanceof THREE.Mesh)) return;
        const mesh = obj as THREE.Mesh;
        const pos = mesh.geometry.getAttribute('position');
        if (!pos || pos.count === 0) return;
        const v = new THREE.Vector3(pos.getX(0), pos.getY(0), pos.getZ(0));
        mesh.updateWorldMatrix(true, false);
        v.applyMatrix4(mesh.matrixWorld);
        catV0 = [v.x, v.y, v.z];
        const ndc = v.clone().project(this.camera);
        catNdc = [ndc.x, ndc.y, ndc.z];
      });
    }
    return {
      camWorld: [camW.x, camW.y, camW.z],
      camMatT: [camMat[12], camMat[13], camMat[14]],
      camFar: this.camera.far,
      origin: [this.originShift.getOriginX(), this.originShift.getOriginZ()],
      chassis: [ch.x, ch.y, ch.z],
      lineV0World: lineV0,
      lineParent,
      lineMatT,
      lineCulled,
      scenePos: [this.scene.position.x, this.scene.position.y, this.scene.position.z],
      tileStats: this.tileManager?.getStats() ?? null,
      tileGroup: this.tileManager
        ? {
            children: this.tileManager.group.children.length,
            pos0: (() => {
              const c = this.tileManager.group.children[0];
              return c ? [c.position.x, c.position.y, c.position.z, c.visible] : null;
            })(),
            // Детали группы тайла спавна: дети (геометрия дорог/травы).
            kids0: (() => {
              const c = this.tileManager.group.children[0];
              if (!c) return null;
              return c.children.map((k) => [
                k.name || k.type,
                k.visible,
                +k.position.x.toFixed(2),
                +k.position.y.toFixed(2),
                +k.position.z.toFixed(2)
              ]);
            })(),
            visible: this.tileManager.group.visible,
            parentVisible: this.tileManager.group.parent?.visible ?? null
          }
        : null,
      catenaryGrpPos: cg ? [cg.position.x, cg.position.y, cg.position.z] : null,
      catenaryV0World: catV0,
      catenaryV0Ndc: catNdc
    };
  }

  /** Диагностика: спроецировать мировую точку в NDC текущей камерой. */
  public projectDiagPoint(x: number, y: number, z: number): number[] {
    const v = new THREE.Vector3(x, y, z);
    v.project(this.camera);
    return [v.x, v.y, v.z];
  }

  /** Диагностика: сдвинуть отладочные полилинии (проверка рамок координат). */
  public shiftDebugPolylines(dx: number, dz: number): void {
    let n = 0;
    this.scene.traverse((obj) => {
      if (obj.name === 'debug-contact-polyline') {
        obj.position.set(dx, 0, dz);
        n += 1;
      }
    });
    console.log(`[debug-line] shift by (${dx}, ${dz}), n=${n}`);
  }

  /** Диагностика: скрыть/показать отладочные полилинии контактных пар. */
  public setDebugPolylinesVisible(visible: boolean): void {
    let n = 0;
    this.scene.traverse((obj) => {
      if (obj.name === 'debug-contact-polyline') {
        obj.visible = visible;
        n += 1;
      }
    });
    console.log(`[debug-line] visible=${visible} (n=${n})`);
  }

  public getTileManager(): TileManager | null {
    return this.tileManager;
  }

  public getOriginShiftManager(): OriginShiftManager {
    return this.originShift;
  }

  public getDepotRenderer(): DepotUpgradeRenderer {
    return this.depotRenderer;
  }

  public toggleInteriorLight(): boolean {
    return this.vehicleVisual.setInteriorLightEnabled(!this.vehicleVisual.isInteriorLightEnabled());
  }

  public isInteriorLightEnabled(): boolean {
    return this.vehicleVisual.isInteriorLightEnabled();
  }

  public getMirrorRenderTargets(): {
    readonly left: THREE.WebGLRenderTarget;
    readonly right: THREE.WebGLRenderTarget;
  } {
    return {
      left: this.leftMirrorRT,
      right: this.rightMirrorRT
    };
  }

  public updateCityLife(
    trafficLights: TrafficLightProvider | null,
    trafficVehicles: readonly TrafficVehicleView[],
    freeRoam: boolean
  ): void {
    this.passengerRenderer.setFreeRoam(freeRoam);
    this.trafficLightRenderer.update(trafficLights);
    // Новая карта: машины ведёт NewMapTrafficSystem (update()), а не sim-трафик.
    if (!this.newMapTraffic.isActive()) {
      this.trafficVehicleRenderer.update(trafficVehicles);
    }
  }

  /** Блок4: коридоры дорог из core.json — источник движения машин. */
  public setTrafficCorridors(corridors: readonly TrafficCorridorInput[]): void {
    this.newMapTraffic.setCorridors(corridors);
  }

  /** Блок4: тротуары из тайла (слой sidewalks) — маршруты пешеходов. */
  public setTileSidewalkPaths(entries: readonly SidewalkPathInput[]): void {
    this.pedestrianSystem.addSidewalkPaths(entries);
  }

  public getNewMapTraffic(): NewMapTrafficSystem {
    return this.newMapTraffic;
  }

  public getPedestrianSystem(): PedestrianSystem {
    return this.pedestrianSystem;
  }

  public getPassengerRenderer(): PassengerRenderer {
    return this.passengerRenderer;
  }

  public getTrafficLightRenderer(): TrafficLightRenderer {
    return this.trafficLightRenderer;
  }

  public getTrafficVehicleRenderer(): TrafficVehicleRenderer {
    return this.trafficVehicleRenderer;
  }

  public getWheelSplashSystem(): WheelSplashSystem {
    return this.wheelSplashSystem;
  }

  public toggleDayNight(): DayNightMode {
    const mode = this.environmentSystem.toggleDayNight();
    if (mode === 'night' && !this.vehicleVisual.isHeadlightsEnabled()) {
      this.vehicleVisual.setHeadlightsEnabled(true);
      this.onAutoHeadlightsChange?.(true);
    }
    return mode;
  }

  public toggleWeather(): WeatherMode {
    return this.environmentSystem.toggleWeather();
  }

  public setAutoHeadlightsCallback(cb: ((enabled: boolean) => void) | undefined): void {
    this.onAutoHeadlightsChange = cb;
  }

  public getDoorLeafCount(): number {
    return this.vehicleVisual.getDoorLeafCount();
  }

  public getDoorLeafLocalZ(leafIdx: number): number {
    return this.vehicleVisual.getDoorLeafLocalZ(leafIdx);
  }

  public getSteeringWheelAngleRad(): number {
    return this.vehicleVisual.getSteeringWheelAngleRad();
  }

  public getScene(): THREE.Scene {
    return this.scene;
  }

  public getBackendInfo(): RendererBackendInfo {
    return this.backendInfo;
  }

  public getShadowProfile(): ResolvedShadowProfile {
    return this.shadowProfile;
  }

  public isShadowsEnabled(): boolean {
    return this.shadowsEnabled;
  }

  public setShadowsEnabled(enabled: boolean): boolean {
    this.shadowsEnabled = enabled;
    this.sun.castShadow = enabled;
    this.catenaryVisual?.setShadowsEnabled(enabled);
    if (this.renderer) {
      this.renderer.shadowMap.enabled = enabled;
      this.renderer.shadowMap.needsUpdate = true;
    }
    return this.shadowsEnabled;
  }

  public getCameraMode(): CameraMode {
    return this.cameraRig.getMode();
  }

  /** Диагностика: скрыть/показать контактную сеть (провода+мачты). */
  public setCatenaryVisible(visible: boolean): void {
    if (this.catenaryVisual) this.catenaryVisual.group.visible = visible;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
    // Диагностика: координатные рамки (камера/машина/КС/отладочные линии).
    const camW = new THREE.Vector3();
    this.camera.getWorldPosition(camW);
    const ch = this.vehicleVisual.chassisGroup.position;
    const cg = this.catenaryVisual?.group;
    console.log(
      `[camera] ${mode} | camWorld=(${camW.x.toFixed(1)}, ${camW.y.toFixed(1)}, ${camW.z.toFixed(1)})` +
        ` | origin=(${this.originShift.getOriginX()}, ${this.originShift.getOriginZ()})` +
        ` | chassis=(${ch.x.toFixed(1)}, ${ch.z.toFixed(1)})` +
        ` | catenaryGrp=(${cg ? cg.position.x.toFixed(1) : 'n/a'}, ${cg ? cg.position.z.toFixed(1) : 'n/a'})`
    );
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
    this.postFx?.setSize(safeW, safeH);
  }

  /** Блок5: доступ к пост-обработке (тесты/диагностика). */
  public getPostFx(): PostFx | null {
    return this.postFx;
  }

  /**
   * Обновление сцены с интерполяцией между prev и curr по alpha ∈ [0..1].
   * Строго без аллокаций в кадре.
   */
  public update(prev: SimSnapshot, curr: SimSnapshot, alpha: number): void {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const wallDtSec =
      this.lastEnvWallMs > 0
        ? Math.max(0, Math.min(0.1, (nowMs - this.lastEnvWallMs) / 1000))
        : 0.016;
    this.lastEnvWallMs = nowMs;
    const interpSimS = prev.simTimeSec + (curr.simTimeSec - prev.simTimeSec) * alpha;
    const simDtSec =
      this.lastEnvSimS >= 0 ? Math.max(0, Math.min(0.1, interpSimS - this.lastEnvSimS)) : 0;
    this.lastEnvSimS = interpSimS;
    const envDtSec = Math.max(wallDtSec, simDtSec);

    // Мировой стриминг: статичные чанки 1:1 ИЛИ тайлы LOD новой карты —
    // оба живут на одном origin-shift и обновляются в этом же блоке кадра.
    const hasWorldStreaming = this.chunkStreamer !== null || this.tileManager !== null;
    if (hasWorldStreaming) {
      const wx = prev.vehicle.position.x + (curr.vehicle.position.x - prev.vehicle.position.x) * alpha;
      const wz = prev.vehicle.position.z + (curr.vehicle.position.z - prev.vehicle.position.z) * alpha;
      const shiftRes = this.originShift.update(wx, wz);
      const ox = shiftRes.originX;
      const oz = shiftRes.originZ;
      this.vehicleVisual.setWorldOriginOffset(ox, oz);
      this.chunkStreamer?.update(wx, wz, ox, oz);
      this.tileManager?.update(wx, wz, ox, oz);
      if (shiftRes.shifted) {
        syncGroundOriginOffset(this.groundGroup, ox, oz);
      }
      this.passengerRenderer.group.position.set(-ox, 0, -oz);
      this.trafficLightRenderer.group.position.set(-ox, 0, -oz);
      this.trafficVehicleRenderer.group.position.set(-ox, 0, -oz);
      this.wheelSplashSystem.points.position.set(-ox, 0, -oz);
      this.depotRenderer.group.position.set(-ox, 0, -oz);
      if (this.stopsGroup) this.stopsGroup.position.set(-ox, 0, -oz);
      // Контактная сеть живёт в абсолютных координатах — без этого сдвига она
      // остаётся за границей far-плоскости (мир сдвинут на origin), и
      // провода/мачты не видны вовсе. Отладочные полилинии ведут себя иначе
      // (empirically рисуются в кадре) — их сдвигаем отдельно через
      // shiftDebugPolylines при необходимости.
      this.catenaryVisual?.group.position.set(-ox, 0, -oz);
      this.pedestrianSystem.group.position.set(-ox, 0, -oz);
      // Блок4: трафик и пешеходы симулируются в мировых координатах.
      if (this.newMapTraffic.isActive()) {
        this.trafficVehicleRenderer.update(this.newMapTraffic.update(envDtSec, wx, wz));
      }
      this.pedestrianSystem.update(envDtSec, wx, wz);
    }

    const desiredFar =
      hasWorldStreaming && this.cameraRig.getMode() === 'top-down' ? 2400 : 500;
    if (desiredFar !== this.lastCamFar) {
      this.lastCamFar = desiredFar;
      this.camera.far = desiredFar;
      this.camera.updateProjectionMatrix();
    }

    this.vehicleVisual.update(prev, curr, alpha);
    const envRes = this.environmentSystem.update(
      envDtSec,
      this.vehicleVisual.chassisGroup.position
    );
    if (hasWorldStreaming && this.cameraRig.getMode() === 'top-down' && this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = 1400;
      this.scene.fog.far = 2300;
    }

    this.streetLightSystem.update(
      this.environmentSystem.getDayFactor(),
      this.vehicleVisual.chassisGroup.position
    );
    // Светильники на опорах КС гаснут/горят вместе с уличными фонарями.
    const nightFactor = this.streetLightSystem.getNightFactor();
    this.catenaryVisual?.setNightFactor(nightFactor);
    // Блок2: окна домов зажигаются вместе с уличными фонарями.
    this.tileManager?.setNightFactor(nightFactor);
    // Блок5: ночью Bloom ярче (фонари/окна), днём — едва заметен.
    this.postFx?.setNightFactor(nightFactor);
    this.depotRenderer.update(
      this.environmentSystem.getDayFactor(),
      this.vehicleVisual.chassisGroup.position
    );
    this.vehicleVisual.syncNightInteriorLight(this.environmentSystem.isNight());
    this.passengerRenderer.update(curr, envDtSec);
    this.wheelSplashSystem.update(
      envDtSec,
      this.environmentSystem.getRainIntensity(),
      curr.wheels,
      curr.vehicle.forwardSpeedMps
    );
    if (envRes.autoEnableHeadlights && !this.vehicleVisual.isHeadlightsEnabled()) {
      this.vehicleVisual.setHeadlightsEnabled(true);
      this.onAutoHeadlightsChange?.(true);
    }

    this.catenaryVisual?.updateSwitches(curr.switches);
    this.cameraRig.update(
      this.vehicleVisual.chassisGroup.position,
      this.vehicleVisual.chassisGroup.quaternion,
      curr.vehicle.forwardSpeedMps
    );
    this.sun.target.position.copy(this.vehicleVisual.chassisGroup.position);
    this.sun.position.copy(this.vehicleVisual.chassisGroup.position).add(this.sunOffset);
    this.sun.target.updateMatrixWorld();

    // Зеркальные камеры обновляем всегда (для настоящих 3D-зеркал на кузове и при вкл. UI)
    this.updateMirrorCamera(
      this.leftMirrorCamera,
      -this.mirrorHalfW - 0.24,
      -this.mirrorHalfW + 0.1
    );
    this.updateMirrorCamera(
      this.rightMirrorCamera,
      this.mirrorHalfW + 0.24,
      this.mirrorHalfW - 0.1
    );
  }

  private updateMirrorCamera(
    cam: THREE.PerspectiveCamera,
    camLocalX: number,
    lookLocalX: number
  ): void {
    const pos = this.vehicleVisual.chassisGroup.position;
    const quat = this.vehicleVisual.chassisGroup.quaternion;

    this.mirrorPosTmp
      .set(camLocalX, 2.25, this.mirrorFrontZ + 0.45)
      .applyQuaternion(quat)
      .add(pos);
    this.mirrorLookTmp
      .set(lookLocalX, 1.32, this.mirrorRearZ + 2.2)
      .applyQuaternion(quat)
      .add(pos);

    cam.position.copy(this.mirrorPosTmp);
    cam.lookAt(this.mirrorLookTmp);
    cam.updateMatrixWorld();
  }

  public setMirrorsEnabled(enabled: boolean): boolean {
    this.mirrorsEnabled = enabled;
    return this.mirrorsEnabled;
  }

  public isMirrorsEnabled(): boolean {
    return this.mirrorsEnabled;
  }

  public getMirrorCameras(): {
    readonly left: THREE.PerspectiveCamera;
    readonly right: THREE.PerspectiveCamera;
  } {
    return {
      left: this.leftMirrorCamera,
      right: this.rightMirrorCamera
    };
  }

  public render(): void {
    if (!this.renderer) return;

    // 1. Обновление текстур настоящих 3D-зеркал (WebGLRenderTarget)
    if (typeof this.renderer.setRenderTarget === 'function') {
      const prevVis = this.vehicleVisual.root.visible;
      this.vehicleVisual.root.visible = false;
      this.renderer.setRenderTarget(this.leftMirrorRT);
      this.renderer.render(this.scene, this.leftMirrorCamera);
      this.renderer.setRenderTarget(this.rightMirrorRT);
      this.renderer.render(this.scene, this.rightMirrorCamera);
      this.renderer.setRenderTarget(null);
      this.vehicleVisual.root.visible = prevVis;
    }

    if (!this.mirrorsEnabled) {
      if (this.postFx) {
        this.postFx.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }
      return;
    }

    const dom = this.renderer.domElement as HTMLCanvasElement | undefined;
    const viewW = Math.max(1, dom?.clientWidth || 1280);
    const viewH = Math.max(1, dom?.clientHeight || 720);

    if (typeof this.renderer.setScissorTest !== 'function') {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, viewW, viewH);
    if (this.postFx) {
      this.postFx.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    const isNarrow = viewW < 640;
    const mw = isNarrow ? 84 : 108;
    const mh = isNarrow ? 52 : 64;
    const topCss = isNarrow ? 60 : 62;
    const margin = isNarrow ? 6 : 10;
    const yWebGl = Math.max(0, viewH - topCss - mh);

    const aspect = mw / mh;
    if (Math.abs(this.leftMirrorCamera.aspect - aspect) > 0.01) {
      this.leftMirrorCamera.aspect = aspect;
      this.leftMirrorCamera.updateProjectionMatrix();
      this.rightMirrorCamera.aspect = aspect;
      this.rightMirrorCamera.updateProjectionMatrix();
    }

    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setScissorTest(true);

    // Левое зеркало
    this.renderer.setViewport(margin, yWebGl, mw, mh);
    this.renderer.setScissor(margin, yWebGl, mw, mh);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.leftMirrorCamera);

    // Правое зеркало (бортовые двери и задний правый габарит)
    const rightX = Math.max(0, viewW - margin - mw);
    this.renderer.setViewport(rightX, yWebGl, mw, mh);
    this.renderer.setScissor(rightX, yWebGl, mw, mh);
    this.renderer.clear(true, true, false);
    this.renderer.render(this.scene, this.rightMirrorCamera);

    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, viewW, viewH);
    this.renderer.autoClear = prevAutoClear;
  }

  /** Инспекционные методы для unit-тестов геометрии, света, неба и камеры. */
  public getGroundPlaneY(): number {
    const plane = this.groundGroup.getObjectByName('ground-plane');
    return plane ? plane.position.y : Number.NaN;
  }

  public isGroundReceivingShadow(): boolean {
    const plane = this.groundGroup.getObjectByName('ground-plane');
    return plane instanceof THREE.Mesh ? plane.receiveShadow : false;
  }

  public isWireShadowsVisible(): boolean {
    const obj = this.catenaryVisual?.group.getObjectByName('catenary-wire-shadows');
    return obj ? obj.visible : false;
  }

  public getRenderMemoryStats(out: {
    geometries: number;
    textures: number;
    calls: number;
    triangles: number;
    programs?: number;
    roadsideInstances?: number;
  }): void {
    out.roadsideInstances = this.getRoadsideInstanceCount();
    if (!this.renderer) {
      out.geometries = 0;
      out.textures = 0;
      out.calls = 0;
      out.triangles = 0;
      out.programs = 0;
      return;
    }
    const info = this.renderer.info;
    out.geometries = info.memory.geometries;
    out.textures = info.memory.textures;
    out.calls = info.render.calls;
    out.triangles = info.render.triangles;
    out.programs = info.programs ? info.programs.length : 0;
  }

  public getSunLight(): THREE.DirectionalLight {
    return this.sun;
  }

  public getSky(): Sky {
    return this.sky;
  }

  public getCamera(): THREE.PerspectiveCamera {
    return this.camera;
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

  public getWireGraphDebugGroup(): THREE.Group | null {
    return this.wireGraphDebugGroup;
  }

  public getRoadsideGroup(): THREE.Group | null {
    return this.roadsideGroup;
  }

  public getCityRoadGroup(): THREE.Group | null {
    return this.cityRoadGroup;
  }

  public getCityZoneGroup(): THREE.Group | null {
    return this.cityZoneGroup;
  }

  public getRoadsideInstanceCount(): number {
    if (!this.roadsideGroup) return 0;
    let total = 0;
    for (let i = 0; i < this.roadsideGroup.children.length; i++) {
      const child = this.roadsideGroup.children[i];
      if (child instanceof THREE.InstancedMesh) {
        total += child.count;
      }
    }
    return total;
  }

  public getSceneChildCount(): number {
    return this.scene.children.length;
  }

  public getTrackedResourceCount(): number {
    return this.disposer.getCount();
  }

  public dispose(): void {
    this.cameraController?.dispose();
    this.vehicleVisual.dispose();
    this.chunkStreamer?.dispose();
    this.tileManager?.dispose();
    this.postFx?.dispose();
    this.postFx = null;
    this.disposer.disposeAll();
    this.renderer?.dispose();
  }
}
