/**
 * Индекс ширины проезжей части — для смещения опор контактной сети на бордюр
 * (offset = ширина/2 + 1.0 м). Источники:
 *  1) road_corridors core.json (rendered_lanes × lane_width_m) — сразу при
 *     старте, до загрузки тайлов;
 *  2) слой roads тайлов (style.width_m — фактическая ширина меша полотна) —
 *     дополняет индекс по мере стриминга.
 * Пространственный индекс — сетка 50 м: lookup за ~мс даже на десятках
 * тысяч сегментов.
 */
import type { TileData } from './tile-geometry';

/** Структурный тип road_corridors из core.json (без импорта @core — слоистость). */
interface CorridorLike {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly rendered_lanes?: number;
  readonly lane_width_m?: number;
}

interface WidthSeg {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly widthM: number;
  /** true — из тайлов (приоритет над core-коридорами). */
  readonly fromTile: boolean;
}

interface RoadFeatureLike {
  readonly geometry?: { readonly type?: string; readonly coordinates?: unknown };
  readonly style?: Record<string, unknown>;
  readonly width_m?: unknown;
}

const CELL_M = 50;
/** Радиус поиска дороги вокруг точки, м. */
const SEARCH_M = 30;
const DEFAULT_WIDTH_M = 7;

export class RoadWidthIndex {
  private readonly segs: WidthSeg[] = [];
  private readonly grid = new Map<string, number[]>();

  private cellKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  private addSeg(seg: WidthSeg): void {
    const id = this.segs.length;
    this.segs.push(seg);
    const minX = Math.min(seg.x1, seg.x2) - SEARCH_M;
    const maxX = Math.max(seg.x1, seg.x2) + SEARCH_M;
    const minZ = Math.min(seg.z1, seg.z2) - SEARCH_M;
    const maxZ = Math.max(seg.z1, seg.z2) + SEARCH_M;
    const cx0 = Math.floor(minX / CELL_M);
    const cx1 = Math.floor(maxX / CELL_M);
    const cz0 = Math.floor(minZ / CELL_M);
    const cz1 = Math.floor(maxZ / CELL_M);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = this.cellKey(cx, cz);
        let list = this.grid.get(key);
        if (!list) {
          list = [];
          this.grid.set(key, list);
        }
        list.push(id);
      }
    }
  }

  /** road_corridors core.json: ширина = rendered_lanes × lane_width_m. */
  public addCoreCorridors(corridors: readonly CorridorLike[]): void {
    for (const c of corridors) {
      const lanes = typeof c.rendered_lanes === 'number' && c.rendered_lanes > 0 ? c.rendered_lanes : 2;
      const laneW = typeof c.lane_width_m === 'number' && c.lane_width_m > 0 ? c.lane_width_m : 3.5;
      this.addSeg({
        x1: c.x1,
        z1: c.z1,
        x2: c.x2,
        z2: c.z2,
        widthM: lanes * laneW,
        fromTile: false
      });
    }
  }

  /** Слой roads тайла: ширина из style.width_m (как у меша полотна). */
  public addTileRoads(tile: TileData): void {
    const roads = tile.layers['roads'];
    if (!roads || roads.length === 0) return;
    for (const raw of roads) {
      const f = raw as RoadFeatureLike;
      const g = f.geometry;
      if (!g || g.type !== 'LineString' || !Array.isArray(g.coordinates)) continue;
      const coords = g.coordinates as number[][];
      const style = f.style;
      const widthRaw =
        (typeof style?.['width_m'] === 'number' ? style['width_m'] : null) ??
        (typeof f.width_m === 'number' ? f.width_m : null) ??
        (typeof style?.['w_m'] === 'number' ? style['w_m'] : null);
      const widthM = typeof widthRaw === 'number' && widthRaw > 0.5 ? widthRaw : DEFAULT_WIDTH_M;
      for (let i = 1; i < coords.length; i++) {
        const a = coords[i - 1];
        const b = coords[i];
        if (!a || !b) continue;
        const x1 = a[0];
        const z1 = a[1];
        const x2 = b[0];
        const z2 = b[1];
        if (
          x1 === undefined ||
          z1 === undefined ||
          x2 === undefined ||
          z2 === undefined ||
          !Number.isFinite(x1) ||
          !Number.isFinite(z1) ||
          !Number.isFinite(x2) ||
          !Number.isFinite(z2)
        ) {
          continue;
        }
        if (Math.hypot(x2 - x1, z2 - z1) < 0.5) continue;
        this.addSeg({ x1, z1, x2, z2, widthM, fromTile: true });
      }
    }
  }

  private collectCandidates(x: number, z: number, out: number[]): void {
    out.length = 0;
    const cx = Math.floor(x / CELL_M);
    const cz = Math.floor(z / CELL_M);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = this.grid.get(this.cellKey(cx + dx, cz + dz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) out.push(list[i]!);
      }
    }
  }

  private nearestSeg(
    x: number,
    z: number,
    requireTile: boolean
  ): { dist: number; projX: number; projZ: number; widthM: number } | null {
    const candidates: number[] = [];
    this.collectCandidates(x, z, candidates);
    let best: { dist: number; projX: number; projZ: number; widthM: number } | null = null;
    for (const id of candidates) {
      const s = this.segs[id]!;
      if (requireTile && !s.fromTile) continue;
      const dx = s.x2 - s.x1;
      const dz = s.z2 - s.z1;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - s.x1) * dx + (z - s.z1) * dz) / len2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = s.x1 + dx * t;
      const pz = s.z1 + dz * t;
      const dist = Math.hypot(x - px, z - pz);
      if (!best || dist < best.dist) best = { dist, projX: px, projZ: pz, widthM: s.widthM };
    }
    return best;
  }

  /**
   * Ширина проезжейной части ближайшей к (x, z) дороги, м.
   * Приоритет — тайлы (фактический меш), затем core-коридоры, иначе дефолт.
   * Стрелочное свойство — метод отдаётся по ссылке в refreshMasts(widthAt),
   * `this` должен сохраняться.
   */
  public readonly widthAt = (x: number, z: number): number => {
    const tileHit = this.nearestSeg(x, z, true);
    if (tileHit && tileHit.dist <= SEARCH_M) return tileHit.widthM;
    const coreHit = this.nearestSeg(x, z, false);
    if (coreHit && coreHit.dist <= SEARCH_M) return coreHit.widthM;
    return DEFAULT_WIDTH_M;
  };

  /**
   * Единичный вектор «от точки к осевой ближайшей дороги» — для разворота
   * кронштейна уличного фонаря в сторону проезжей части.
   */
  public nearestRoadInward(x: number, z: number): { x: number; z: number } | null {
    const hit = this.nearestSeg(x, z, true) ?? this.nearestSeg(x, z, false);
    if (!hit || hit.dist <= 0.05 || hit.dist > SEARCH_M) return null;
    const ix = (hit.projX - x) / hit.dist;
    const iz = (hit.projZ - z) / hit.dist;
    return { x: ix, z: iz };
  }

  public getSegmentCount(): number {
    return this.segs.length;
  }
}
