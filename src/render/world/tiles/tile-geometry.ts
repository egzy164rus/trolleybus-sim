/**
 * Превращает данные тайла LOD (слои core-экспорта) в THREE-группу мешей.
 *
 * Принципы (как в StaticCityChunkStreamer.spawnChunk):
 *  - геометрия строится в ЛОКАЛЬНЫХ координатах относительно центра тайла,
 *    группа позиционируется менеджером как (center − origin) — совместимо
 *    с origin-shift большой карты;
 *  - на тайл — по одному мешу на материал (mergeGeometries) → мало draw calls;
 *  - все GPU-ресурсы учитываются в RenderDisposer тайла → dispose() чистит память
 *    (требование iOS: тайл дальше 2 квадратов уезжает полностью).
 *
 * Слои и их визуализация:
 *  roads / road_polylines — ленты асфальта (мировой UV);
 *  sidewalks               — ленты тротуаров;
 *  road_markings           — тонкие белые ленты (сплошные/пунктир по dash_pattern_m);
 *  crossings               — белые «зебры» (лента по линии перехода);
 *  green_areas             — полигоны травы;
 *  fences                  — тёмные плоские ленты (высота в данных нет);
 *  buildings               — стены (вертикальные ленты по контуру) + крыши;
 *  trees                   — ствол + крона (crown_r_m);
 *  transit_stops           — столб + синяя табличка;
 *  transit_lanes           — без визуала (дубль дороги).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RenderDisposer } from '../../memory/disposer';
import {
  appendBoxPart,
  appendQuadStrip,
  appendWallStrip,
  GRASS_TILE_M,
  ROOF_TILE_M
} from '../geo-helpers';
import {
  createAsphaltTexture,
  createBarkTexture,
  createFacadeTexture,
  createGrassTexture,
  createLeafTexture,
  createPavingTexture,
  createRoofTexture,
  deriveNormalMap
} from '../texture-factory';

/**
 * Структурный тип данных тайла (соответствует CoreTileData из core-map-loader;
 * render-слой не импортирует @core — правило слоёв в eslint.config.js).
 */
export interface TileData {
  readonly tile_id: string;
  readonly bbox_m: readonly [number, number, number, number];
  readonly layers: Record<string, readonly Record<string, unknown>[]>;
}

export interface TileMaterials {
  readonly road: THREE.MeshStandardMaterial;
  readonly marking: THREE.MeshBasicMaterial;
  readonly sidewalk: THREE.MeshStandardMaterial;
  /** Бордюрный камень вдоль краёв полотна (светлый бетон, без текстуры). */
  readonly curb: THREE.MeshStandardMaterial;
  readonly grass: THREE.MeshStandardMaterial;
  readonly fence: THREE.MeshStandardMaterial;
  readonly wall: THREE.MeshStandardMaterial;
  readonly roof: THREE.MeshStandardMaterial;
  readonly trunk: THREE.MeshStandardMaterial;
  readonly crown: THREE.MeshStandardMaterial;
  readonly stopPole: THREE.MeshStandardMaterial;
  readonly stopSign: THREE.MeshBasicMaterial;
  /** Блок3: каркас павильонов остановок (тёмный металл). */
  readonly shelterFrame: THREE.MeshStandardMaterial;
  /** Блок3: стеклянные панели павильонов. */
  readonly shelterGlass: THREE.MeshStandardMaterial;
  /** Блок3: скамейки (дерево). */
  readonly bench: THREE.MeshStandardMaterial;
  /** Блок3: таблички дорожных знаков (цвет — vertex colors). */
  readonly signPlate: THREE.MeshStandardMaterial;
}

