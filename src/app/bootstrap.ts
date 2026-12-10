import RAPIER from '@dimforge/rapier3d-compat';
import {
  validateCatenaryConfig,
  validateCityMapConfig,
  validateRoadsideConfig,
  validateRouteConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig,
  validateWireGraphConfig
} from '@config/index';
import {
  AITrafficSystem,
  buildStaticCityData,
  generateWireFromMap,
  getDepotStartPose,
  type InitialVehiclePose,
  ScheduleSystem,
  ShiftEconomySystem,
  SimulationCore,
  TrafficLightSystem,
  wireGraphToCatenaryConfig
} from '@core/index';
import type { StaticCityJson, StaticCityWorldData } from '@shared/index';
import {
  buildCoreRouteBundle,
  parseCoreMap,
  parseLodManifest,
  parseTile,
  type CoreContactPolyline,
  type LodManifest
} from '@core/city/core-map-loader';
import { buildWireGraphFromCore, coreStartPose } from '@core/city/core-wire-graph';
import { NewMapSignalSystem } from '@core/traffic/newmap-signals';
import { RoadWidthIndex } from '@render/world/tiles/road-width-index';
import { InputSmoother, KeyboardInputSource, mapRawInputToSimCommand } from '@input/index';
import {
  CrowdAudioPlayer,
  DerailSoundPlayer,
  DerailToast,
  createTileSource,
  TrolleybusRenderer,
  type TrafficCorridorInput,
  type SidewalkPathInput,
  WearAudioPlayer,
  YandexDiskTileSource,
  yandexResourceUrl,
  YANDEX_PUBLIC_KEY,
  fetchWithTimeout
} from '@render/index';

/** Сдвиг полилинии вбок (off > 0 — вправо по ходу), углы сглажены усреднением. */
function offsetPolyline(pts: readonly (readonly [number, number])[], off: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]!;
    const b = pts[Math.min(pts.length - 1, i + 1)]!;
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    out.push([pts[i]![0] - dz * off, pts[i]![1] + dx * off]);
  }
  return out;
}
import catenaryRaw from '../../configs/catenary/test-wire.json';
import cityMapRaw from '../../configs/city-map.json';
import roadsideRaw from '../../configs/roadside.json';
import route1Raw from '../../configs/routes/route-1.json';
import simSettingsDebugCityRaw from '../../configs/sim-settings.debug-city.json';
import simSettingsDebugRoadsideRaw from '../../configs/sim-settings.debug-roadside.json';
import simSettingsRaw from '../../configs/sim-settings.json';
import stopsRaw from '../../configs/stops.json';
import ziu9Raw from '../../configs/vehicles/ziu9.example.json';
import demoWireGraphRaw from '../../configs/wire-graphs/demo-left-switch.json';
import { PoleSoundPlayer } from './audio/pole-sound';
import { RouteAnnouncerSound } from './audio/route-announcer-sound';
import { TractionMotorSound } from './audio/traction-motor-sound';
import { bridgeDerailEvents } from './derail-bridge';
import { GameLoop } from './game-loop';
import { DebugHud, isDebugHudQueryEnabled, isInspectModeQueryEnabled } from './hud/debug-hud';
import { GarageOverlay } from './hud/garage-overlay';
import { MinimapOverlay } from './hud/minimap-overlay';
import { MirrorsOverlay } from './hud/mirrors-overlay';
import { RouteLedHud } from './hud/route-hud';
import { CleanHud } from './hud/clean-hud';
import { showMainMenu } from './ui/main-menu';
import {
  OfflineFirstTileSource,
  offlineCachedBytes,
  prefetchAllTiles,
  registerServiceWorker
} from './offline/offline-cache';
import { RouteSummaryOverlay } from './hud/route-summary';
import { ShiftSummaryOverlay } from './hud/shift-summary';
import { TouchControls } from './input/touch-controls';
import {
  forwardXZFromQuat,
  RouteAnnouncer,
  stopsFromStopsConfig
} from './route-announcer';
import { FixedSimClock, SwitchTraversalSystem } from './switch-traversal-system';
import { TutorialManager } from './tutorial/tutorial-manager';

function updateLoadingOverlay(percent: number, statusText: string): void {
  if (typeof document === 'undefined') return;
  const fill = document.getElementById('loading-progress-fill');
  const status = document.getElementById('loading-status');
  const clamped = Math.max(0, Math.min(100, percent));
  if (fill) {
    fill.style.width = `${clamped}%`;
  }
  const percentEl = document.getElementById('loading-percent');
  if (percentEl) {
    percentEl.textContent = `${Math.round(clamped)}%`;
  }
  if (status) {
    status.textContent = statusText;
  }
}

/** Снова показать загрузочный экран (после главного меню, перед стартом). */
function showLoadingOverlay(): void {
  if (typeof document === 'undefined') return;
  window.clearTimeout(loadingHideTimer);
  const overlay = document.getElementById('loading-overlay');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  overlay.style.display = 'flex';
}

let loadingHideTimer: number | undefined;

function hideLoadingOverlay(): void {
  if (typeof document === 'undefined') return;
  const overlay = document.getElementById('loading-overlay');
  if (!overlay) return;
  overlay.classList.add('hidden');
  window.clearTimeout(loadingHideTimer);
  loadingHideTimer = window.setTimeout(() => {
    overlay.style.display = 'none';
  }, 460);
}

/** lod_manifest.json текстом: локально из public/newmap, иначе — публичная папка Яндекс.Диска. */
async function fetchLodManifestText(): Promise<string> {
  try {
    const res = await fetchWithTimeout('./newmap/lod_manifest.json', 15_000);
    if (res.ok) return await res.text();
  } catch {
    // fallback на Яндекс ниже
  }
  updateLoadingOverlay(22, 'Манифест тайлов: качаем с Яндекс.Диска…');
  const apiRes = await fetchWithTimeout(
    yandexResourceUrl(YANDEX_PUBLIC_KEY, '/lod_manifest.json'),
    20_000
  );
  if (!apiRes.ok) throw new Error(`yandex resolve lod_manifest.json: HTTP ${apiRes.status}`);
  const { file } = (await apiRes.json()) as { file?: string };
  if (!file) throw new Error('yandex: нет ссылки на lod_manifest.json');
  const fileRes = await fetchWithTimeout(file, 45_000);
  if (!fileRes.ok) throw new Error(`yandex download lod_manifest.json: HTTP ${fileRes.status}`);
  return await fileRes.text();
}

/** core.json.gz: локально из public/newmap, иначе — Яндекс.Диск (resolve+download). */
async function fetchCoreMapBytes(): Promise<Uint8Array> {
  try {
    const res = await fetchWithTimeout('./newmap/core.json.gz', 15_000);
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
  } catch {
    // fallback на Яндекс ниже
  }
  updateLoadingOverlay(21, 'Карта города: качаем core.json.gz с Яндекс.Диска…');
  return new YandexDiskTileSource().loadTileGzip('core.json.gz');
}

