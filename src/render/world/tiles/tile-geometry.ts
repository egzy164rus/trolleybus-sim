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
  createRoofTexture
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
  readonly grass: THREE.MeshStandardMaterial;
  readonly fence: THREE.MeshStandardMaterial;
  readonly wall: THREE.MeshStandardMaterial;
  readonly roof: THREE.MeshStandardMaterial;
  readonly trunk: THREE.MeshStandardMaterial;
  readonly crown: THREE.MeshStandardMaterial;
  readonly stopPole: THREE.MeshStandardMaterial;
  readonly stopSign: THREE.MeshBasicMaterial;
}

/** Общие материалы тайлов (создаются один раз на TileManager, освобождаются им же). */
export function createTileMaterials(disposer: RenderDisposer): TileMaterials {
  // Процедурные текстуры (CanvasTexture,0 МБ внешних ассетов). В Node/тестах
  // document нет → фабрики вернут null и материалы останутся на цвете-заглушке.
  // UV геометрии задаёт масштаб: дороги/тротуары — мировые/8 м (ROAD_UV_TILE_M),
  // газоны — /4, фасады — /6 (окно3×3), крыши — /2 (см. texture-factory).
  const asphalt = createAsphaltTexture(disposer);
  const paving = createPavingTexture(disposer);
  const grass = createGrassTexture(disposer);
  const facade = createFacadeTexture(disposer);
  const roof = createRoofTexture(disposer);
  const bark = createBarkTexture(disposer);
  const leaf = createLeafTexture(disposer);
  return {
    road: disposer.track(
      new THREE.MeshStandardMaterial({
        // Цвет запечён в текстуре; без неё — прежний серый.
        color: asphalt ? 0xffffff : 0x59626f,
        map: asphalt,
        roughnessMap: asphalt,
        bumpMap: asphalt,
        bumpScale: 0.22,
        roughness: asphalt ? 1.0 : 0.9,
        metalness: 0.04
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
        bumpMap: paving,
        bumpScale: 0.12,
        roughness: paving ? 1.0 : 0.94,
        metalness: 0.02
      })
    ),
    grass: disposer.track(
      new THREE.MeshStandardMaterial({
        color: grass ? 0xffffff : 0xb9cf96,
        map: grass,
        bumpMap: grass,
        bumpScale: 0.15,
        roughness: 0.96,
        metalness: 0
      })
    ),
    fence: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x6b6257, roughness: 0.9, metalness: 0.05 })
    ),
    wall: disposer.track(
      new THREE.MeshStandardMaterial({
        color: facade ? 0xffffff : 0xc9bcaa,
        map: facade,
        bumpMap: facade,
        bumpScale: 0.06,
        roughness: 0.9,
        metalness: 0,
        side: THREE.DoubleSide
      })
    ),
    roof: disposer.track(
      new THREE.MeshStandardMaterial({
        color: roof ? 0xffffff : 0x8a7f74,
        map: roof,
        bumpMap: roof,
        bumpScale: 0.25,
        roughness: 0.95
      })
    ),
    trunk: disposer.track(
      new THREE.MeshStandardMaterial({
        color: bark ? 0xffffff : 0x6d5340,
        map: bark,
        bumpMap: bark,
        bumpScale: 0.3,
        roughness: 0.95,
        metalness: 0
      })
    ),
    crown: disposer.track(
      new THREE.MeshStandardMaterial({
        color: leaf ? 0xffffff : 0x4f8f45,
        map: leaf,
        bumpMap: leaf,
        bumpScale: 0.4,
        roughness: 0.95,
        metalness: 0
      })
    ),
    stopPole: disposer.track(
      new THREE.MeshStandardMaterial({ color: 0x3d4450, roughness: 0.6, metalness: 0.4 })
    ),
    stopSign: disposer.track(new THREE.MeshBasicMaterial({ color: 0x2f6fd4 }))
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
  const pathGeos: THREE.BufferGeometry[] = [];
  const grassGeos: THREE.BufferGeometry[] = [];
  const fenceGeos: THREE.BufferGeometry[] = [];
  const wallGeos: THREE.BufferGeometry[] = [];
  const roofGeos: THREE.BufferGeometry[] = [];
  const trunkGeos: THREE.BufferGeometry[] = [];
  const crownGeos: THREE.BufferGeometry[] = [];
  const stopPoleGeos: THREE.BufferGeometry[] = [];
  const stopSignGeos: THREE.BufferGeometry[] = [];

  const lx = (wx: number): number => wx - cx;
  const lz = (wz: number): number => wz - cz;

  // Высоты относительно земли — ступенчато, чтобы не зебрить (z-fighting).
  const Y_GRASS = groundY + 0.006;
  const Y_WALK = groundY + 0.012;
  const Y_PATH = groundY + 0.014;
  const Y_ROAD = groundY + 0.015;
  const Y_CROSS = groundY + 0.02;
  const Y_MARK = groundY + 0.025;
  const Y_FENCE = groundY + 0.03;

  // --- Дороги, тротуары, пути, разметка, зебры ---
  for (const f of layer(tile, 'roads')) {
    const c = lineCoords(f);
    if (c) emitPolyline(roadGeos, c.map((p) => [lx(p[0]!), lz(p[1]!)]), stripWidth(f, 7), Y_ROAD, cx, cz);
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
  for (const f of layer(tile, 'trees')) {
    const p = pointCoord(f);
    if (!p) continue;
    const r = num(f.crown_r_m, 3);
    const trunkH = 1.7;
    const trunk = new THREE.CylinderGeometry(0.09, 0.13, trunkH, 5);
    trunk.translate(lx(p[0]!), groundY + trunkH * 0.5, lz(p[1]!));
    const nt = trunk.index ? trunk.toNonIndexed() : trunk;
    if (nt !== trunk) trunk.dispose();
    // UV цилиндра сохраняются и масштабируются — кора тайлится, а не тянется.
    scaleUv(nt, 2, 2);
    trunkGeos.push(nt);

    const crown = new THREE.SphereGeometry(r, 7, 5);
    crown.scale(1, 0.8, 1);
    crown.translate(lx(p[0]!), groundY + trunkH + r * 0.55, lz(p[1]!));
    const nc = crown.index ? crown.toNonIndexed() : crown;
    if (nc !== crown) crown.dispose();
    // Сфера: родной UV ×3 — листовые кластеры не растягиваются на больших кронах.
    scaleUv(nc, 3, 3);
    crownGeos.push(nc);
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
  }

  addMergedMesh(group, disposer, roadGeos, materials.road, 'tile-roads', { receive: true });
  addMergedMesh(group, disposer, sidewalkGeos, materials.sidewalk, 'tile-sidewalks', {
    receive: true
  });
  addMergedMesh(group, disposer, pathGeos, materials.sidewalk, 'tile-paths', { receive: true });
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

  return { group, disposer };
}