/** Общие материалы тайлов (создаются один раз на TileManager, освобождаются им же). */
export function createTileMaterials(disposer: RenderDisposer): TileMaterials {
  // Процедурные текстуры (CanvasTexture,0 МБ внешних ассетов). В Node/тестах
  // document нет → фабрики вернут null и материалы останутся на цвете-заглушке.
  // UV геометрии задаёт масштаб: дороги/тротуары — мировые/8 м (ROAD_UV_TILE_M),
  // газоны — /4, фасады — /6 (окно3×3), крыши — /2 (см. texture-factory).
  // Блок2: normal maps выводятся из яркости тех же холстов (Sobel, wrap) —
  // 0 дополнительных ассетов; bumpMap заменён normalMap (дешевле: 1 сэмпл
  // вместо 3 у bump).
  const asphalt = createAsphaltTexture(disposer);
  const paving = createPavingTexture(disposer);
  const grass = createGrassTexture(disposer);
  const facade = createFacadeTexture(disposer);
  const roof = createRoofTexture(disposer);
  const bark = createBarkTexture(disposer);
  const leaf = createLeafTexture(disposer);
  // Крупные поверхности — normal map 256² (даунскейл, дешевле в 4 раза);
  // фасад — 512² (границы окон/рам) — см. deriveNormalMap.
  const asphaltN = asphalt ? deriveNormalMap(disposer, asphalt, 1.0) : null;
  const pavingN = paving ? deriveNormalMap(disposer, paving, 1.0) : null;
  const grassN = grass ? deriveNormalMap(disposer, grass, 0.8) : null;
  const roofN = roof ? deriveNormalMap(disposer, roof, 0.9) : null;
  const barkN = bark ? deriveNormalMap(disposer, bark, 1.2) : null;
  return {
    road: disposer.track(
      new THREE.MeshStandardMaterial({
        // Цвет запечён в текстуре; без неё — прежний серый.
        color: asphalt ? 0xffffff : 0x59626f,
        map: asphalt,
        // Без roughnessMap: карта яркости делала тёмные участки асфальта
        // зеркальными — солнце давало выбитые белые пятна. Шероховатость
        // ровная, блики мягкие (см. normalMap для фактуры).
        normalMap: asphaltN,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.93,
        metalness: 0.02,
        envMapIntensity: 0.55
        // Без polygonOffset: при малых углах chase-камеры сдвиг по наклону depth
        // (factor -1) продавливал дорогу (+0.015) под плоскость земли (0.0) —
        // асфальт «исчезал» из-под колёс. Высоты +0.015/+0.025 достаточно.
        // Логарифмический depth-буфер держит порядок слоёв и с текстурами.
      })
    ),
    marking: disposer.track(
      new THREE.MeshBasicMaterial({
        color: 0xf1f5f9,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
      })
    ),
    sidewalk: disposer.track(
      new THREE.MeshStandardMaterial({
        color: paving ? 0xffffff : 0xd8d8d2,
        map: paving,
        roughnessMap: paving,
        normalMap: pavingN,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughness: paving ? 1.0 : 0.94,
        metalness: 0.02
      })
    ),
    curb: disposer.track(
      new THREE.MeshStandardMaterial({
        // Темнее тротуарной плитки и светлее асфальта: бордюр читается
        // отдельной линией вдоль полотна (плюс тень от вертикальной грани).
        color: 0x8e8a80,
        roughness: 0.94,
        metalness: 0.0,
        // Вертикальные грани бордюра ориентированы произвольно — рисуем обе стороны.
        side: THREE.DoubleSide
      })
    ),
    grass: disposer.track(
      new THREE.MeshStandardMaterial({
        color: grass ? 0xffffff : 0xb9cf96,
        map: grass,
        normalMap: grassN,
        normalScale: new THREE.Vector2(0.5, 0.5),
        roughness: 0.96,
        metalness: 0
      })
    ),
    fence: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x6b6257, roughness: 0.9, metalness: 0.05 })
    ),
    // Блок2: стёкла окон — металл (metalnessMap) с гладкой шероховатостью
    // (roughnessMap): днём отражают PMREM-окружение; ночью ~45% окон светятся
    // (emissiveMap × emissiveIntensity, управляется TileManager.setNightFactor).
    wall: disposer.track(
      new THREE.MeshStandardMaterial({
        color: facade ? 0xffffff : 0xc9bcaa,
        map: facade?.map ?? null,
        normalMap: facade?.normalMap ?? null,
        normalScale: new THREE.Vector2(0.8, 0.8),
        metalnessMap: facade?.metalnessMap ?? null,
        roughnessMap: facade?.roughnessMap ?? null,
        roughness: facade ? 1.0 : 0.9,
        metalness: facade ? 1.0 : 0,
        emissiveMap: facade?.emissiveMap ?? null,
        emissive: facade ? 0xffffff : 0x000000,
        emissiveIntensity: 0,
        side: THREE.DoubleSide
      })
    ),
    roof: disposer.track(
      new THREE.MeshStandardMaterial({
        color: roof ? 0xffffff : 0x8a7f74,
        map: roof,
        normalMap: roofN,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughness: 0.95
      })
    ),
    trunk: disposer.track(
      new THREE.MeshStandardMaterial({
        color: bark ? 0xffffff : 0x6d5340,
        map: bark,
        normalMap: barkN,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.95,
        metalness: 0
      })
    ),
    crown: disposer.track(
      new THREE.MeshStandardMaterial({
        color: leaf ? 0xffffff : 0x4f8f45,
        map: leaf,
        bumpMap: leaf,
        bumpScale: 0.12,
        roughness: 0.95,
        metalness: 0,
        // Контур листвы остаётся мягким, а крона не превращается в набор пятен.
        alphaTest: 0.35,
        side: THREE.DoubleSide
      })
    ),
    stopPole: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x3d4450, roughness: 0.6, metalness: 0.4 })
    ),
    stopSign: disposer.track(new THREE.MeshBasicMaterial({ color: 0x2f6fd4 })),
    // Блок3: павильоны остановок — каркас, стекло, скамейка; знаки — vertex colors.
    shelterFrame: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x565c66, roughness: 0.55, metalness: 0.55 })
    ),
    shelterGlass: disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xbcd6e8,
        transparent: true,
        opacity: 0.28,
        roughness: 0.1,
        metalness: 0.1,
        side: THREE.DoubleSide
      })
    ),
    bench: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x8a6a44, roughness: 0.8, metalness: 0 })
    ),
    signPlate: disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.5,
        metalness: 0,
        vertexColors: true
      })
    )
  };
}

type Feat = Record<string, unknown>;

function layer(tile: TileData, name: string): readonly Feat[] {
  const v = tile.layers[name];
  return Array.isArray(v) ? (v as readonly Feat[]) : [];
}

function lineCoords(f: Feat): number[][] | null {
  const g = f.geometry as { type?: string; coordinates?: unknown } | undefined;
  if (!g || g.type !== 'LineString' || !Array.isArray(g.coordinates)) return null;
  return g.coordinates as number[][];
}

function polygonRings(f: Feat): number[][][] | null {
  const g = f.geometry as { type?: string; coordinates?: unknown } | undefined;
  if (!g || g.type !== 'Polygon' || !Array.isArray(g.coordinates)) return null;
  return g.coordinates as number[][][];
}

