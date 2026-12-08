import * as THREE from 'three';

/** Размер тайла текстуры асфальта в метрах (мировая проекция UV дорог). */
export const ROAD_UV_TILE_M = 8;
/** Газон: метров на тайл текстуры травы (createGrassTexture). */
export const GRASS_TILE_M = 4;
/** Фасад: метров на тайл — оконная ячейка3×3 м,2×2 ячейки на холсте. */
export const FACADE_TILE_M = 6;
/** Крыша: метров на тайл текстуры рубероида. */
export const ROOF_TILE_M = 2;

/**
 * Параллелепипед (корпус) → в массив геометрий для mergeGeometries.
 * uv удаляется: у блочных материалов нет текстуры.
 */
export function appendBoxPart(
  target: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  yawRad = 0
): void {
  const g = new THREE.BoxGeometry(w, h, d);
  if (yawRad !== 0) g.rotateY(yawRad);
  g.translate(x, y, z);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  if (nonIdx !== g) g.dispose();
  nonIdx.deleteAttribute('uv');
  target.push(nonIdx);
}

/**
 * Лента (quad-strip) вдоль отрезка (x1,z1)→(x2,z2) шириной widthM на высоте y.
 * С UV-проекцией (uvOriginX/Z — мировая точка отсчёта): текстура непрерывна
 * через границы чанков и сегментов, без растяжки на стыках.
 * Без uvOrigin — гладкая заливка (тротуары, разметка).
 */
export function appendQuadStrip(
  target: THREE.BufferGeometry[],
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  widthM: number,
  y: number,
  uvOriginX?: number,
  uvOriginZ?: number,
  uvTileM: number = ROAD_UV_TILE_M
): void {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.05) return;
  const yaw = Math.atan2(-dx, -dz);
  const p = new THREE.PlaneGeometry(widthM, len + widthM * 0.45);
  p.rotateX(-Math.PI / 2);
  p.rotateY(yaw);
  p.translate((x1 + x2) * 0.5, y, (z1 + z2) * 0.5);
  const nonIdx = p.index ? p.toNonIndexed() : p;
  if (nonIdx !== p) p.dispose();
  if (uvOriginX !== undefined && uvOriginZ !== undefined) {
    // Мировая (не зависящая от чанка) проекция UV: текстура непрерывна
    // через границы чанков и сегментов, без растяжки на стыках.
    const pos = nonIdx.getAttribute('position');
    const uvArr = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvArr[i * 2] = (pos.getX(i) + uvOriginX) / uvTileM;
      uvArr[i * 2 + 1] = (pos.getZ(i) + uvOriginZ) / uvTileM;
    }
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  } else {
    nonIdx.deleteAttribute('uv');
  }
  target.push(nonIdx);
}

/**
 * Вертикальная стена вдоль отрезка (x1,z1)→(x2,z2) высоты h от y0.
 * Обе стороны видимы (кольца зданий бывают CW/CCW) — материал с DoubleSide.
 *
 * С uvOriginX/Z (мировой центр тайла) генерируются UV фасада в метрах:
 * u — проекция мировой точки на ось стены (коллинеарные сегменты продолжают
 * один тайл), v — высота над y0. Так окна3×3 м не растягиваются на больших
 * стенах (см. FACADE_TILE_M и createFacadeTexture). Без uvOrigin — как раньше.
 */
export function appendWallStrip(
  target: THREE.BufferGeometry[],
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  h: number,
  y0: number,
  uvOriginX?: number,
  uvOriginZ?: number
): void {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.02 || h <= 0) return;
  const g = new THREE.PlaneGeometry(len, h);
  g.rotateY(Math.atan2(-dz, dx));
  g.translate((x1 + x2) * 0.5, y0 + h * 0.5, (z1 + z2) * 0.5);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  if (nonIdx !== g) g.dispose();
  if (uvOriginX !== undefined && uvOriginZ !== undefined) {
    const ux = dx / len;
    const uz = dz / len;
    const pos = nonIdx.getAttribute('position');
    const uvArr = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i) + uvOriginX;
      const wz = pos.getZ(i) + uvOriginZ;
      uvArr[i * 2] = (wx * ux + wz * uz) / FACADE_TILE_M;
      uvArr[i * 2 + 1] = (pos.getY(i) - y0) / FACADE_TILE_M;
    }
    nonIdx.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  } else {
    nonIdx.deleteAttribute('uv');
  }
  target.push(nonIdx);
}