export async function startApplication(canvas: HTMLCanvasElement): Promise<() => void> {
  updateLoadingOverlay(15, 'Загрузка конфигурации маршрута и города...');

  // 1. Валидация конфигов в runtime перед стартом физики и рендера.
  const searchParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const searchStr = typeof window !== 'undefined' ? window.location.search : '';
  const isDebugMode = isDebugHudQueryEnabled(searchStr);
  let isInspectMode = isInspectModeQueryEnabled(searchStr);
  const useDebugCity = searchParams?.get('debugCity') === '1';
  const useDebugRoadside = searchParams?.get('debugRoadside') === '1';
  const queryModelUrl = searchParams?.get('model')?.trim() || undefined;
  const vehicleCfg = validateTrolleybusConfig(ziu9Raw);
  const simSettings = validateSimSettingsConfig(
    useDebugCity
      ? simSettingsDebugCityRaw
      : useDebugRoadside
        ? simSettingsDebugRoadsideRaw
        : simSettingsRaw
  );
  const useLegacyCity = searchParams?.get('legacyCity') === '1' || useDebugCity;
  // ?map=new — новая карта (core.json.gz + lod_manifest + стриминг тайлов):
  // имеет приоритет над статичной картой и демо-городом.
  const useNewMap = searchParams?.get('map') === 'new';
  const isStaticCityMode =
    !useNewMap &&
    !useLegacyCity &&
    !useDebugRoadside &&
    simSettings.graphics?.staticCity === true;

  let stopsCfg = validateStopsConfig(stopsRaw);
  let routeCfg = validateRouteConfig(route1Raw, stopsCfg);
  const roadsideCfg = validateRoadsideConfig(roadsideRaw);
  let cityMapCfg = validateCityMapConfig(cityMapRaw);
  const isCityMode = !useNewMap && (useDebugCity || simSettings.graphics?.cityRoads === true);
  let wireGraphCfg = isCityMode
    ? generateWireFromMap(cityMapCfg)
    : validateWireGraphConfig(demoWireGraphRaw);
  let catenaryCfg = isCityMode
    ? wireGraphToCatenaryConfig(wireGraphCfg)
    : validateCatenaryConfig(catenaryRaw);
  let staticCityWorld: StaticCityWorldData | undefined;
  let newMapManifest: LodManifest | undefined;
  /** Индекс ширины проезжейной части: опоры КС к бордюру + фонари из тайлов. */
  let roadWidthIndex: RoadWidthIndex | undefined;
  /** Светофоры новой карты на перекрёстках маршрутов (Г→Ж→К по игровому времени). */
  let newMapSignalSystem: NewMapSignalSystem | null = null;
  /** Возврат в главное меню (?map=new): остановка цикла и повторный выбор рейса. */
  let backToMenu: (() => Promise<void>) | undefined;
  let initialPose: InitialVehiclePose;
  /** Источник тайлов новой карты: игра читает через него же (с офлайн-кэшем). */
  let newMapTileSource: OfflineFirstTileSource | undefined;
  /** contact_polylines для отладочных линий поверх сцены (?debug=1). */
  let newMapContactPolylines: readonly CoreContactPolyline[] | undefined;
  // Блок4: коридоры дорог → трафик InstancedMesh (общие полосы; транзитная
  // полоса занята троллейбусом — см. NewMapTrafficSystem).
  let newMapTrafficCorridors: TrafficCorridorInput[] = [];

  if (useNewMap) {
    // Старте новой карты: только core.json.gz (провода/маршруты), манифест
    // тайлов и точка старта на маршруте. Тайлы подгружаются стримингом.
    updateLoadingOverlay(20, 'Загрузка core.json.gz и манифеста тайлов...');
    void registerServiceWorker();
    let coreBytes: Uint8Array;
    let manifestBytes: Uint8Array;
    try {
      [coreBytes, manifestBytes] = await Promise.all([
        offlineCachedBytes('newmap/core.json.gz', fetchCoreMapBytes),
        offlineCachedBytes('newmap/lod_manifest.json', async () =>
          new TextEncoder().encode(await fetchLodManifestText())
        )
      ]);
    } catch (err) {
      // Без этого iOS-юзер вечно висит на20% с молча отклонённым промисом.
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[newmap] загрузка карты не удалась:', err);
      updateLoadingOverlay(20, `Ошибка загрузки карты: ${msg}. Обновите страницу.`);
      throw err;
    }
    const coreMap = parseCoreMap(coreBytes);
    const manifest = parseLodManifest(new TextDecoder().decode(manifestBytes));
    newMapManifest = manifest;
    // Ширина дорог из core-коридоров — сразу для опор КС; тайлы (roads)
    // уточнят индекс при стриминге (см. initTileStreaming ниже).
    roadWidthIndex = new RoadWidthIndex();
    roadWidthIndex.addCoreCorridors(coreMap.road_corridors);

    updateLoadingOverlay(32, 'Контактная сеть новой карты...');
    wireGraphCfg = buildWireGraphFromCore(coreMap);
    catenaryCfg = wireGraphToCatenaryConfig(wireGraphCfg);
    newMapContactPolylines = coreMap.contact_polylines;
    newMapTrafficCorridors = coreMap.road_corridors.map((r) => ({
      x1: r.x1,
      z1: r.z1,
      x2: r.x2,
      z2: r.z2,
      laneWidthM: r.lane_width_m ?? 3.5,
      twoWay: (r as { osm_oneway?: string }).osm_oneway !== 'yes'
    }));
    // Диагностика контактной сети (?map=new): видно в консоли Safari/DevTools.
    console.log(
      `[newmap] wireGraph edges: ${wireGraphCfg.edges.length} | catenary segments: ${catenaryCfg.segments.length}` +
        ` | poles: ${coreMap.poles.length} | contact_polylines: ${coreMap.contact_polylines.length}` +
        ` | height_m: ${coreMap.contact_polylines[0]?.height_m ?? '?'}`
    );
    const pl7 = coreMap.contact_polylines.filter((p) => p.route_id === '7_forward');
    console.log(
      `[newmap] pl7 runtime pts[0]: ${JSON.stringify(pl7.map((p) => [p.side, p.points[0], p.points[1]]))}`
    );

    // Один источник тайлов на всех: игра читает из офлайн-кэша,
    // претч из меню пишет в тот же кэш (ключи __offline__/…).
    const tilesParam = searchParams?.get('tiles');
    const tilesMode = tilesParam === 'local' || tilesParam === 'yandex' ? tilesParam : 'auto';
    newMapTileSource = new OfflineFirstTileSource(createTileSource(tilesMode));

    // Главное меню (режим / маршрут / троллейбус) — после загрузки core+манифеста
    // и до RAPIER/симуляции: выбор становится стартовой позой и режимом игры.
    updateLoadingOverlay(62, 'Город готов — выберите рейс');
    hideLoadingOverlay();
    const menu = showMainMenu(
      Object.keys(coreMap.vehicle_paths),
      searchParams?.get('route') ?? undefined
    );
    // Фоновое скачивание всех тайлов в Cache API — прогресс виден в меню,
    // после «Поехали» догружается молча (возобновляемо, без срыва претча).
    void prefetchAllTiles(manifest, newMapTileSource, {
      concurrency: 6,
      onProgress: (p) => menu.setOfflineProgress(p.processed, p.total, p.failed)
    }).catch(() => {});

    const choice = await menu.choice;
    isInspectMode = isInspectModeQueryEnabled(searchStr) || choice.mode === 'free';
    // Остановки и расписание ВЫБРАННОГО маршрута (7/12/14/17): фильтрация
    // под choice.routeId — LED-табло, автоинформатор (audio) и пассажиры
    // в «Карьере» работают по реальным остановкам маршрута, а не по всем
    // узлам карты и не по демо-остановкам route-1.
    const routeBundle = buildCoreRouteBundle(coreMap, choice.routeId);
    if (routeBundle) {
      stopsCfg = routeBundle.stops;
      routeCfg = routeBundle.route;
    }
    showLoadingOverlay();
    updateLoadingOverlay(68, `Маршрут ${choice.routeId.split('_')[0]} · запуск симуляции`);

    const start = coreStartPose(coreMap, choice.routeId);
    initialPose = {
      x: start.x,
      z: start.z,
      yawRad: start.yawRad,
      polesStowed: false,
      initialDoorsOpen: false
    };

    // Светофоры на перекрёстках выбранного маршрута (данные core.json).
    newMapSignalSystem = NewMapSignalSystem.build(coreMap, choice.routeId);

    // «В меню»: останавливаем игровой цикл и показываем главное меню заново
    // (handle.choice одноразовый — нужен НОВЫЙ вызов showMainMenu).
    let menuReturning = false;
    backToMenu = async () => {
      if (menuReturning) return;
      menuReturning = true;
      loop?.stop();
      const again = showMainMenu(
        Object.keys(coreMap.vehicle_paths),
        searchParams?.get('route') ?? undefined
      );
      void prefetchAllTiles(manifest, newMapTileSource!, {
        concurrency: 6,
        onProgress: (p) => again.setOfflineProgress(p.processed, p.total, p.failed)
      }).catch(() => {});
      const nextChoice = await again.choice;
      isInspectMode = isInspectModeQueryEnabled(searchStr) || nextChoice.mode === 'free';
      // Смена маршрута в меню — пересобираем остановки/расписание под него
      // (до resetVehicle: новый SimulationCore создастся с ними).
      const nextBundle = buildCoreRouteBundle(coreMap, nextChoice.routeId);
      if (nextBundle) {
        stopsCfg = nextBundle.stops;
        routeCfg = nextBundle.route;
        announcerStops = stopsFromStopsConfig(stopsCfg);
      }
      const nextStart = coreStartPose(coreMap, nextChoice.routeId);
      initialPose = {
        x: nextStart.x,
        z: nextStart.z,
        yawRad: nextStart.yawRad,
        polesStowed: false,
        initialDoorsOpen: false
      };
      freeRoamMode = isInspectMode;
      newMapSignalSystem = NewMapSignalSystem.build(coreMap, nextChoice.routeId);
      renderer.getTrafficLightRenderer().initPosts(newMapSignalSystem.getPosts());
      motorSound.setMuted(isInspectMode);
      crowdAudio.setMuted(isInspectMode);
      derailSound.setEnabled(!isInspectMode);
      input.setHandbrake(!isInspectMode);
      resetVehicle();
      // Сброс состояния рейса под новый маршрут: объявления уже звучали,
      // расписание должно начинаться с первой остановки. Автономный ход
      // выключается вместе со старым ядром симуляции.
      routeAnnouncer.reset();
      scheduleSystem.reset();
      cleanHud.setAutonomousActive(false);
      menuReturning = false;
      loop?.start();
    };
  } else if (isStaticCityMode) {
    updateLoadingOverlay(28, 'Загрузка статичной карты города 1:1...');
    const staticMod = await import('../../configs/static-city.json');
    const built = buildStaticCityData(staticMod.default as unknown as StaticCityJson);
    staticCityWorld = built.world;
    wireGraphCfg = built.wireGraph;
    catenaryCfg = built.catenary;
    stopsCfg = built.stops;
    cityMapCfg = built.cityMapCompat;
    const requestedRoute = searchParams?.get('route') ?? '7_forward';
    routeCfg =
      built.routes[requestedRoute] ??
      built.routes['7_forward'] ??
      Object.values(built.routes)[0]!;
    initialPose = {
      x: built.startPose.x,
      z: built.startPose.z,
      yawRad: built.startPose.yawRad,
      polesStowed: false,
      initialDoorsOpen: false
    };
  } else {
    const depotPose = isCityMode ? getDepotStartPose(cityMapCfg, 'depot_4_amz') : null;
    initialPose = depotPose
      ? {
          x: depotPose.x,
          z: depotPose.z,
          yawRad: depotPose.yawRad,
          polesStowed: false,
          initialDoorsOpen: false
        }
      : {
          x: 0,
          z: 0,
          yawRad: 0,
          polesStowed: !isInspectMode,
          initialDoorsOpen: !isInspectMode
        };
  }

  updateLoadingOverlay(40, 'Инициализация физического движка...');

  // 2. Асинхронная инициализация Rapier WASM.
  await RAPIER.init();

  updateLoadingOverlay(68, 'Построение города и контактной сети...');

  let core = new SimulationCore(
    vehicleCfg,
    simSettings,
    catenaryCfg,
    0,
    stopsCfg,
    routeCfg,
    initialPose
  );
  if (useNewMap) {
    console.log(
      `[newmap] wireModel in SimulationCore: ${core.hasWireModel()} | polesStowed at spawn: ${initialPose.polesStowed}`
    );
  }
  const simClock = new FixedSimClock();
  const switchTraversalSystem = simSettings.switchTraversal
    ? new SwitchTraversalSystem({
        graph: wireGraphCfg,
        config: simSettings.switchTraversal,
        clock: simClock
      })
    : null;
  const input = new KeyboardInputSource();
  input.setHandbrake(!isInspectMode);
  const inputSmoother = new InputSmoother();
  /** Накопительная педаль газа: шкала0..1 → сила тяги (блок «газ»). */
  const THROTTLE_RISE_SEC = 1.5;
  let throttleLevel = 0;
  const renderer = new TrolleybusRenderer(
    canvas,
    vehicleCfg,
    simSettings,
    isStaticCityMode ? undefined : catenaryCfg,
    isStaticCityMode ? undefined : stopsCfg,
    wireGraphCfg,
    roadsideCfg,
    isStaticCityMode ? undefined : cityMapCfg,
    queryModelUrl
  );
  if (useNewMap) {
    // Опоры КС: смещение к бордюру по индексу ширины (core-коридоры → тайлы).
    if (roadWidthIndex) renderer.refreshCatenaryMasts(roadWidthIndex.widthAt);
    // Демо-фонари вдоль X=0 для newmap неверны — ждём точки из тайлов.
    renderer.setTileStreetLamps([]);
    renderer.setTrafficCorridors(newMapTrafficCorridors);
  }
  // ?map=new&debug=1: магента-линии contact_polylines поверх сцены —
  // видно, где фактически проходит контактная сеть.
  if (useNewMap && isDebugMode && newMapContactPolylines) {
    for (const pl of newMapContactPolylines) renderer.addDebugPolyline(pl.points);
    console.log(`[newmap] debug polylines drawn: ${newMapContactPolylines.length}`);
    // Диагностика: доступ к рендереру и ядру из Playwright (скриншоты КС,
    // телепорт к перекрёстку для кадра светофоров). Только ?debug=1.
    (globalThis as Record<string, unknown>).__renderer = renderer;
    (globalThis as Record<string, unknown>).__getCore = () => core;
  }
  if (isInspectMode) {
    renderer.getEnvironmentSystem().setLockedClearDay(true);
  }
  if (staticCityWorld) {
    renderer.initStaticCity(
      staticCityWorld,
      simSettings.graphics?.chunkRadius ?? 2,
      initialPose.x,
      initialPose.z
    );
  }
  // --- Новая карта: уточнение индекса дорог и сбор фонарей из тайлов ---
  const tileLampEntries: { x: number; z: number; inwardX: number; inwardZ: number }[] = [];
  let mastRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleMastRefresh = (): void => {
    if (!roadWidthIndex) return;
    if (mastRefreshTimer !== null) clearTimeout(mastRefreshTimer);
    mastRefreshTimer = setTimeout(() => {
      mastRefreshTimer = null;
      if (roadWidthIndex) renderer.refreshCatenaryMasts(roadWidthIndex.widthAt);
    }, 300);
  };
  const collectTileStreetLamps = (tile: ReturnType<typeof parseTile>): void => {
    const lamps = tile.layers['street_lamps'];
    if (!lamps || lamps.length === 0) return;
    for (const raw of lamps) {
      const g = (raw as { geometry?: { type?: string; coordinates?: unknown } }).geometry;
      if (!g || g.type !== 'Point' || !Array.isArray(g.coordinates)) continue;
      const c = g.coordinates as number[];
      const x = c[0];
      const z = c[1];
      if (x === undefined || z === undefined || !Number.isFinite(x) || !Number.isFinite(z)) {
        continue;
      }
      const inward = roadWidthIndex?.nearestRoadInward(x, z) ?? { x: 0, z: 1 };
      tileLampEntries.push({ x, z, inwardX: inward.x, inwardZ: inward.z });
    }
    renderer.setTileStreetLamps(tileLampEntries);
  };
  // Блок4: маршруты пешеходов — обочины дорог тайла. Слой sidewalks почти
  // целиком состоит из «sidewalk_buffer» (подложка под асфальтом, линии лежат
  // на осях дорог), поэтому пешеходы ходят вдоль дорог на расстоянии
  // ширина/2 + 1.2 м (по покрытию/бордюру). Для выделенной проезжей части
  // (centerline_offset_m ≠ 0) берём только внешнюю сторону.
  const collectTileWalkways = (tile: ReturnType<typeof parseTile>): void => {
    const roads = tile.layers['roads'];
    if (!Array.isArray(roads) || roads.length === 0) return;
    // Все отрезки полотна тайла — чтобы пешеходы не выходили на чужой асфальт
    // (путь вдоль footway, смещённый на 2,5 м, ложился на главную проезжую часть).
    const segs: Array<{ x1: number; z1: number; x2: number; z2: number; halfW: number; id: string }> = [];
    const roadList: Array<{ id: string; pts: Array<[number, number]>; widthM: number; walkway: boolean }> = [];
    for (const raw of roads) {
      const g = (raw as { geometry?: { type?: string; coordinates?: unknown } }).geometry;
      if (!g || g.type !== 'LineString' || !Array.isArray(g.coordinates)) continue;
      const tags = (raw as { tags?: { highway?: unknown } }).tags;
      const highway = typeof tags?.highway === 'string' ? tags.highway : '';
      const style = (raw as { style?: { width_m?: unknown } }).style;
      const styleW = style?.width_m;
      const widthM = typeof styleW === 'number' && styleW > 2 ? styleW : 7;
      const pts: Array<[number, number]> = [];
      for (const c of g.coordinates as number[][]) {
        const x = c[0];
        const z = c[1];
        if (x !== undefined && z !== undefined && Number.isFinite(x) && Number.isFinite(z)) {
          const last = pts[pts.length - 1];
          if (last && Math.hypot(last[0] - x, last[1] - z) < 1) continue;
          pts.push([x, z]);
        }
      }
      if (pts.length < 2) continue;
      const id = String((raw as { id?: unknown }).id ?? `${pts[0]![0]},${pts[0]![1]}`);
      // Пешеходные линии (footway/path/steps) — сами маршруты: идём по ним без
      // смещения. Прочие дороги — обочина: ширина/2 + 1,2 м с каждой стороны.
      const walkway = highway === 'footway' || highway === 'path' || highway === 'pedestrian' || highway === 'steps';
      roadList.push({ id, pts, widthM, walkway });
      for (let i = 1; i < pts.length; i++) {
        segs.push({ x1: pts[i - 1]![0], z1: pts[i - 1]![1], x2: pts[i]![0], z2: pts[i]![1], halfW: widthM / 2, id });
      }
    }
    const onAsphalt = (x: number, z: number, ownId: string): boolean => {
      for (const sgm of segs) {
        if (sgm.id === ownId) continue;
        const dx = sgm.x2 - sgm.x1;
        const dz = sgm.z2 - sgm.z1;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((x - sgm.x1) * dx + (z - sgm.z1) * dz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        if (Math.hypot(x - (sgm.x1 + dx * t), z - (sgm.z1 + dz * t)) < sgm.halfW + 0.3) return true;
      }
      return false;
    };
    const entries: SidewalkPathInput[] = [];
    for (const r of roadList) {
      const offsets = r.walkway ? [0] : [r.widthM / 2 + 1.2, -(r.widthM / 2 + 1.2)];
      for (const off of offsets) {
        const line = off === 0 ? r.pts : offsetPolyline(r.pts, off);
        // Режем на участки, лежащие вне чужого асфальта (перекрёстки, соседние
        // проезжие части); короткие огрызки (< 6 м) отбрасываем.
        let run: Array<[number, number]> = [];
        let runLen = 0;
        let runIdx = 0;
        const flush = (): void => {
          if (run.length >= 2 && runLen >= 6) {
            const tag = off > 0 ? 'R' : off < 0 ? 'L' : 'C';
            entries.push({ id: `${r.id}:${tag}:${runIdx}`, points: run });
            runIdx++;
          }
          run = [];
          runLen = 0;
        };
        for (const p of line) {
          if (onAsphalt(p[0], p[1], r.id)) {
            flush();
            continue;
          }
          const last = run[run.length - 1];
          if (last) runLen += Math.hypot(last[0] - p[0], last[1] - p[1]);
          run.push(p);
        }
        flush();
      }
    }
    if (entries.length > 0) renderer.setTileSidewalkPaths(entries);
  };

  if (newMapManifest) {
    // Стриминг тайлов: общий офлайн-first источник (кэш → локальный ./tiles → Яндекс.Диск)
    renderer.initTileStreaming(
      newMapManifest,
      newMapTileSource ?? new OfflineFirstTileSource(createTileSource('auto')),
      (bytes: Uint8Array) => {
        const tile = parseTile(bytes);
        try {
          roadWidthIndex?.addTileRoads(tile);
          collectTileStreetLamps(tile);
          collectTileWalkways(tile);
        } catch (err) {
          console.warn('[newmap] сбой обработки тайла в хуке:', err);
        }
        scheduleMastRefresh();
        return tile;
      },
      initialPose.x,
      initialPose.z,
      // Диагностика стриминга: время сборки тайла — в консоль (?map=new)
      (event) => {
        if (event.type === 'load') {
          console.log(`[tiles] +${event.tileId} за ${event.ms} мс`);
        } else if (event.type === 'fail') {
          console.warn(`[tiles] !${event.tileId}: ${event.error}`);
        }
      }
    );
    // Загрузочный экран не скрываем, пока не соберётся первая сетка 3×3 (9 тайлов).
    const tileManager = renderer.getTileManager();
    if (tileManager) {
      const poll = window.setInterval(() => {
        const stats = tileManager.getStats();
        updateLoadingOverlay(
          74 + Math.min(20, stats.loaded * 2.2),
          `Город: ${stats.loaded}/9 тайлов первого кольца…`
        );
      }, 400);
      try {
        await Promise.race([
          tileManager.waitForIdle(),
          new Promise((resolve) => window.setTimeout(resolve, 45_000))
        ]);
      } finally {
        window.clearInterval(poll);
      }
      updateLoadingOverlay(96, 'Готово к выезду');
    }
    // Разовая сводка через8 с: сколько тайлов в сцене и сколько треугольников
    // (удобно смотреть в консоли Safari на iPhone при проверке FPS).
    window.setTimeout(() => {
      const stats = renderer.getTileManager()?.getStats();
      if (stats) console.log('[tiles] stats', JSON.stringify(stats));
    }, 8000);
  }
  const poleSound = new PoleSoundPlayer();
  const motorSound = new TractionMotorSound();
  const wearAudio = new WearAudioPlayer({
    enabled: !isInspectMode && (simSettings.sound?.enabled ?? true)
  });
  const crowdAudio = new CrowdAudioPlayer();
  const derailSound = new DerailSoundPlayer(
    simSettings.sound ? { sound: simSettings.sound } : undefined
  );
  const announcerSound = new RouteAnnouncerSound({
    enabled: !isInspectMode && (simSettings.sound?.enabled ?? true)
  });
  if (isInspectMode) {
    motorSound.setMuted(true);
    crowdAudio.setMuted(true);
    derailSound.setEnabled(false);
  }
  const shiftEconomy = new ShiftEconomySystem(0);
  const trafficLights =
    !isInspectMode && isCityMode && cityMapCfg.roads.length > 0
      ? new TrafficLightSystem(cityMapCfg)
      : null;
  const aiTraffic =
    !isInspectMode && isCityMode && cityMapCfg.roads.length > 0
      ? new AITrafficSystem(cityMapCfg, { x: initialPose.x, z: initialPose.z })
      : null;
  const scheduleSystem = new ScheduleSystem();
  let freeRoamMode = isInspectMode;
  if (isInspectMode) {
    core.setInspectMode(true);
    shiftEconomy.setFreeRoam(true);
    scheduleSystem.setEnabled(false);
  }
  renderer.initCityLife(
    // В новой карте демо-остановки не показываем (они в координатах старого города)
    isInspectMode || useNewMap ? { ...stopsCfg, stops: [] } : stopsCfg,
    // Посты светофоров: старая карта — TrafficLightSystem, новая — перекрёстки
    // маршрутов из core.json (3D-модель: столб + корпус с3 огнями).
    trafficLights?.getPosts() ?? newMapSignalSystem?.getPosts(),
    isCityMode && !isStaticCityMode && !isInspectMode ? cityMapCfg : undefined
  );
  const avgWheelRadiusM =
    vehicleCfg.wheels.reduce((acc, w) => acc + w.radius, 0) /
    Math.max(1, vehicleCfg.wheels.length);
  const isPositionInAnyDepot = (x: number, z: number): boolean => {
    for (const d of cityMapCfg.depots) {
      if (Math.hypot(x - d.position.x, z - d.position.z) <= d.radius + 10) {
        return true;
      }
    }
    return false;
  };
  const routeAnnouncer = new RouteAnnouncer();
  // let: при смене маршрута в «Меню» пересобирается под новый routeId.
  let announcerStops = stopsFromStopsConfig(stopsCfg);
  const routeHud = isInspectMode ? null : new RouteLedHud();
  const derailToast = isInspectMode ? null : new DerailToast();
  const mirrorsOverlay = new MirrorsOverlay();
  const minimapOverlay = isInspectMode
    ? null
    : new MinimapOverlay(cityMapCfg, stopsCfg, staticCityWorld);
  let loop: GameLoop | null = null;
  let hud: DebugHud | null = null;
  let summary: RouteSummaryOverlay | null = null;
  let shiftSummary: ShiftSummaryOverlay | null = null;
  let garageOverlay: GarageOverlay | null = null;
  let touchControls: TouchControls | null = null;
  let tutorial: TutorialManager | null = null;

  const unlockAudioFromUserGesture = (): void => {
    poleSound.unlock();
    motorSound.unlock();
    wearAudio.unlock();
    crowdAudio.unlock();
    derailSound.unlock();
    announcerSound.unlock();
  };
  document.addEventListener('pointerdown', unlockAudioFromUserGesture, {
    once: true,
    passive: true,
    capture: true
  });
  document.addEventListener('touchstart', unlockAudioFromUserGesture, {
    once: true,
    passive: true,
    capture: true
  });
  document.addEventListener('click', unlockAudioFromUserGesture, {
    once: true,
    passive: true,
    capture: true
  });

  const resetVehicle = (): void => {
    const prevWear = core.getWearSystem().getSnapshot();
    summary?.hide();
    shiftSummary?.hide();
    derailToast?.hide();
    core.dispose();
    core = new SimulationCore(
      vehicleCfg,
      simSettings,
      catenaryCfg,
      0,
      stopsCfg,
      routeCfg,
      initialPose
    );
    const nextWear = core.getWearSystem();
    if (!isInspectMode) {
      nextWear.setWearLevels({
        bearings: prevWear.bearingsWearPct,
        brakePads: prevWear.brakePadsWearPct,
        poleInserts: prevWear.poleInsertsWearPct
      });
      if (prevWear.upgrades.poleInserts) nextWear.applyUpgrade('poleInserts');
      if (prevWear.upgrades.powerSteering) nextWear.applyUpgrade('powerSteering');
      if (prevWear.upgrades.soundproofing) nextWear.applyUpgrade('soundproofing');
    }

    shiftEconomy.startNewShift(0);
    shiftEconomy.setFreeRoam(freeRoamMode);
    if (isInspectMode) {
      core.setInspectMode(true);
    } else {
      core.setFreeRoam(freeRoamMode);
    }
    trafficLights?.reset();
    aiTraffic?.reset();
    scheduleSystem.reset();
    scheduleSystem.setEnabled(!freeRoamMode);
    simClock.reset();
    switchTraversalSystem?.reset();
    routeAnnouncer.reset();
    announcerSound.cancel();
    routeHud?.reset();
    input.reset();
    input.setHandbrake(!isInspectMode);
    inputSmoother.reset();
    throttleLevel = 0;
    hud?.setThrottleLevel(0);
    cleanHud.setThrottleLevel(0);
    touchControls?.reset();
    touchControls?.setSteeringReturnBoost(nextWear.hasUpgrade('powerSteering'));
    tutorial?.stop();
    loop?.resetAccumulator();
    hud?.reset();
    hud?.setMoneyState(shiftEconomy.getSnapshot().availableTotalRub);
    if (hud) {
      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);
      hud.update(curr, renderer.getCameraMode());
    }
  };

  if (!isInspectMode) {
    summary = new RouteSummaryOverlay(() => {
      poleSound.unlock();
      resetVehicle();
    });

    garageOverlay = new GarageOverlay({
      onBuyUpgrade: (id, priceRub) => {
        poleSound.unlock();
        if (!shiftEconomy.spendFromWallet(priceRub)) return false;
        core.getWearSystem().applyUpgrade(id);
        touchControls?.setSteeringReturnBoost(core.getWearSystem().hasUpgrade('powerSteering'));
        poleSound.playReattachClick();
        const econ = shiftEconomy.getSnapshot();
        hud?.setMoneyState(econ.availableTotalRub);
        garageOverlay?.sync(econ, core.getWearSystem().getSnapshot());
        return true;
      },
      onRepair: (component, priceRub) => {
        poleSound.unlock();
        if (!shiftEconomy.spendFromWallet(priceRub)) return false;
        core.getWearSystem().repair(component);
        poleSound.playUiClick();
        const econ = shiftEconomy.getSnapshot();
        hud?.setMoneyState(econ.availableTotalRub);
        garageOverlay?.sync(econ, core.getWearSystem().getSnapshot());
        return true;
      }
    });

    shiftSummary = new ShiftSummaryOverlay({
      onOpenGarage: () => {
        poleSound.unlock();
        garageOverlay?.show(shiftEconomy.getSnapshot(), core.getWearSystem().getSnapshot());
      },
      onStartNewShift: () => {
        poleSound.unlock();
        resetVehicle();
      }
    });
  }

  const toggleFullscreen = (): void => {
    if (!document.fullscreenElement) {
      const target = document.documentElement;
      if (typeof target.requestFullscreen === 'function') {
        void target.requestFullscreen().catch(() => {});
      } else if (typeof canvas.requestFullscreen === 'function') {
        void canvas.requestFullscreen().catch(() => {});
      }
    } else if (typeof document.exitFullscreen === 'function') {
      void document.exitFullscreen().catch(() => {});
    }
  };

  touchControls = new TouchControls({
    onToggleDoors: () => {
      poleSound.unlock();
      input.onKeyDown('KeyE', false);
      input.onKeyUp('KeyE');
    },
    onToggleHandbrake: () => {
      poleSound.unlock();
      input.onKeyDown('Space', false);
      input.onKeyUp('Space');
    },
    onToggleReverse: () => {
      poleSound.unlock();
      input.onKeyDown('KeyR', false);
      input.onKeyUp('KeyR');
    },
    onReattachPoles: () => {
      poleSound.unlock();
      input.onKeyDown('KeyP', false);
      input.onKeyUp('KeyP');
    },
    onHorn: () => {
      poleSound.playHorn();
    },
    onAudioUnlock: unlockAudioFromUserGesture
  });

  const toggleTurnSignal = (side: 'left' | 'right'): void => {
    const curr = renderer.getTurnSignalState();
    const next = curr === side ? 'off' : side;
    renderer.setTurnSignalState(next);
    hud?.setTurnSignalState(next);
  };

  const toggleHeadlights = (): void => {
    const next = renderer.toggleHeadlights();
    hud?.setHeadlightsState(next);
  };

  const toggleWipers = (): void => {
    const next = renderer.toggleWipers();
    hud?.setWipersState(next);
  };

  const toggleMirrors = (): void => {
    const next = renderer.setMirrorsEnabled(!renderer.isMirrorsEnabled());
    mirrorsOverlay.setVisible(next);
    hud?.setMirrorsState(next);
  };

  if (!isInspectMode) {
    tutorial = new TutorialManager({
      onStartTutorial: () => {
        poleSound.unlock();
        motorSound.unlock();
        input.reset();
        input.setHandbrake(false);
        inputSmoother.reset();
        touchControls?.reset();
        core.resetPose({
          x: initialPose.x,
          z: initialPose.z,
          yawRad: initialPose.yawRad ?? 0,
          polesStowed: true,
          initialDoorsOpen: false
        });
        simClock.reset();
        switchTraversalSystem?.reset();
        hud?.setTutorialActive(true);
      },
      onStopTutorial: () => {
        hud?.setTutorialActive(false);
      },
      onCompleteTutorial: () => {
        poleSound.playReattachClick();
        hud?.setTutorialActive(false);
      }
    });
  }

  hud = new DebugHud(
    {
      onCycleCamera: () => {
        poleSound.unlock();
        renderer.cycleCameraMode();
      },
      onTopDownCamera: () => {
        poleSound.unlock();
        renderer.setCameraMode(renderer.getCameraMode() === 'top-down' ? 'chase' : 'top-down');
      },
      onToggleDoors: () => {
        poleSound.unlock();
        poleSound.playDoorPneumatic();
        input.onKeyDown('KeyE', false);
        input.onKeyUp('KeyE');
      },
      onToggleFullscreen: () => {
        poleSound.unlock();
        toggleFullscreen();
      },
      onToggleTouchControls: () => {
        poleSound.unlock();
        const next = touchControls?.toggleVisible() ?? false;
        hud?.setTouchControlsState(next);
      },
      onToggleShadows: () => {
        poleSound.unlock();
        const next = renderer.setShadowsEnabled(!renderer.isShadowsEnabled());
        hud?.setShadowsState(next);
      },
      onToggleSound: () => {
        const next = derailSound.setEnabled(!derailSound.isEnabled());
        announcerSound.setEnabled(next);
        motorSound.setMuted(!next);
        wearAudio.setEnabled(next);
        crowdAudio.setMuted(!next);
        if (next) {
          poleSound.unlock();
          motorSound.unlock();
          wearAudio.unlock();
          crowdAudio.unlock();
          derailSound.unlock();
          announcerSound.unlock();
        }
        hud?.setSoundState(next);
      },
      onToggleHeadlights: () => {
        poleSound.unlock();
        toggleHeadlights();
      },
      onToggleWipers: () => {
        poleSound.unlock();
        toggleWipers();
      },
      onToggleTurnSignalLeft: () => {
        poleSound.unlock();
        toggleTurnSignal('left');
      },
      onToggleTurnSignalRight: () => {
        poleSound.unlock();
        toggleTurnSignal('right');
      },
      onToggleModel: () => {
        poleSound.unlock();
        return renderer.toggleVehicleModel();
      },
      onToggleLivery: () => {
        poleSound.unlock();
        return renderer.cycleVehicleLivery();
      },
      onToggleDayNight: () => {
        poleSound.unlock();
        return renderer.toggleDayNight();
      },
      onToggleWeather: () => {
        poleSound.unlock();
        return renderer.toggleWeather();
      },
      onInspectMeshes: () => renderer.getModelMeshNames(),
      onTestSound: () => {
        poleSound.unlock();
        derailSound.unlock();
        announcerSound.testAnnounce();
      },
      onReattachPoles: () => {
        poleSound.unlock();
        input.onKeyDown('KeyP', false);
        input.onKeyUp('KeyP');
      },
      onLowerPoles: () => {
        poleSound.unlock();
        input.onKeyDown('KeyO', false);
        input.onKeyUp('KeyO');
      },
      onResetVehicle: resetVehicle,
      onToggleTutorial: () => {
        poleSound.unlock();
        tutorial?.toggle();
      },
      onToggleMirrors: () => {
        poleSound.unlock();
        toggleMirrors();
      },
      onOpenGarage: () => {
        poleSound.unlock();
        garageOverlay?.toggle(shiftEconomy.getSnapshot(), core.getWearSystem().getSnapshot());
      },
      onBackToMenu: () => {
        poleSound.unlock();
        void backToMenu?.();
      },
      onFinishShift: () => {
        poleSound.unlock();
        const econSnap = shiftEconomy.finishShift();
        hud?.setMoneyState(econSnap.availableTotalRub);
        shiftSummary?.show(econSnap);
      },
      onMaxWear: () => {
        poleSound.unlock();
        wearAudio.unlock();
        core.getWearSystem().setWearLevels({ bearings: 100, brakePads: 100 });
        poleSound.playUiClick();
        if (garageOverlay?.isVisible()) {
          garageOverlay.sync(shiftEconomy.getSnapshot(), core.getWearSystem().getSnapshot());
        }
      },
      onToggleMinimap: () => {
        if (!minimapOverlay) return;
        poleSound.unlock();
        const open = minimapOverlay.toggle();
        hud?.setMinimapState(open);
      },
      onToggleInteriorLight: () => {
        poleSound.unlock();
        const on = renderer.toggleInteriorLight();
        hud?.setInteriorLightState(on);
      },
      onToggleFreeRoam: () => {
        poleSound.unlock();
        freeRoamMode = !freeRoamMode;
        core.setFreeRoam(freeRoamMode);
        shiftEconomy.setFreeRoam(freeRoamMode);
        scheduleSystem.setEnabled(!freeRoamMode);
        hud?.setFreeRoamState(freeRoamMode);
        if (freeRoamMode) {
          input.setHandbrake(false);
          hud?.notifyAlert('🧭 Свободная езда: расписание, пассажиры и штрафы отключены');
        } else {
          hud?.notifyAlert('🚌 Маршрутный режим включён');
        }
      }
    },
    {
      debugHudEnabled: isDebugMode,
      inspectMode: isInspectMode,
      telemetryVisible: isDebugMode
    }
  );
  // Чистый HUD (спидометр + индикатор штанг): виден всегда, кроме ?debug=1.
  const cleanHud = new CleanHud();
  cleanHud.setVisible(!isDebugMode);
  // Автономный ход (Синара): кнопка в HUD есть, но скрыта, пока конфиг
  // троллейбуса не задаст hasAutonomousMode (ziu9 — без режима).
  cleanHud.setAutonomousAvailable(vehicleCfg.hasAutonomousMode === true);
  cleanHud.onAutonomousToggle(() => {
    const next = !core.getAutonomousState().active;
    core.setAutonomousMode(next);
    cleanHud.setAutonomousActive(next);
  });
  // Диагностика КС: логируем каждое изменение contactState штанг.
  let lastPoleLog = '';
  let loggedVehiclePos = false;
  renderer.setMirrorsEnabled(false);
  mirrorsOverlay.setVisible(false);
  hud.setMirrorsState(false);
  hud.setInteriorLightState(renderer.isInteriorLightEnabled());
  hud.setTutorialActive(false);
  hud.setTouchControlsState(touchControls.isVisible());
  hud.setShadowsState(renderer.isShadowsEnabled());
  hud.setSoundState(derailSound.isEnabled());
  hud.setHeadlightsState(renderer.isHeadlightsEnabled());
  hud.setWipersState(renderer.isWipersEnabled());
  hud.setTurnSignalState(renderer.getTurnSignalState());
  hud.setVehicleModelState(renderer.getVehicleModelType());
  hud.setVehicleLiveryState(renderer.getVehicleLivery());
  hud.setDayNightState(renderer.getEnvironmentSystem().getDayNightMode());
  hud.setWeatherState(renderer.getEnvironmentSystem().getWeatherMode());
  renderer.setAutoHeadlightsCallback((enabled) => {
    hud?.setHeadlightsState(enabled);
  });

  const renderStats = {
    geometries: 0,
    textures: 0,
    calls: 0,
    triangles: 0,
    programs: 0,
    roadsideInstances: 0,
    shadowsEnabled: true
  };

  loop = new GameLoop(core.getFixedDtSec(), simSettings.maxFrameDeltaSec, {
    onStep: () => {
      const kbRaw = input.sample();
      const touchAxes = touchControls?.sampleAxes(core.getFixedDtSec());
      const mergedRaw = touchAxes
        ? {
            ...kbRaw,
            steer: Math.abs(touchAxes.steer) > 0 ? touchAxes.steer : kbRaw.steer,
            throttle: Math.max(kbRaw.throttle, touchAxes.throttle),
            brake: Math.max(kbRaw.brake, touchAxes.brake)
          }
        : {
            ...kbRaw,
            throttle: kbRaw.throttle
          };
      const dtFixed = core.getFixedDtSec();
      // Накопительная педаль газа: тяга плавно нарастает до100% за ~1.5 с;
      // отпустил газ или нажал тормоз — мгновенный сброс шкалы в0.
      if (mergedRaw.throttle <= 0.01 || mergedRaw.brake > 0.01) {
        throttleLevel = 0;
      } else {
        throttleLevel = Math.min(1, throttleLevel + dtFixed / THROTTLE_RISE_SEC);
      }
      const smoothedRaw = inputSmoother.step(mergedRaw, dtFixed);
      const cmd = mapRawInputToSimCommand({ ...smoothedRaw, throttle: throttleLevel });
      hud?.setThrottleLevel(throttleLevel);
      cleanHud.setThrottleLevel(throttleLevel);
      core.setRainIntensity(renderer.getEnvironmentSystem().getRainIntensity());
      const { curr } = core.step(cmd);
      const dtSec = core.getFixedDtSec();
      const fwdXZ = forwardXZFromQuat(curr.vehicle.rotation);

      // Фаза 21: светофоры и штраф за проезд на красный свет (> 5 км/ч)
      const redViolation = trafficLights?.step(
        dtSec,
        curr.vehicle.position,
        { x: fwdXZ.x, y: 0, z: fwdXZ.z },
        curr.vehicle.forwardSpeedMps,
        freeRoamMode
      );
      if (redViolation) {
        shiftEconomy.recordRedLightViolation();
        poleSound.playErrorBuzzer();
        hud?.notifyAlert('⛔ Проезд на красный свет! Штраф -100 ₽');
      }

      // Фаза 22: AI-трафик и столкновения
      const trafficCollision = aiTraffic?.step(
        dtSec,
        trafficLights,
        curr.vehicle.position,
        curr.vehicle.forwardSpeedMps
      );
      if (trafficCollision) {
        poleSound.playCollisionCrash();
        if (!freeRoamMode) {
          shiftEconomy.recordTrafficCollision();
          hud?.notifyAlert('💥 Столкновение с транспортом! Штраф -80 ₽');
        }
      }

      // Фаза 20: Требование остановки
      hud?.setStopRequestState(core.isStopRequested());
      if (core.consumeStopRequestIgnored()) {
        shiftEconomy.recordStopRequestIgnored();
        poleSound.playErrorBuzzer();
        hud?.notifyAlert('🔔 Пропущена остановка по требованию! Штраф -35 ₽');
      }

      tutorial?.update(curr, dtSec);
      simClock.advance(dtSec);
      switchTraversalSystem?.step(curr);
      if (switchTraversalSystem && core) {
        const applied = bridgeDerailEvents(switchTraversalSystem, core);
        if (applied > 0 && !isInspectMode) {
          shiftEconomy.recordDerailPenalty();
          const reason = core.getLastDerailReason();
          if (reason) {
            derailToast?.show(reason, simClock.nowS);
          }
          derailSound.play();
        }
      }
      if (!isInspectMode) {
        shiftEconomy.step({
          dtSec: core.getFixedDtSec(),
          totalPassengersServed: curr.route.totalPassengersServed,
          forwardSpeedMps: curr.vehicle.forwardSpeedMps,
          motorTorqueNm: curr.vehicle.motorTorqueNm,
          hasTractionPower: curr.vehicle.hasTractionPower,
          wheelRadiusM: avgWheelRadiusM,
          gearRatio: vehicleCfg.drivetrain.gearRatio,
          events: curr.events
        });
        const econSnapshot = shiftEconomy.getSnapshot();
        hud?.setMoneyState(econSnapshot.availableTotalRub);
        hud?.setCanFinishShift(
          isPositionInAnyDepot(curr.vehicle.position.x, curr.vehicle.position.z) ||
            curr.route.status === 'completed'
        );
        if (garageOverlay?.isVisible()) {
          garageOverlay.sync(econSnapshot, core.getWearSystem().getSnapshot());
        }
        derailToast?.update(simClock.nowS);
        const announcerState = routeAnnouncer.step({
          position: { x: curr.vehicle.position.x, z: curr.vehicle.position.z },
          forwardXZ: forwardXZFromQuat(curr.vehicle.rotation),
          speedMps: curr.vehicle.forwardSpeedMps,
          stops: announcerStops
        });
        if (announcerState.event) {
          announcerSound.announce(announcerState.event.phrase);
        }
        const doorsOpen = curr.doors.some((d) => d.openRatio > 0.5);
        routeHud?.update(announcerState, doorsOpen);

        // Фаза 21.3: Расписание (Опережение / Опоздание)
        if (!freeRoamMode && curr.stopState.inStopZone && curr.stopState.activeStopId && doorsOpen) {
          const outcome = scheduleSystem.evaluateStopArrival(
            curr.stopState.activeStopId,
            curr.route.elapsedTimeSec,
            curr.route.nextStopScheduledTimeSec
          );
          if (outcome) {
            shiftEconomy.recordScheduleOutcome(outcome.bonusRub, outcome.fineRub);
            if (outcome.bonusRub > 0) {
              hud?.notifyAlert('⏱ Прибытие по графику! Бонус +10 ₽');
            } else if (outcome.fineRub > 0) {
              hud?.notifyAlert('⏱ Опоздание > 3 мин! Штраф -30 ₽');
            }
          }
        }
        if (!freeRoamMode) {
          const schedSnap = scheduleSystem.evaluateSnapshot(
            curr.route.elapsedTimeSec,
            curr.route.nextStopScheduledTimeSec,
            curr.route.status === 'active'
          );
          hud?.setScheduleState(schedSnap.formattedText, schedSnap.status);
        }
      }
      for (const ev of curr.events) {
        if (ev.type === 'pole_dewired') {
          hud?.notifyDewired(ev.side, ev.reason);
          poleSound.playDewireSpark();
        } else if (ev.type === 'pole_reattached') {
          poleSound.playReattachClick();
        } else if (ev.type === 'switch_passed') {
          if (ev.success) {
            poleSound.playSwitchClack();
            console.info(`[SWITCH] Пройдена стрелка ${ev.switchId} -> ${ev.selectedBranch} [OK]`);
          } else {
            console.warn(`[SWITCH] Ошибка на стрелке ${ev.switchId} -> ${ev.selectedBranch} [FAIL]`);
          }
        } else if (ev.type === 'door_open_rejected') {
          poleSound.playErrorBuzzer();
          console.warn(`[DOORS] ${ev.reason}`);
        } else if (ev.type === 'door_traction_penalty') {
          poleSound.playErrorBuzzer();
          console.warn('[DOORS] Попытка движения с открытыми дверями (-5)');
        } else if (ev.type === 'door_pinch_penalty') {
          poleSound.playErrorBuzzer();
          console.warn('[DOORS] Двери закрыты во время посадки/высадки (-2)');
        } else if (ev.type === 'stop_perfect') {
          poleSound.playReattachClick();
          console.info(
            `[STOP] Идеальная остановка ${ev.stopId}: ошибка ${ev.bumperErrorM.toFixed(2)} м (+10)`
          );
        } else if (ev.type === 'stop_missed') {
          poleSound.playErrorBuzzer();
          console.warn(
            `[STOP] Нарушение остановки ${ev.stopId}: проезд=${ev.passedWithoutStopping}, ошибка ${ev.bumperErrorM.toFixed(2)} м (-20)`
          );
        } else if (ev.type === 'passenger_jolt') {
          poleSound.playErrorBuzzer();
          console.warn(
            `[COMFORT] Толчок пассажиров (${ev.direction}, ${ev.jerkMps3.toFixed(2)})`
          );
        } else if (ev.type === 'route_completed') {
          poleSound.playReattachClick();
          console.info(
            `[ROUTE] Рейс ${ev.routeId} завершён за ${ev.elapsedTimeSec.toFixed(1)} с | Рейтинг: ${ev.ratingScore} | Оценка: ${ev.finalGrade}`
          );
          summary?.show(curr.route, curr.comfort, ev.ratingScore);
        }
      }
    },
    onRender: (alpha: number) => {
      const { prev, curr } = core.getSnapshots();
      cleanHud.setSpeedKmh(Math.abs(curr.vehicle.forwardSpeedMps) * 3.6);
      cleanHud.setPoleStates(curr.poles[0].contactState, curr.poles[1].contactState);
      cleanHud.setBatteryPct(core.getAutonomousState().batteryPct);
      const poleKey = `${curr.poles[0].contactState}/${curr.poles[1].contactState}`;
      if (poleKey !== lastPoleLog) {
        lastPoleLog = poleKey;
        console.log(`[poles] contactState → ${poleKey}`);
      }
      if (!loggedVehiclePos && useNewMap) {
        loggedVehiclePos = true;
        console.log(
          `[newmap] vehicle at (${curr.vehicle.position.x.toFixed(1)}, ${curr.vehicle.position.z.toFixed(1)})`
        );
      }
      if (newMapSignalSystem) newMapSignalSystem.simTimeSec = curr.simTimeSec;
      renderer.updateCityLife(
        trafficLights ?? newMapSignalSystem,
        aiTraffic?.getVehicles() ?? [],
        freeRoamMode
      );
      renderer.update(prev, curr, alpha);
      renderer.render();
      renderer.getRenderMemoryStats(renderStats);
      renderStats.shadowsEnabled = renderer.isShadowsEnabled();
      hud?.setDayNightState(renderer.getEnvironmentSystem().getDayNightMode());
      hud?.setWeatherState(renderer.getEnvironmentSystem().getWeatherMode());
      hud?.setInteriorLightState(renderer.isInteriorLightEnabled());
      hud?.update(curr, renderer.getCameraMode(), renderStats);
      touchControls?.syncStates(curr.vehicle.handbrakeActive, curr.vehicle.reverseGear);
      const anyDoorOpen = curr.doors.some((d) => d.openRatio > 0.2);
      mirrorsOverlay.setDoorsOpenIndicator(anyDoorOpen);
      if (!isInspectMode) {
        crowdAudio.update(
          0.016,
          curr.stopState.passengersOnBoard,
          curr.stopState.inStopZone,
          anyDoorOpen,
          freeRoamMode
        );
        minimapOverlay?.render({
          snapshot: curr,
          trafficLights,
          trafficVehicles: aiTraffic?.getVehicles() ?? []
        });
        const tractionActive = curr.vehicle.hasTractionPower;
        motorSound.update(
          curr.vehicle.forwardSpeedMps,
          curr.vehicle.motorTorqueNm,
          curr.vehicle.regenBrakeTorqueNm,
          tractionActive
        );
        const wearSnap = core.getWearSystem().getSnapshot();
        const wearMods = core.getWearSystem().getModifiers();
        wearAudio.update({
          bearingsWearPct: wearSnap.bearingsWearPct,
          brakePadsWearPct: wearSnap.brakePadsWearPct,
          speedKmh: curr.vehicle.forwardSpeedMps * 3.6,
          brakePedal: curr.vehicle.brakePedal ?? 0,
          soundproofingMultiplier: wearMods.wearAudioMultiplier
        });
      }
    }
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    poleSound.unlock();
    motorSound.unlock();
    wearAudio.unlock();
    if (e.code === 'Space' || e.code === 'F1' || e.code === 'Tab' || e.code.startsWith('Arrow')) {
      e.preventDefault();
    }
    if (!e.repeat && e.code === 'Tab') {
      if (!minimapOverlay) return;
      const open = minimapOverlay.toggle();
      hud?.setMinimapState(open);
      return;
    }
    if (!e.repeat && e.code === 'KeyG') {
      garageOverlay?.toggle(shiftEconomy.getSnapshot(), core.getWearSystem().getSnapshot());
      return;
    }
    if (!e.repeat && e.code === 'Space') {
      poleSound.playPneumaticRelease();
    }
    if (!e.repeat && e.code === 'KeyE') {
      poleSound.playDoorPneumatic();
    }
    if (!e.repeat && e.code === 'KeyM') {
      toggleMirrors();
      return;
    }
    if (!e.repeat && e.code === 'KeyF') {
      toggleFullscreen();
      return;
    }
    if (!e.repeat && (e.code === 'KeyH' || e.code === 'F1')) {
      hud?.toggleVisible();
      return;
    }
    if (!e.repeat && e.code === 'KeyC') {
      renderer.cycleCameraMode();
      return;
    }
    if (!e.repeat && e.code === 'KeyT') {
      renderer.setCameraMode(renderer.getCameraMode() === 'top-down' ? 'chase' : 'top-down');
      return;
    }
    if (!e.repeat && e.code === 'KeyL') {
      toggleHeadlights();
      return;
    }
    if (!e.repeat && e.code === 'KeyV') {
      toggleWipers();
      return;
    }
    if (!e.repeat && e.code === 'BracketLeft') {
      toggleTurnSignal('left');
      return;
    }
    if (!e.repeat && e.code === 'BracketRight') {
      toggleTurnSignal('right');
      return;
    }
    if (!e.repeat && e.code === 'Backspace') {
      resetVehicle();
      return;
    }
    input.onKeyDown(e.code, e.repeat);
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    input.onKeyUp(e.code);
  };

  const tryLockLandscape = (): void => {
    const isCoarse =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    if (!isCoarse) return;
    const orient = screen.orientation as unknown as {
      lock?: (orientation: string) => Promise<void>;
    };
    if (orient && typeof orient.lock === 'function') {
      void orient.lock('landscape').catch(() => {});
    }
  };

  const rotateOverlay = document.getElementById('rotate-overlay');
  const rotateDismissBtn = document.getElementById('rotate-dismiss-btn');
  let rotateOverlayDismissed = false;

  const updateRotateOverlay = (): void => {
    if (!rotateOverlay) return;
    const isPortrait = window.innerHeight > window.innerWidth;
    if (!isPortrait) {
      rotateOverlayDismissed = false;
    }
    if (isPortrait && !rotateOverlayDismissed) {
      rotateOverlay.classList.add('visible');
    } else {
      rotateOverlay.classList.remove('visible');
    }
  };

  const onRotateDismiss = (): void => {
    rotateOverlayDismissed = true;
    updateRotateOverlay();
    tryLockLandscape();
  };
  rotateDismissBtn?.addEventListener('click', onRotateDismiss);

  const onContextMenu = (e: Event): void => {
    e.preventDefault();
  };
  const onSelectStart = (e: Event): void => {
    e.preventDefault();
  };

  const onResize = (): void => {
    renderer.resize(window.innerWidth, window.innerHeight);
    mirrorsOverlay.syncLayout();
    updateRotateOverlay();
  };

  const onFullscreenChange = (): void => {
    hud?.setFullscreenState(Boolean(document.fullscreenElement));
    if (document.fullscreenElement) {
      tryLockLandscape();
    }
    onResize();
  };

  const onBlur = (): void => {
    input.reset();
    touchControls?.reset();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);
  window.addEventListener('blur', onBlur);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('selectstart', onSelectStart);

  updateLoadingOverlay(88, 'Загрузка 3D-модели троллейбуса...');
  await renderer.whenVehicleReady();

  tryLockLandscape();
  onResize();
  const initialSnaps = core.getSnapshots();
  renderer.update(initialSnaps.prev, initialSnaps.curr, 1.0);
  renderer.render();
  updateLoadingOverlay(100, 'Готово к выезду!');
  hideLoadingOverlay();
  loop.start();

  return (): void => {
    loop?.stop();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('orientationchange', onResize);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('contextmenu', onContextMenu);
    document.removeEventListener('selectstart', onSelectStart);
    document.removeEventListener('pointerdown', unlockAudioFromUserGesture);
    document.removeEventListener('touchstart', unlockAudioFromUserGesture);
    document.removeEventListener('click', unlockAudioFromUserGesture);
    rotateDismissBtn?.removeEventListener('click', onRotateDismiss);
    touchControls?.dispose();
    tutorial?.dispose();
    garageOverlay?.dispose();
    shiftSummary?.dispose();
    minimapOverlay?.dispose();
    mirrorsOverlay.dispose();
    summary?.dispose();
    derailToast?.dispose();
    routeHud?.dispose();
    hud?.dispose();
    crowdAudio.dispose();
    announcerSound.dispose();
    derailSound.dispose();
    wearAudio.dispose();
    motorSound.dispose();
    poleSound.dispose();
    renderer.dispose();
    core.dispose();
  };
}