function pointCoord(f: Feat): number[] | null {
  const g = f.geometry as { type?: string; coordinates?: unknown } | undefined;
  if (!g || g.type !== 'Point' || !Array.isArray(g.coordinates)) return null;
  return g.coordinates as number[];
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Направление «от точки к ближайшей точке ломаной» (к проезжей части) —
 * для ориентации павильонов и знаков на остановках (Блок3).
 * Если точка почти на оси дороги — перпендикуляр к касательной.
 */
function pathFacing(
  path: readonly number[][],
  px: number,
  pz: number
): { fx: number; fz: number } | null {
  let bestD = Infinity;
  let bx = 0;
  let bz = 0;
  let tx = 0;
  let tz = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const ax = a[0]!;
    const az = a[1]!;
    const dx = b[0]! - ax;
    const dz = b[1]! - az;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) continue;
    let t = ((px - ax) * dx + (pz - az) * dz) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const d = (qx - px) * (qx - px) + (qz - pz) * (qz - pz);
    if (d < bestD) {
      bestD = d;
      bx = qx;
      bz = qz;
      const il = 1 / Math.sqrt(l2);
      tx = dx * il;
      tz = dz * il;
    }
  }
  if (bestD === Infinity) return null;
  const fx = bx - px;
  const fz = bz - pz;
  const len = Math.sqrt(fx * fx + fz * fz);
  if (len < 0.3) return { fx: -tz, fz: tx };
  return { fx: fx / len, fz: fz / len };
}

/** Бокс с вершинным цветом (знаки): цвет в атрибуте, материал один на все. */
function appendColoredBox(
  target: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  yawRad: number,
  color: THREE.Color
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (yawRad !== 0) g.rotateY(yawRad);
  g.translate(x, y, z);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  if (nonIdx !== g) g.dispose();
  nonIdx.deleteAttribute('uv');
  const pos = nonIdx.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  target.push(nonIdx);
}

/** Стиль ленты: ширина из style.width_m / width_m / w_m. */
function stripWidth(f: Feat, fallback: number): number {
  const style = f.style as Record<string, unknown> | undefined;
  return num(style?.width_m, num(f.width_m, num(style?.w_m, fallback)));
}

/**
 * Ломаная → ленты; при dashPattern рисует «вкл/выкл» сегментами вдоль линии.
 * coords — уже локальные; uvOrigin — мировой центр тайла (непрерывный UV).
 *
 * Длинные сегменты режутся на куски ≤ MAX_STRIP_CHUNK_M: один треугольник
 * на десятки метров при наклоне камеры мерцает с землёй (z-fighting,
 * «провал» асфальта) — подразделение гасит это без лишней геометрии.
 */
const MAX_STRIP_CHUNK_M = 10;

function emitPolyline(
  target: THREE.BufferGeometry[],
  coords: readonly number[][],
  widthM: number,
  y: number,
  uvOriginX: number,
  uvOriginZ: number,
  dash?: readonly [number, number] | null
): void {
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1]!;
    const b = coords[i]!;
    const x1 = a[0]!;
    const z1 = a[1]!;
    const x2 = b[0]!;
    const z2 = b[1]!;
    const len = Math.hypot(x2 - x1, z2 - z1);
    if (len < 0.05) continue;
    if (!dash) {
      const chunks = Math.max(1, Math.ceil(len / MAX_STRIP_CHUNK_M));
      for (let c = 0; c < chunks; c++) {
        const t0 = c / chunks;
        const t1 = (c + 1) / chunks;
        appendQuadStrip(
          target,
          x1 + (x2 - x1) * t0,
          z1 + (z2 - z1) * t0,
          x1 + (x2 - x1) * t1,
          z1 + (z2 - z1) * t1,
          widthM,
          y,
          uvOriginX,
          uvOriginZ
        );
      }
      continue;
    }
    const [on, off] = dash;
    const period = on + off;
    if (!(period > 0.05)) continue;
    for (let s = 0; s < len; s += period) {
      const e = Math.min(s + on, len);
      if (e - s < 0.05) break;
      const t0 = s / len;
      const t1 = e / len;
      appendQuadStrip(
        target,
        x1 + (x2 - x1) * t0,
        z1 + (z2 - z1) * t0,
        x1 + (x2 - x1) * t1,
        z1 + (z2 - z1) * t1,
        widthM,
        y,
        uvOriginX,
        uvOriginZ
      );
    }
  }
}

function parseDash(f: Feat): readonly [number, number] | null {
  const style = f.style as Record<string, unknown> | undefined;
  const d = style?.dash_pattern_m;
  if (typeof d === 'number' && d > 0) return [d, d];
  if (Array.isArray(d) && d.length >= 2 && typeof d[0] === 'number' && typeof d[1] === 'number') {
    return [d[0] as number, d[1] as number];
  }
  return null;
}

function addMergedMesh(
  parent: THREE.Group,
  disposer: RenderDisposer,
  geos: THREE.BufferGeometry[],
  mat: THREE.Material,
  name: string,
  opts?: { readonly cast?: boolean; readonly receive?: boolean }
): void {
  if (geos.length === 0) return;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) return;
  merged.computeBoundingSphere();
  const mesh = new THREE.Mesh(disposer.track(merged), mat);
  mesh.name = name;
  // Блок1: дома/деревья отбрасывают тени на асфальт, поверхности их принимают.
  mesh.castShadow = opts?.cast ?? false;
  mesh.receiveShadow = opts?.receive ?? false;
  parent.add(mesh);
}

/**
 * Планарный мировой UV (XZ → uv) для горизонтальных полигонов (газон, крыша):
 * текстура непрерывна через границы тайлов, масштаб — tileM метров на тайл.
 */
/** Детерминированный PRNG (mulberry32) — стабильная посадка деревьев по tile_id. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Лимит уличных деревьев на тайл (бюджет полигонов для iPhone). */
const STREET_TREE_MAX = 90;

function setPlanarWorldUv(geo: THREE.BufferGeometry, originX: number, originZ: number, tileM: number): void {
  const pos = geo.getAttribute('position');
  const uvArr = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uvArr[i * 2] = (pos.getX(i) + originX) / tileM;
    uvArr[i * 2 + 1] = (pos.getZ(i) + originZ) / tileM;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
}

/** Масштабирование существующего UV (например, родного UV сферы/цилиндра). */
function scaleUv(geo: THREE.BufferGeometry, sx: number, sy: number): void {
  const uv = geo.getAttribute('uv');
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * sx, uv.getY(i) * sy);
  }
  uv.needsUpdate = true;
}

export interface BuiltTile {
  readonly group: THREE.Group;
  readonly disposer: RenderDisposer;
}

/** Строит THREE-группу тайла (локальные координаты, центр тайла = 0,0). */
export function buildTileGroup(
  tile: TileData,
  materials: TileMaterials,
  groundY: number
): BuiltTile {
  const [bx0, bz0, bx1, bz1] = tile.bbox_m;
  const cx = (bx0 + bx1) * 0.5;
  const cz = (bz0 + bz1) * 0.5;

  const disposer = new RenderDisposer();
  const group = new THREE.Group();
  group.name = `tile-${tile.tile_id}`;

  const roadGeos: THREE.BufferGeometry[] = [];
  const markingGeos: THREE.BufferGeometry[] = [];
  const sidewalkGeos: THREE.BufferGeometry[] = [];
  const curbGeos: THREE.BufferGeometry[] = [];
  const pathGeos: THREE.BufferGeometry[] = [];
  const grassGeos: THREE.BufferGeometry[] = [];
  const fenceGeos: THREE.BufferGeometry[] = [];
  const wallGeos: THREE.BufferGeometry[] = [];
  const roofGeos: THREE.BufferGeometry[] = [];
  const trunkGeos: THREE.BufferGeometry[] = [];
  const crownGeos: THREE.BufferGeometry[] = [];
  const stopPoleGeos: THREE.BufferGeometry[] = [];
  const stopSignGeos: THREE.BufferGeometry[] = [];
  // Блок3: павильоны остановок, скамейки, таблички дорожных знаков.
  const shelterFrameGeos: THREE.BufferGeometry[] = [];
  const shelterGlassGeos: THREE.BufferGeometry[] = [];
  const benchGeos: THREE.BufferGeometry[] = [];
  const signPlateGeos: THREE.BufferGeometry[] = [];

  const lx = (wx: number): number => wx - cx;
  const lz = (wz: number): number => wz - cz;

  // Высоты относительно земли — ступенчато, чтобы не зебрить (z-fighting).
  const Y_GRASS = groundY + 0.006;
  // Бордюр: верх на 12 см над полотном, камень 25 см шириной у края асфальта.
  const Y_CURB_TOP = groundY + 0.15;
  const CURB_W = 0.3;
  const Y_WALK = groundY + 0.012;
  const Y_PATH = groundY + 0.014;
  const Y_ROAD = groundY + 0.015;
  const Y_CROSS = groundY + 0.02;
  const Y_MARK = groundY + 0.025;
  const Y_FENCE = groundY + 0.03;

  // --- Дороги, тротуары, пути, разметка, зебры ---
  // Локальные ломаные дорог по id — для ориентации павильонов/знаков к проезжей.
  const roadPaths = new Map<string, number[][]>();
  // Отрезки полотна тайла (локальные координаты) — для бордюров: куски бордюра
  // не кладём там, где в полотно входит другая дорога/въезд (перекрёстки).
  const roadSegs: Array<{
    x1: number; z1: number; x2: number; z2: number; halfW: number; id: string; paved: boolean;
  }> = [];
  const curbRoads: Array<{ id: string; local: number[][]; halfW: number }> = [];
  for (const f of layer(tile, 'roads')) {
    const c = lineCoords(f);
    if (c) {
      const local = c.map((p) => [lx(p[0]!), lz(p[1]!)]);
      const widthM = stripWidth(f, 7);
      emitPolyline(roadGeos, local, widthM, Y_ROAD, cx, cz);
      const rid = f['id'];
      const id = typeof rid === 'string' ? rid : '';
      if (typeof rid === 'string') roadPaths.set(rid, local);
      const highway = (f['tags'] as { highway?: unknown } | undefined)?.highway;
      const walkway =
        highway === 'footway' || highway === 'path' || highway === 'pedestrian' || highway === 'steps';
      for (let i = 1; i < local.length; i++) {
        roadSegs.push({
          x1: local[i - 1]![0]!, z1: local[i - 1]![1]!, x2: local[i]![0]!, z2: local[i]![1]!,
          halfW: widthM / 2, id, paved: !walkway && widthM >= 4
        });
      }
      if (!walkway && widthM >= 4) curbRoads.push({ id, local, halfW: widthM / 2 });
    }
  }
  // Бордюры вдоль обеих сторон полотна. Кусок ~6 м проверяется на въезд чужого
  // полотна (перекрёсток, примыкание) — там разрыв; соседние свободные куски
  // склеиваются в один прогон, поэтому длинная прямая улица стоит 12 треугольников
  // на сторону, а не сотни. Прогон рисует тот тайл, внутри bbox которого лежит его
  // середина: одна дорога входит сразу в несколько тайлов, иначе был бы дубль.
  const tileLx0 = bx0 - cx;
  const tileLz0 = bz0 - cz;
  const tileLx1 = bx1 - cx;
  const tileLz1 = bz1 - cz;
  for (const r of curbRoads) {
    for (let i = 1; i < r.local.length; i++) {
      const ax = r.local[i - 1]![0]!;
      const az = r.local[i - 1]![1]!;
      const bx = r.local[i]![0]!;
      const bz = r.local[i]![1]!;
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 0.3) continue;
      const pieces = Math.max(1, Math.ceil(segLen / 6));
      const ux = (bx - ax) / segLen;
      const uz = (bz - az) / segLen;
      // Свободен ли кусок: середина не на полотне другой дороги. Прямое
      // продолжение той же оси (|cos| > 0.9) бордюру не мешает.
      const free: boolean[] = new Array<boolean>(pieces).fill(false);
      for (let pc = 0; pc < pieces; pc++) {
        const mx = ax + (bx - ax) * ((pc + 0.5) / pieces);
        const mz = az + (bz - az) * ((pc + 0.5) / pieces);
        let blocked = false;
        for (const sg of roadSegs) {
          if (!sg.paved || sg.id === r.id) continue;
          const dx = sg.x2 - sg.x1;
          const dz = sg.z2 - sg.z1;
          const l2 = dx * dx + dz * dz;
          if (l2 > 0 && Math.abs((dx * ux + dz * uz) / Math.sqrt(l2)) > 0.9) continue;
          let t = l2 > 0 ? ((mx - sg.x1) * dx + (mz - sg.z1) * dz) / l2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          if (Math.hypot(mx - (sg.x1 + dx * t), mz - (sg.z1 + dz * t)) < sg.halfW + 0.2) {
            blocked = true;
            break;
          }
        }
        free[pc] = !blocked;
      }
      // Склейка соседних свободных кусков в прогон.
      let pc = 0;
      while (pc < pieces) {
        if (!free[pc]) {
          pc++;
          continue;
        }
        let end = pc;
        while (end + 1 < pieces && free[end + 1]!) end++;
        const t0 = pc / pieces;
        const t1 = (end + 1) / pieces;
        pc = end + 1;
        const mx = ax + (bx - ax) * (t0 + t1) * 0.5;
        const mz = az + (bz - az) * (t0 + t1) * 0.5;
        if (mx < tileLx0 || mx >= tileLx1 || mz < tileLz0 || mz >= tileLz1) continue;
        for (const side of [1, -1]) {
          // Латераль как в offsetPolyline: (−dz, dx)·side.
          const shift = (off: number, t: number): [number, number] => [
            ax + (bx - ax) * t - uz * off * side,
            az + (bz - az) * t + ux * off * side
          ];
          const topOff = r.halfW + CURB_W * 0.5;
          const [tx1, tz1] = shift(topOff, t0);
          const [tx2, tz2] = shift(topOff, t1);
          appendQuadStrip(curbGeos, tx1, tz1, tx2, tz2, CURB_W, Y_CURB_TOP);
          const [ix1, iz1] = shift(r.halfW, t0);
          const [ix2, iz2] = shift(r.halfW, t1);
          appendWallStrip(curbGeos, ix1, iz1, ix2, iz2, Y_CURB_TOP - groundY, groundY);
          const [ox1, oz1] = shift(r.halfW + CURB_W, t0);
          const [ox2, oz2] = shift(r.halfW + CURB_W, t1);
          appendWallStrip(curbGeos, ox1, oz1, ox2, oz2, Y_CURB_TOP - groundY, groundY);
        }
      }
    }
  }
  for (const f of layer(tile, 'road_polylines')) {
    const c = lineCoords(f);
    if (c) emitPolyline(pathGeos, c.map((p) => [lx(p[0]!), lz(p[1]!)]), stripWidth(f, 2.5), Y_PATH, cx, cz);
  }
  for (const f of layer(tile, 'sidewalks')) {
    const c = lineCoords(f);
    if (c) emitPolyline(sidewalkGeos, c.map((p) => [lx(p[0]!), lz(p[1]!)]), stripWidth(f, 2), Y_WALK, cx, cz);
  }
  for (const f of layer(tile, 'crossings')) {
    const c = lineCoords(f);
    if (c) emitPolyline(markingGeos, c.map((p) => [lx(p[0]!), lz(p[1]!)]), stripWidth(f, 3), Y_CROSS, cx, cz);
  }
  for (const f of layer(tile, 'road_markings')) {
    const c = lineCoords(f);
    if (c) {
      emitPolyline(
        markingGeos,
        c.map((p) => [lx(p[0]!), lz(p[1]!)]),
        stripWidth(f, 0.3),
        Y_MARK,
        cx,
        cz,
        parseDash(f)
      );
    }
  }

  // --- Зелёные зоны (полигоны травы) ---
  for (const f of layer(tile, 'green_areas')) {
    const rings = polygonRings(f);
    if (!rings || rings.length === 0) continue;
    const ring = rings[0]!;
    if (ring.length < 3) continue;
    const shape = new THREE.Shape(ring.map((p) => new THREE.Vector2(lx(p[0]!), -lz(p[1]!))));
    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, Y_GRASS, 0);
    const nonIdx = geo.index ? geo.toNonIndexed() : geo;
    if (nonIdx !== geo) geo.dispose();
    // Мировой UV травы: текстура газона непрерывна через тайлы (GRASS_TILE_M).
    setPlanarWorldUv(nonIdx, cx, cz, GRASS_TILE_M);
    grassGeos.push(nonIdx);
  }

  // --- Заборы (плоские ленты; высоты в данных нет) ---
  for (const f of layer(tile, 'fences')) {
    const c = lineCoords(f);
    if (c) emitPolyline(fenceGeos, c.map((p) => [lx(p[0]!), lz(p[1]!)]), stripWidth(f, 0.4), Y_FENCE, cx, cz);
  }

  // --- Здания: стены по контуру + крыши ---
  for (const f of layer(tile, 'buildings')) {
    const footprint = f.footprint as number[][] | undefined;
    if (!Array.isArray(footprint) || footprint.length < 3) continue;
    const h = num(f.height_m, 10);
    for (let i = 1; i < footprint.length; i++) {
      const a = footprint[i - 1]!;
      const b = footprint[i]!;
      appendWallStrip(
        wallGeos,
        lx(a[0]!),
        lz(a[1]!),
        lx(b[0]!),
        lz(b[1]!),
        h,
        groundY,
        cx,
        cz
      );
    }
    // Крыша: контур в плоскости XZ (shape y = −z), rotateX → горизонтально.
    const shape = new THREE.Shape(footprint.map((p) => new THREE.Vector2(lx(p[0]!), -lz(p[1]!))));
    const roof = new THREE.ShapeGeometry(shape);
    roof.rotateX(-Math.PI / 2);
    roof.translate(0, groundY + h, 0);
    const nonIdx = roof.index ? roof.toNonIndexed() : roof;
    if (nonIdx !== roof) roof.dispose();
    // Мировой UV рубероида (ROOF_TILE_M) — крошка не растягивается.
    setPlanarWorldUv(nonIdx, cx, cz, ROOF_TILE_M);
    roofGeos.push(nonIdx);
  }

  // --- Деревья: ствол + крона ---
  const appendTree = (wx: number, wz: number, r: number, trunkH = 1.7): void => {
    const trunk = new THREE.CylinderGeometry(0.09, 0.13, trunkH, 5);
    trunk.translate(lx(wx), groundY + trunkH * 0.5, lz(wz));
    const nt = trunk.index ? trunk.toNonIndexed() : trunk;
    if (nt !== trunk) trunk.dispose();
    // UV цилиндра сохраняются и масштабируются — кора тайлится, а не тянется.
    scaleUv(nt, 2, 2);
    trunkGeos.push(nt);

    // Крона — Cross-Billboard (Блок3): две пересекающиеся плоскости
    // с альфа-текстурой кроны. Дешевле сферы (2 плоскости vs ~70 граней),
    // силуэт живее, тени и свет проходят сквозь просветы (alphaTest).
    const bw = r * 2;
    const bh = r * 1.7;
    const cy = groundY + trunkH + r * 0.85;
    const bp1 = new THREE.PlaneGeometry(bw, bh);
    bp1.translate(lx(wx), cy, lz(wz));
    const bp2 = new THREE.PlaneGeometry(bw, bh);
    bp2.rotateY(Math.PI / 2);
    bp2.translate(lx(wx), cy, lz(wz));
    const nb = mergeGeometries([bp1, bp2], false);
    bp1.dispose();
    bp2.dispose();
    if (nb) {
      // UV плоскости 0..1 — текстура кроны заполняет плоскость целиком.
      const nc = nb.index ? nb.toNonIndexed() : nb;
      if (nc !== nb) nb.dispose();
      crownGeos.push(nc);
    }
  };

  // Минимальный зазор от кроны до края любой проезжей части (в локальных
  // координатах тайла). Проверяем и параллельные оси: отдельные полосы/дубль
  // дороги не должны пропускать дерево на асфальт.
  const treeCenters: Array<[number, number, number]> = [];
  const roadEdgeClearance = (x: number, z: number): number => {
    let best = Number.POSITIVE_INFINITY;
    for (const sg of roadSegs) {
      if (!sg.paved) continue;
      const dx = sg.x2 - sg.x1;
      const dz = sg.z2 - sg.z1;
      const l2 = dx * dx + dz * dz;
      let t = l2 > 0 ? ((x - sg.x1) * dx + (z - sg.z1) * dz) / l2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const edgeDistance = Math.hypot(x - (sg.x1 + dx * t), z - (sg.z1 + dz * t)) - sg.halfW;
      if (edgeDistance < best) best = edgeDistance;
    }
    return best;
  };

  for (const f of layer(tile, 'trees')) {
    const p = pointCoord(f);
    if (!p) continue;
    const crownR = num(f.crown_r_m, 3);
    const x = lx(p[0]!);
    const z = lz(p[1]!);
    if (roadEdgeClearance(x, z) < crownR + 0.45) continue;
    treeCenters.push([x, z, crownR]);
    appendTree(p[0]!, p[1]!, crownR);
  }

  // --- Уличные деревья вдоль дорог ---
  // Слой sidewalks в данных повторяет оси проездов, поэтому сажаем по бровке
  // полотна: отступ от кромки асфальта, шаг 36–54 м, детерминированно (seed =
  // tile_id). Пропускаем перекрёстки/примыкания, здания и слишком близкие
  // деревья. Бюджет STREET_TREE_MAX на тайл — merged-геометрия, без аллокаций
  // в кадре (iPhone).
  const streetTreeRng = mulberry32(hashString(tile.tile_id));
  let streetTreeCount = 0;
  const buildingRings: number[][][] = [];
  for (const f of layer(tile, 'buildings')) {
    const rings = polygonRings(f);
    if (rings && rings[0] && rings[0]!.length >= 3) buildingRings.push(rings[0]!);
  }
  const buildingConflict = (x: number, z: number, clearance: number): boolean => {
    const clearanceSq = clearance * clearance;
    for (const ring of buildingRings) {
      let inside = false;
      let edgeDistanceSq = Number.POSITIVE_INFINITY;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        // Контуры зданий — в мировых координатах, приводим к локальным тайла.
        const xi = ring[i]![0]! - cx;
        const zi = ring[i]![1]! - cz;
        const xj = ring[j]![0]! - cx;
        const zj = ring[j]![1]! - cz;
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
          inside = !inside;
        }
        const dx = xj - xi;
        const dz = zj - zi;
        const l2 = dx * dx + dz * dz;
        let t = l2 > 0 ? ((x - xi) * dx + (z - zi) * dz) / l2 : 0;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const qx = xi + dx * t;
        const qz = zi + dz * t;
        const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
        if (d2 < edgeDistanceSq) edgeDistanceSq = d2;
      }
      if (inside || edgeDistanceSq < clearanceSq) return true;
    }
    return false;
  };
  for (const r of curbRoads) {
    if (r.halfW < 3.5) continue; // узкие проезды без посадки
    for (let i = 1; i < r.local.length && streetTreeCount < STREET_TREE_MAX; i++) {
      const ax = r.local[i - 1]![0]!;
      const az = r.local[i - 1]![1]!;
      const bx = r.local[i]![0]!;
      const bz = r.local[i]![1]!;
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 6) continue;
      const ux = (bx - ax) / segLen;
      const uz = (bz - az) / segLen;
      let s = 10 + streetTreeRng() * 10;
      while (s < segLen - 5 && streetTreeCount < STREET_TREE_MAX) {
        const t = s / segLen;
        s += 36 + streetTreeRng() * 18;
        for (const side of [1, -1]) {
          if (streetTreeCount >= STREET_TREE_MAX) break;
          const crownR = 1.3 + streetTreeRng() * 0.5;
          const trunkH = 3.2 + streetTreeRng() * 0.8;
          const off = r.halfW + 4.2;
          const wx = ax + (bx - ax) * t - uz * off * side;
          const wz = az + (bz - az) * t + ux * off * side;
          // Дорога входит в несколько тайлов целиком: сажаем только свою часть.
          if (wx < tileLx0 || wx >= tileLx1 || wz < tileLz0 || wz >= tileLz1) continue;
          // Дерево должно целиком помещаться вне покрытия: запас включает
          // радиус кроны, бордюр и ошибку/перекрытие соседних осей.
          if (roadEdgeClearance(wx, wz) < crownR + 0.6) continue;
          if (buildingConflict(wx, wz, crownR + 0.8)) continue;
          let tooClose = false;
          for (const q of treeCenters) {
            if (Math.hypot(q[0] - wx, q[1] - wz) < q[2] + crownR + 0.9) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;
          treeCenters.push([wx, wz, crownR]);
          streetTreeCount++;
          // appendTree принимает мировые координаты (внутри — lx/lz).
          appendTree(wx + cx, wz + cz, crownR, trunkH);
        }
      }
    }
  }

  // --- Остановки: столб + табличка ---
  for (const f of layer(tile, 'transit_stops')) {
    const p = pointCoord(f);
    if (!p) continue;
    const px = lx(p[0]!);
    const pz = lz(p[1]!);
    const pole = new THREE.CylinderGeometry(0.05, 0.05, 3, 6);
    pole.translate(px, groundY + 1.5, pz);
    const np = pole.index ? pole.toNonIndexed() : pole;
    if (np !== pole) pole.dispose();
    np.deleteAttribute('uv');
    stopPoleGeos.push(np);
    appendBoxPart(stopSignGeos, 0.6, 0.45, 0.06, px, groundY + 3.1, pz);

    // Блок3: павильон (shelter=yes) и скамейка (bench=yes) из данных тайла,
    // развёрнуты лицом к дороге по nearest_road_id.
    const tags = (f.tags ?? {}) as Record<string, unknown>;
    const wantShelter = tags['shelter'] === 'yes';
    const wantBench = tags['bench'] === 'yes';
    if (!wantShelter && !wantBench) continue;
    const roadId = typeof f['nearest_road_id'] === 'string' ? f['nearest_road_id'] : null;
    const path = roadId ? roadPaths.get(roadId) : undefined;
    const face = path ? pathFacing(path, px, pz) : null;
    // Локальный −Z смотрит «к дороге» (конвенция forward = −Z).
    const yaw = face ? Math.atan2(-face.fx, -face.fz) : 0;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const wx = (ox: number, oz: number): number => px + ox * cos + oz * sin;
    const wz = (ox: number, oz: number): number => pz - ox * sin + oz * cos;

    if (wantShelter) {
      // Стойки + крыша (каркас), задняя и боковые стекла; +Z — от дороги.
      appendBoxPart(
        shelterFrameGeos, 0.07, 1.95, 0.07, wx(-0.97, -0.6), groundY + 0.98, wz(-0.97, -0.6), yaw
      );
      appendBoxPart(
        shelterFrameGeos, 0.07, 1.95, 0.07, wx(0.97, -0.6), groundY + 0.98, wz(0.97, -0.6), yaw
      );
      appendBoxPart(shelterFrameGeos, 2.0, 0.09, 1.35, wx(0, 0.05), groundY + 1.98, wz(0, 0.05), yaw);
      appendBoxPart(shelterGlassGeos, 1.9, 1.7, 0.05, wx(0, 0.62), groundY + 1.0, wz(0, 0.62), yaw);
      appendBoxPart(
        shelterGlassGeos, 0.05, 1.7, 0.75, wx(-0.97, 0.28), groundY + 1.0, wz(-0.97, 0.28), yaw
      );
      appendBoxPart(
        shelterGlassGeos, 0.05, 1.7, 0.75, wx(0.97, 0.28), groundY + 1.0, wz(0.97, 0.28), yaw
      );
    }
    if (wantBench) {
      // Скамейка лицом к дороге: спинка со стороны +Z (от дороги).
      appendBoxPart(benchGeos, 1.5, 0.07, 0.4, wx(0, 0.45), groundY + 0.44, wz(0, 0.45), yaw);
      appendBoxPart(benchGeos, 1.5, 0.5, 0.06, wx(0, 0.63), groundY + 0.72, wz(0, 0.63), yaw);
      appendBoxPart(
        shelterFrameGeos, 0.06, 0.4, 0.36, wx(-0.6, 0.45), groundY + 0.2, wz(-0.6, 0.45), yaw
      );
      appendBoxPart(
        shelterFrameGeos, 0.06, 0.4, 0.36, wx(0.6, 0.45), groundY + 0.2, wz(0.6, 0.45), yaw
      );
    }
  }

  // --- Дорожные знаки (Блок3): столб + табличка в цвет style.color ---
  for (const f of layer(tile, 'traffic_signs')) {
    const p = pointCoord(f);
    if (!p) continue;
    const px = lx(p[0]!);
    const pz = lz(p[1]!);
    const pole = new THREE.CylinderGeometry(0.04, 0.04, 2.3, 6);
    pole.translate(px, groundY + 1.15, pz);
    const np = pole.index ? pole.toNonIndexed() : pole;
    if (np !== pole) pole.dispose();
    np.deleteAttribute('uv');
    stopPoleGeos.push(np);
    const roadId = typeof f['nearest_road_id'] === 'string' ? f['nearest_road_id'] : null;
    const path = roadId ? roadPaths.get(roadId) : undefined;
    const face = path ? pathFacing(path, px, pz) : null;
    const yaw = face ? Math.atan2(-face.fx, -face.fz) : 0;
    const style = f.style as Record<string, unknown> | undefined;
    const hex = typeof style?.color === 'string' ? style.color : '#c03030';
    const col = new THREE.Color();
    col.setStyle(hex);
    appendColoredBox(signPlateGeos, 0.5, 0.5, 0.05, px, groundY + 2.0, pz, yaw, col);
  }

  addMergedMesh(group, disposer, roadGeos, materials.road, 'tile-roads', { receive: true });
  addMergedMesh(group, disposer, sidewalkGeos, materials.sidewalk, 'tile-sidewalks', {
    receive: true
  });
  addMergedMesh(group, disposer, pathGeos, materials.sidewalk, 'tile-paths', { receive: true });
  addMergedMesh(group, disposer, curbGeos, materials.curb, 'tile-curbs', { cast: true, receive: true });
  addMergedMesh(group, disposer, markingGeos, materials.marking, 'tile-markings');
  addMergedMesh(group, disposer, grassGeos, materials.grass, 'tile-grass', { receive: true });
  addMergedMesh(group, disposer, fenceGeos, materials.fence, 'tile-fences', {
    cast: true,
    receive: true
  });
  addMergedMesh(group, disposer, wallGeos, materials.wall, 'tile-walls', {
    cast: true,
    receive: true
  });
  addMergedMesh(group, disposer, roofGeos, materials.roof, 'tile-roofs', {
    cast: true,
    receive: true
  });
  addMergedMesh(group, disposer, trunkGeos, materials.trunk, 'tile-trunks', { cast: true });
  addMergedMesh(group, disposer, crownGeos, materials.crown, 'tile-crowns', {
    cast: true,
    receive: true
  });
  addMergedMesh(group, disposer, stopPoleGeos, materials.stopPole, 'tile-stop-poles', {
    cast: true
  });
  addMergedMesh(group, disposer, stopSignGeos, materials.stopSign, 'tile-stop-signs');
  // Блок3: павильоны, скамейки, дорожные знаки.
  addMergedMesh(group, disposer, shelterFrameGeos, materials.shelterFrame, 'tile-shelter-frames', {
    cast: true
  });
  addMergedMesh(group, disposer, shelterGlassGeos, materials.shelterGlass, 'tile-shelter-glass', {
    receive: true
  });
  addMergedMesh(group, disposer, benchGeos, materials.bench, 'tile-benches', { cast: true });
  addMergedMesh(group, disposer, signPlateGeos, materials.signPlate, 'tile-sign-plates');

  return { group, disposer };
}
