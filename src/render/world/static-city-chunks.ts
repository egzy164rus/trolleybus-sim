import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { StaticCityChunkBucket, StaticCityWorldData } from '@shared/index';
import { RenderDisposer } from '../memory/disposer';

interface LoadedChunkEntry {
  readonly key: string;
  readonly cx: number;
  readonly cz: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly group: THREE.Group;
  readonly lod0Group: THREE.Group;
  readonly lod1Group: THREE.Group;
  readonly disposer: RenderDisposer;
}

function appendBoxPart(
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

/** Размер тайла текстуры асфальта в метрах (мировая проекция UV дорог). */
const ROAD_UV_TILE_M = 8;
// Палитра крон: от тёмно-изумрудной до светло-весенней (деревья и кусты)
const TREE_CROWN_GREENS = [0x3f7d3b, 0x4f8f45, 0x567f3a, 0x6b9a4e, 0x3b6e46, 0x467a3f];

function appendQuadStrip(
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

/** Детерминированный PRNG для процедурных текстур (стабильный результат между загрузками). */
function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Процедурная текстура асфальта: зерно, пятна ремонта, тонкие трещины (тайл 8×8 м). */
function createAsphaltTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  // В тестах document — заглушка без getContext: текстура не создаётся
  if (typeof canvas.getContext !== 'function') return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rng = makeSeededRng(0xa5f17a11);

  ctx.fillStyle = '#b4b4b4';
  ctx.fillRect(0, 0, size, size);

  // Крупное зерно
  for (let i = 0; i < 3200; i++) {
    const g = Math.floor(130 + rng() * 110);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.fillRect(rng() * size, rng() * size, 1.6, 1.6);
  }

  // Пятна (следы ремонта/лужи)
  for (let i = 0; i < 8; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const r = 16 + rng() * 40;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(115,115,115,0.28)');
    grad.addColorStop(1, 'rgba(115,115,115,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Тонкие трещины
  ctx.strokeStyle = 'rgba(88,88,88,0.55)';
  ctx.lineWidth = 1.1;
  for (let i = 0; i < 6; i++) {
    let x = rng() * size;
    let y = rng() * size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    const segs = 3 + Math.floor(rng() * 4);
    for (let sgi = 0; sgi < segs; sgi++) {
      x += (rng() - 0.5) * 70;
      y += (rng() - 0.5) * 70;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Текстура окон фасада (вырез альфа-тестом): 4 колонки × 4 этажа на тайл
 * 9.6 × 12.4 м — окна имеют фиксированный размер в метрах, без растяжки.
 */
function createWindowFacadeTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  if (typeof canvas.getContext !== 'function') return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rng = makeSeededRng(0x0f4ace55);
  ctx.clearRect(0, 0, size, size);

  const cols = 4;
  const rows = 4;
  const cellW = size / cols;
  const cellH = size / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const w = cellW * 0.6;
      const h = cellH * 0.56;
      const x = c * cellW + (cellW - w) / 2;
      const y = r * cellH + (cellH - h) / 2;
      const roll = rng();
      ctx.fillStyle = roll < 0.13 ? '#e9cd85' : roll < 0.55 ? '#26313f' : '#1c2530';
      ctx.fillRect(x, y, w, h);
      // Рама
      ctx.strokeStyle = 'rgba(228,234,240,0.9)';
      ctx.lineWidth = 2.4;
      ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
      // Переплёт (крест)
      ctx.fillStyle = 'rgba(228,234,240,0.75)';
      ctx.fillRect(x + w / 2 - 1.2, y, 2.4, h);
      ctx.fillRect(x, y + h / 2 - 1.2, w, 2.4);
    }
  }

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function appendWireCylinder(
  target: THREE.BufferGeometry[],
  x1: number,
  y1: number,
  z1: number,
  x2: number,
  y2: number,
  z2: number,
  radius: number,
  radial: number,
  upVec: THREE.Vector3,
  tmpDir: THREE.Vector3,
  tmpQuat: THREE.Quaternion,
  tmpMat: THREE.Matrix4,
  tmpPos: THREE.Vector3,
  tmpScale: THREE.Vector3
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.05) return;

  const cyl = new THREE.CylinderGeometry(radius, radius, len, radial);
  tmpDir.set(dx / len, dy / len, dz / len);
  tmpQuat.setFromUnitVectors(upVec, tmpDir);
  tmpPos.set((x1 + x2) * 0.5, (y1 + y2) * 0.5, (z1 + z2) * 0.5);
  tmpMat.compose(tmpPos, tmpQuat, tmpScale);
  cyl.applyMatrix4(tmpMat);
  const nonIdx = cyl.index ? cyl.toNonIndexed() : cyl;
  if (nonIdx !== cyl) cyl.dispose();
  nonIdx.deleteAttribute('uv');
  target.push(nonIdx);
}

/** Тротуарная плитка: колони 0.5 м в тайле 2 м (4×4 плитки со швами). */
function createPavingTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  if (typeof canvas.getContext !== 'function') return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rng = makeSeededRng(0x51de9a11);

  ctx.fillStyle = '#c9c9c4';
  ctx.fillRect(0, 0, size, size);
  // Лёгкая зернистость бетона
  for (let i = 0; i < 1800; i++) {
    const g = Math.floor(165 + rng() * 70);
    ctx.fillStyle = `rgb(${g},${g},${Math.max(0, g - 6)})`;
    ctx.fillRect(rng() * size, rng() * size, 2, 2);
  }
  // Швы плитки (тайл 2 м -> шов каждые 0.5 м)
  ctx.strokeStyle = 'rgba(105,105,100,0.65)';
  ctx.lineWidth = 2;
  const cells = 4;
  for (let i = 0; i <= cells; i++) {
    const p = (i * size) / cells;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Газон: пятнистая трава с земляными проплешинами (тайл 4 м). */
function createGrassTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  if (typeof canvas.getContext !== 'function') return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const rng = makeSeededRng(0x9a22f031);

  ctx.fillStyle = '#7e9260';
  ctx.fillRect(0, 0, size, size);
  // Куртины травы
  for (let i = 0; i < 2600; i++) {
    const shade = rng();
    const r = Math.floor(96 + shade * 50);
    const g = Math.floor(124 + shade * 55);
    const b = Math.floor(64 + shade * 40);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(rng() * size, rng() * size, 2.2, 2.2);
  }
  // Земляные проплешинки
  for (let i = 0; i < 10; i++) {
    const cx = rng() * size;
    const cy = rng() * size;
    const r = 12 + rng() * 26;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    grad.addColorStop(0, 'rgba(140,124,94,0.4)');
    grad.addColorStop(1, 'rgba(140,124,94,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Потоковый менеджер секторов 200x200 м для большой статичной карты 1:1.
 * Хранит в сцене только чанки в радиусе [chunkRadius] секторов вокруг троллейбуса;
 * вышедшие за радиус чанки полностью удаляются из сцены и освобождаются через dispose().
 */
export class StaticCityChunkStreamer {
  public readonly group = new THREE.Group();
  private readonly worldData: StaticCityWorldData;
  private readonly groundY: number;
  private readonly chunkRadius: number;
  private readonly activeChunks = new Map<string, LoadedChunkEntry>();
  private readonly desiredKeysScratch = new Set<string>();
  private readonly removeKeysScratch: string[] = [];

  // Разделяемые геометрии и материалы (освобождаются общим disposer в конце сессии)
  private readonly sharedDisposer = new RenderDisposer();
  private readonly roadMat: THREE.MeshStandardMaterial;
  private readonly markingMat: THREE.MeshBasicMaterial;
  private readonly walkMat: THREE.MeshStandardMaterial;
  private readonly grassMat: THREE.MeshStandardMaterial;
  private readonly bushMat: THREE.MeshStandardMaterial;
  private readonly wireMat: THREE.MeshStandardMaterial;
  private readonly switchMat: THREE.MeshBasicMaterial;
  private readonly poleMat: THREE.MeshStandardMaterial;
  private readonly poleArmMat: THREE.MeshStandardMaterial;
  private readonly bldgLod0Mat: THREE.MeshStandardMaterial;
  private readonly bldgRoofMat: THREE.MeshStandardMaterial;
  private readonly bldgWinCutoutMat: THREE.MeshStandardMaterial;
  private readonly bldgLod1Mat: THREE.MeshLambertMaterial;
  private readonly trunkMat: THREE.MeshStandardMaterial;
  private readonly crownMat: THREE.MeshStandardMaterial;
  private readonly stopShelterMat: THREE.MeshStandardMaterial;
  private readonly stopSignMat: THREE.MeshBasicMaterial;
  private readonly terminalSignMat: THREE.MeshBasicMaterial;
  private readonly depotWallMat: THREE.MeshStandardMaterial;
  private readonly depotGateMat: THREE.MeshStandardMaterial;

  private readonly unitBoxGeo: THREE.BoxGeometry;
  private readonly poleGeo: THREE.CylinderGeometry;
  private readonly poleArmGeo: THREE.BufferGeometry;
  private readonly switchMarkerGeo: THREE.BoxGeometry;
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly crownGeo: THREE.ConeGeometry;
  private readonly bushGeo: THREE.SphereGeometry;

  private readonly scratchObj = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly upVec = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);

  private lastOriginX = 0;
  private lastOriginZ = 0;
  private lastCurCx = Number.NaN;
  private lastCurCz = Number.NaN;
  private totalSpawnedCount = 0;
  private totalDisposedCount = 0;

  public constructor(
    worldData: StaticCityWorldData,
    groundY = 0,
    chunkRadius = 2
  ) {
    this.group.name = 'static-city-chunks-group';
    this.worldData = worldData;
    this.groundY = groundY;
    this.chunkRadius = Math.max(1, Math.min(5, Math.floor(chunkRadius)));

    this.roadMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({
        color: 0x59626f,
        map: createAsphaltTexture(this.sharedDisposer),
        roughness: 0.9,
        metalness: 0.04,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    );
    this.markingMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0xf1f5f9 })
    );
    this.walkMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xd8d8d2,
        map: createPavingTexture(this.sharedDisposer),
        roughness: 0.94,
        metalness: 0.02
      })
    );
    this.grassMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xb9cf96,
        map: createGrassTexture(this.sharedDisposer),
        roughness: 0.96,
        metalness: 0
      })
    );
    this.bushMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 })
    );
    this.wireMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x242b34, roughness: 0.5, metalness: 0.55 })
    );
    this.switchMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    );
    this.poleMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.7, metalness: 0.3 })
    );
    this.poleArmMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.55, metalness: 0.45 })
    );
    this.bldgLod0Mat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05 })
    );
    this.bldgRoofMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.08 })
    );
    // Оконный пояс: текстура окон с alphaTest — стекло/рамы «вырезаются»,
    // сквозь прозрачные участки виден окрашенный корпус здания.
    this.bldgWinCutoutMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({
        map: createWindowFacadeTexture(this.sharedDisposer),
        color: 0xffffff,
        alphaTest: 0.5,
        transparent: false,
        roughness: 0.32,
        metalness: 0.08
      })
    );
    this.bldgLod1Mat = this.sharedDisposer.track(
      new THREE.MeshLambertMaterial({ color: 0xc2c8d1 })
    );
    this.trunkMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.92 })
    );
    // Белый базовый цвет — настоящий оттенок задаётся per-instance (setColorAt)
    this.crownMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 })
    );
    this.stopShelterMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.6, metalness: 0.25 })
    );
    this.stopSignMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0x0ea5e9 })
    );
    this.terminalSignMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0xeab308 })
    );
    this.depotWallMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x9aa5b1, roughness: 0.85 })
    );
    this.depotGateMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7, metalness: 0.35 })
    );

    this.unitBoxGeo = this.sharedDisposer.track(new THREE.BoxGeometry(1, 1, 1));
    this.poleGeo = this.sharedDisposer.track(new THREE.CylinderGeometry(0.11, 0.14, 6.4, 6));
    // Кронштейн опоры: горизонтальная труба вдоль +X от стойки + изолятор на конце
    const armCore = new THREE.CylinderGeometry(0.032, 0.032, 1.3, 5);
    armCore.rotateZ(Math.PI / 2);
    armCore.translate(0.11 + 0.65, 0, 0);
    const armInsulator = new THREE.CylinderGeometry(0.058, 0.058, 0.22, 6);
    armInsulator.rotateZ(Math.PI / 2);
    armInsulator.translate(1.5, 0, 0);
    const mergedArm = mergeGeometries([armCore, armInsulator], false);
    armCore.dispose();
    armInsulator.dispose();
    this.poleArmGeo = this.sharedDisposer.track(mergedArm ?? new THREE.BoxGeometry(1, 0.06, 0.06));
    this.switchMarkerGeo = this.sharedDisposer.track(new THREE.BoxGeometry(0.55, 0.32, 0.55));
    this.trunkGeo = this.sharedDisposer.track(new THREE.CylinderGeometry(0.14, 0.22, 1, 5));
    this.crownGeo = this.sharedDisposer.track(new THREE.ConeGeometry(1, 1, 6));
    this.bushGeo = this.sharedDisposer.track(new THREE.SphereGeometry(1, 7, 5));
  }

  public getChunkSizeM(): number {
    return this.worldData.chunkSizeM;
  }

  public getChunkRadius(): number {
    return this.chunkRadius;
  }

  public getActiveChunkCount(): number {
    return this.activeChunks.size;
  }

  public getActiveChunkKeys(): string[] {
    return Array.from(this.activeChunks.keys());
  }

  public getTotalSpawnedCount(): number {
    return this.totalSpawnedCount;
  }

  public getTotalDisposedCount(): number {
    return this.totalDisposedCount;
  }

  public isLod0Active(cx: number, cz: number): boolean {
    const entry = this.activeChunks.get(`${cx},${cz}`);
    return entry ? entry.lod0Group.visible : false;
  }

  public isLod1Active(cx: number, cz: number): boolean {
    const entry = this.activeChunks.get(`${cx},${cz}`);
    return entry ? entry.lod1Group.visible : false;
  }

  public update(vehicleWorldX: number, vehicleWorldZ: number, originX: number, originZ: number): void {
    const sizeM = this.worldData.chunkSizeM;
    const curCx = Math.floor(vehicleWorldX / sizeM);
    const curCz = Math.floor(vehicleWorldZ / sizeM);
    const originChanged = originX !== this.lastOriginX || originZ !== this.lastOriginZ;
    const cellChanged = curCx !== this.lastCurCx || curCz !== this.lastCurCz;

    if (!cellChanged && !originChanged) {
      return;
    }

    this.lastOriginX = originX;
    this.lastOriginZ = originZ;

    if (cellChanged) {
      this.lastCurCx = curCx;
      this.lastCurCz = curCz;

      // 1. Определяем целевой набор секторов [curCx - r .. curCx + r] x [curCz - r .. curCz + r]
      this.desiredKeysScratch.clear();
      for (let dx = -this.chunkRadius; dx <= this.chunkRadius; dx++) {
        for (let dz = -this.chunkRadius; dz <= this.chunkRadius; dz++) {
          this.desiredKeysScratch.add(`${curCx + dx},${curCz + dz}`);
        }
      }

      // 2. Выгружаем старые сектора за пределами радиуса через dispose()
      this.removeKeysScratch.length = 0;
      for (const key of this.activeChunks.keys()) {
        if (!this.desiredKeysScratch.has(key)) {
          this.removeKeysScratch.push(key);
        }
      }
      for (let i = 0; i < this.removeKeysScratch.length; i++) {
        const key = this.removeKeysScratch[i]!;
        const entry = this.activeChunks.get(key);
        if (entry) {
          this.group.remove(entry.group);
          entry.disposer.disposeAll();
          this.activeChunks.delete(key);
          this.totalDisposedCount++;
        }
      }

      // 3. Загружаем новые сектора, вошедшие в радиус видимости
      for (let dx = -this.chunkRadius; dx <= this.chunkRadius; dx++) {
        for (let dz = -this.chunkRadius; dz <= this.chunkRadius; dz++) {
          const cx = curCx + dx;
          const cz = curCz + dz;
          const key = `${cx},${cz}`;
          if (!this.activeChunks.has(key)) {
            const spawned = this.spawnChunk(cx, cz, originX, originZ);
            if (spawned) {
              this.activeChunks.set(key, spawned);
              this.group.add(spawned.group);
              this.totalSpawnedCount++;
            }
          }
        }
      }
    }

    // 4. Обновляем LOD и позиции активных чанков с учётом Origin Shifting
    for (const entry of this.activeChunks.values()) {
      entry.group.position.set(entry.centerX - originX, 0, entry.centerZ - originZ);
      const distCheb = Math.max(Math.abs(entry.cx - curCx), Math.abs(entry.cz - curCz));
      const useLod0 = distCheb <= 1;
      entry.lod0Group.visible = useLod0;
      entry.lod1Group.visible = !useLod0;
    }
  }

  private spawnChunk(
    cx: number,
    cz: number,
    originX: number,
    originZ: number
  ): LoadedChunkEntry | null {
    const key = `${cx},${cz}`;
    const bucket: StaticCityChunkBucket | undefined = this.worldData.chunks.get(key);
    const sizeM = this.worldData.chunkSizeM;
    const centerX = (cx + 0.5) * sizeM;
    const centerZ = (cz + 0.5) * sizeM;

    const chunkGroup = new THREE.Group();
    chunkGroup.name = `static-chunk-${cx}-${cz}`;
    chunkGroup.position.set(centerX - originX, 0, centerZ - originZ);

    const lod0Group = new THREE.Group();
    lod0Group.name = `chunk-lod0-${cx}-${cz}`;
    const lod1Group = new THREE.Group();
    lod1Group.name = `chunk-lod1-${cx}-${cz}`;
    lod1Group.visible = false;
    chunkGroup.add(lod0Group, lod1Group);

    const chunkDisposer = new RenderDisposer();
    if (!bucket) {
      return {
        key,
        cx,
        cz,
        centerX,
        centerZ,
        group: chunkGroup,
        lod0Group,
        lod1Group,
        disposer: chunkDisposer
      };
    }

    const toLocalX = (wx: number): number => wx - centerX;
    const toLocalZ = (wz: number): number => wz - centerZ;

    // 1. Дороги и разметка чанка
    if (bucket.roads.length > 0) {
      const roadGeos: THREE.BufferGeometry[] = [];
      const markGeos: THREE.BufferGeometry[] = [];
      const polePositions: Array<{ x: number; z: number; yawRad: number; heightM: number }> = [];

      for (let ri = 0; ri < bucket.roads.length; ri++) {
        const r = bucket.roads[ri]!;
        const lx1 = toLocalX(r.x1);
        const lz1 = toLocalZ(r.z1);
        const lx2 = toLocalX(r.x2);
        const lz2 = toLocalZ(r.z2);
        // Случайное микросмещение по Y (0–4 мм): пересекающиеся сегменты на
        // развязках больше не «зебрят» из-за копланарного z-fighting.
        const roadEps =
          (Math.abs(Math.sin(r.x1 * 12.9898 + r.z1 * 78.233)) % 1) * 0.004;
        appendQuadStrip(
          roadGeos,
          lx1,
          lz1,
          lx2,
          lz2,
          r.widthM,
          this.groundY + 0.015 + roadEps,
          centerX,
          centerZ
        );

        // Осевая линия
        const dx = lx2 - lx1;
        const dz = lz2 - lz1;
        const len = Math.hypot(dx, dz);
        if (len > 4) {
          const ux = dx / len;
          const uz = dz / len;
          const rx = -uz;
          const rz = ux;
          const dashes = Math.max(1, Math.floor(len / 8));
          for (let d = 0; d < dashes; d++) {
            const s0 = (d + 0.15) / dashes;
            const s1 = (d + 0.65) / dashes;
            appendQuadStrip(
              markGeos,
              lx1 + dx * s0,
              lz1 + dz * s0,
              lx1 + dx * s1,
              lz1 + dz * s1,
              0.16,
              this.groundY + 0.025
            );
          }
          // Опоры КС у края дороги (если нет явных опор в JSON);
          // кронштейн смотрит от опоры к центру проезжей части.
          if (bucket.poles.length === 0) {
            const mx = (lx1 + lx2) * 0.5;
            const mz = (lz1 + lz2) * 0.5;
            const px = mx + rx * (r.widthM * 0.5 + 0.8);
            const pz = mz + rz * (r.widthM * 0.5 + 0.8);
            polePositions.push({
              x: px,
              z: pz,
              // Направление кронштейна к центру дороги: dir = (-rx, -rz), yaw = atan2(-dz, dx)
              yawRad: Math.atan2(rz, -rx),
              heightM: 6.4
            });
          }
        }
      }

      for (const jp of bucket.poles) {
        polePositions.push({
          x: toLocalX(jp.x),
          z: toLocalZ(jp.z),
          yawRad: jp.yawRad,
          heightM: jp.heightM
        });
      }

      // Тротуары, газоны и кромочная линия (готовые отрезки из данных,
      // с разрывами на перекрёстках; микро-eps против z-fighting на стыках)
      const walkGeos: THREE.BufferGeometry[] = [];
      const grassGeos: THREE.BufferGeometry[] = [];
      for (const ov of bucket.overlays) {
        const ox1 = toLocalX(ov.x1);
        const oz1 = toLocalZ(ov.z1);
        const ox2 = toLocalX(ov.x2);
        const oz2 = toLocalZ(ov.z2);
        const eps = (Math.abs(Math.sin(ov.x1 * 7.13 + ov.z1 * 3.71)) % 1) * 0.004;
        if (ov.kind === 'walk') {
          appendQuadStrip(
            walkGeos,
            ox1,
            oz1,
            ox2,
            oz2,
            ov.widthM,
            this.groundY + 0.07 + eps,
            centerX,
            centerZ,
            2
          );
        } else if (ov.kind === 'grass') {
          appendQuadStrip(
            grassGeos,
            ox1,
            oz1,
            ox2,
            oz2,
            ov.widthM,
            this.groundY + 0.05 + eps,
            centerX,
            centerZ,
            4
          );
        } else {
          appendQuadStrip(
            markGeos,
            ox1,
            oz1,
            ox2,
            oz2,
            ov.widthM,
            this.groundY + 0.028 + eps
          );
        }
      }
      if (walkGeos.length > 0) {
        const m = mergeGeometries(walkGeos, false);
        for (const g of walkGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.walkMat);
          mesh.name = 'chunk-sidewalks';
          mesh.receiveShadow = true;
          chunkGroup.add(mesh);
        }
      }
      if (grassGeos.length > 0) {
        const m = mergeGeometries(grassGeos, false);
        for (const g of grassGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.grassMat);
          mesh.name = 'chunk-verges';
          mesh.receiveShadow = true;
          chunkGroup.add(mesh);
        }
      }

      if (roadGeos.length > 0) {
        const mergedRoads = mergeGeometries(roadGeos, false);
        for (const g of roadGeos) g.dispose();
        if (mergedRoads) {
          mergedRoads.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(mergedRoads), this.roadMat);
          mesh.name = 'chunk-roads';
          mesh.receiveShadow = true;
          chunkGroup.add(mesh);
        }
      }

      if (markGeos.length > 0) {
        const mergedMarks = mergeGeometries(markGeos, false);
        for (const g of markGeos) g.dispose();
        if (mergedMarks) {
          mergedMarks.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(mergedMarks), this.markingMat);
          mesh.name = 'chunk-road-markings';
          chunkGroup.add(mesh);
        }
      }

      if (polePositions.length > 0) {
        const polesInst = new THREE.InstancedMesh(
          this.poleGeo,
          this.poleMat,
          polePositions.length
        );
        polesInst.name = 'chunk-catenary-poles';
        const armsInst = new THREE.InstancedMesh(
          this.poleArmGeo,
          this.poleArmMat,
          polePositions.length
        );
        armsInst.name = 'chunk-pole-arms';
        for (let i = 0; i < polePositions.length; i++) {
          const p = polePositions[i]!;
          this.scratchObj.position.set(p.x, this.groundY + 3.2, p.z);
          this.scratchObj.rotation.set(0, 0, 0);
          this.scratchObj.scale.set(1, 1, 1);
          this.scratchObj.updateMatrix();
          polesInst.setMatrixAt(i, this.scratchObj.matrix);

          // Кронштейн у верхушки опоры, развернутый к центру дороги
          this.scratchObj.position.set(p.x, this.groundY + p.heightM - 0.5, p.z);
          this.scratchObj.rotation.set(0, p.yawRad, 0);
          this.scratchObj.updateMatrix();
          armsInst.setMatrixAt(i, this.scratchObj.matrix);
        }
        polesInst.instanceMatrix.needsUpdate = true;
        armsInst.instanceMatrix.needsUpdate = true;
        lod0Group.add(polesInst, armsInst);
      }
    }

    // 1.5 Пешеходные переходы («зебры») — полосатая разметка на подходах к перекрёсткам
    if (bucket.crosswalks.length > 0) {
      const cwGeos: THREE.BufferGeometry[] = [];
      for (const cw of bucket.crosswalks) {
        const lx = toLocalX(cw.x);
        const lz = toLocalZ(cw.z);
        const ux = -Math.sin(cw.yawRad); // направление оси дороги (yaw = atan2(-ux,-uz))
        const uz = -Math.cos(cw.yawRad);
        const ax = -uz; // поперёк дороги
        const az = ux;
        const stripeW = 0.42;
        const count = Math.max(2, Math.floor(cw.depthM / 0.78));
        for (let k = 0; k < count; k++) {
          const along = -cw.depthM * 0.5 + (cw.depthM / count) * (k + 0.5);
          const cx = lx + ux * along;
          const cz = lz + uz * along;
          const half = cw.widthM * 0.5;
          appendQuadStrip(
            cwGeos,
            cx - ax * half,
            cz - az * half,
            cx + ax * half,
            cz + az * half,
            stripeW,
            this.groundY + 0.032
          );
        }
      }
      if (cwGeos.length > 0) {
        const m = mergeGeometries(cwGeos, false);
        for (const g of cwGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.markingMat);
          mesh.name = 'chunk-crosswalks';
          chunkGroup.add(mesh);
        }
      }
    }

    // 1.6 Кусты на газонной полосе (LOD0)
    if (bucket.bushes.length > 0) {
      const count = bucket.bushes.length;
      const bushInst = new THREE.InstancedMesh(this.bushGeo, this.bushMat, count);
      bushInst.name = 'chunk-bushes';
      const bushGreens = [0x4c7a3d, 0x557f42, 0x4f8f45, 0x567f3a, 0x6b9a4e, 0x3b6e46];
      for (let i = 0; i < count; i++) {
        const b = bucket.bushes[i]!;
        this.scratchObj.position.set(
          toLocalX(b.x),
          this.groundY + b.heightM * 0.32,
          toLocalZ(b.z)
        );
        this.scratchObj.rotation.set(0, 0, 0);
        this.scratchObj.scale.set(b.radiusM, b.heightM * 0.6, b.radiusM);
        this.scratchObj.updateMatrix();
        bushInst.setMatrixAt(i, this.scratchObj.matrix);
        bushInst.setColorAt(
          i,
          this.scratchColor.setHex(bushGreens[i % bushGreens.length] ?? 0x4c7a3d)
        );
      }
      bushInst.instanceMatrix.needsUpdate = true;
      if (bushInst.instanceColor) bushInst.instanceColor.needsUpdate = true;
      lod0Group.add(bushInst);
    }

    // 2. Провода КС от узла к узлу: контактная пара + несущий (ферменный) провод
    //    с провисанием и вертикальными подвесами + маркеры стрелок
    if (bucket.wires.length > 0) {
      const wireGeos: THREE.BufferGeometry[] = [];
      for (const w of bucket.wires) {
        const lx1 = toLocalX(w.x1);
        const lz1 = toLocalZ(w.z1);
        const lx2 = toLocalX(w.x2);
        const lz2 = toLocalZ(w.z2);
        const dx = lx2 - lx1;
        const dz = lz2 - lz1;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) continue;
        const rx = -dz / len;
        const rz = dx / len;
        const halfSp = w.wireSpacingM * 0.5;
        const wy = this.groundY + w.yM;
        // Провисание несущего провода между узлами (0.05–0.30 м)
        const sag = Math.min(0.3, Math.max(0.05, len * 0.016));
        const messYAt = (t: number): number => wy + 0.45 - sag * Math.sin(Math.PI * t);
        const dropperCount = Math.max(1, Math.floor(len / 7));
        const MESS_SUBS = 3;

        for (const side of [-1, 1] as const) {
          const ox = rx * halfSp * side;
          const oz = rz * halfSp * side;

          // Контактный провод (пара ±wireSpacing/2)
          appendWireCylinder(
            wireGeos,
            lx1 + ox,
            wy,
            lz1 + oz,
            lx2 + ox,
            wy,
            lz2 + oz,
            0.032,
            6,
            this.upVec,
            this.tmpDir,
            this.tmpQuat,
            this.tmpMat,
            this.tmpPos,
            this.tmpScale
          );

          // Несущий провод над контактным — 3 подсегмента с провисанием
          for (let k = 0; k < MESS_SUBS; k++) {
            const t0 = k / MESS_SUBS;
            const t1 = (k + 1) / MESS_SUBS;
            appendWireCylinder(
              wireGeos,
              lx1 + dx * t0 + ox,
              messYAt(t0),
              lz1 + dz * t0 + oz,
              lx1 + dx * t1 + ox,
              messYAt(t1),
              lz1 + dz * t1 + oz,
              0.018,
              5,
              this.upVec,
              this.tmpDir,
              this.tmpQuat,
              this.tmpMat,
              this.tmpPos,
              this.tmpScale
            );
          }

          // Подвесы: контактный провод → несущий, каждые ~7 м
          for (let k = 0; k < dropperCount; k++) {
            const t = (k + 0.5) / dropperCount;
            const px = lx1 + dx * t + ox;
            const pz = lz1 + dz * t + oz;
            appendWireCylinder(
              wireGeos,
              px,
              wy,
              pz,
              px,
              messYAt(t),
              pz,
              0.008,
              4,
              this.upVec,
              this.tmpDir,
              this.tmpQuat,
              this.tmpMat,
              this.tmpPos,
              this.tmpScale
            );
          }
        }
      }

      if (wireGeos.length > 0) {
        const mergedWires = mergeGeometries(wireGeos, false);
        for (const g of wireGeos) g.dispose();
        if (mergedWires) {
          mergedWires.computeBoundingSphere();
          const wireMesh = new THREE.Mesh(chunkDisposer.track(mergedWires), this.wireMat);
          wireMesh.name = 'chunk-wires';
          chunkGroup.add(wireMesh);
        }
      }
    }

    if (bucket.switches.length > 0) {
      const swInst = new THREE.InstancedMesh(
        this.switchMarkerGeo,
        this.switchMat,
        bucket.switches.length
      );
      swInst.name = 'chunk-switches';
      for (let i = 0; i < bucket.switches.length; i++) {
        const sw = bucket.switches[i]!;
        this.scratchObj.position.set(toLocalX(sw.x), this.groundY + sw.yM, toLocalZ(sw.z));
        this.scratchObj.rotation.set(0, 0, 0);
        this.scratchObj.scale.set(1, 1, 1);
        this.scratchObj.updateMatrix();
        swInst.setMatrixAt(i, this.scratchObj.matrix);
      }
      swInst.instanceMatrix.needsUpdate = true;
      chunkGroup.add(swInst);
    }

    // 3. Здания через InstancedMesh + LOD (LOD0: корпус с цветом, крыша, оконный пояс
    //    с текстурой + бытовки на крышах; LOD1: простые коробки)
    if (bucket.buildings.length > 0) {
      const count = bucket.buildings.length;
      const bldgLod0 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgLod0Mat, count);
      const roofLod0 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgRoofMat, count);
      const bldgLod1 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgLod1Mat, count);
      bldgLod0.name = 'chunk-buildings-lod0';
      roofLod0.name = 'chunk-buildings-roofs-lod0';
      bldgLod1.name = 'chunk-buildings-lod1';

      // Оконный пояс: merged-геометрия, UV считается в метрах фасада
      // (тайл 9.6 × 12.4 м = 4 колонки × 4 этажа) — окна не растягиваются.
      const beltGeos: THREE.BufferGeometry[] = [];
      const rooftopIndices: number[] = [];
      const WIN_TILE_U = 9.6;
      const WIN_TILE_V = 12.4;

      for (let i = 0; i < count; i++) {
        const b = bucket.buildings[i]!;
        const lx = toLocalX(b.x);
        const lz = toLocalZ(b.z);

        // LOD0 корпус
        this.scratchObj.position.set(lx, this.groundY + b.heightM * 0.5, lz);
        this.scratchObj.rotation.set(0, b.yawRad, 0);
        this.scratchObj.scale.set(b.widthM, b.heightM, b.depthM);
        this.scratchObj.updateMatrix();
        bldgLod0.setMatrixAt(i, this.scratchObj.matrix);
        bldgLod0.setColorAt(i, this.scratchColor.setHex(b.colorHex));

        // LOD1 упрощённая коробка (единый цвет без доп. геометрии)
        bldgLod1.setMatrixAt(i, this.scratchObj.matrix);

        // Крыша (LOD0)
        this.scratchObj.position.set(lx, this.groundY + b.heightM + 0.35, lz);
        this.scratchObj.scale.set(b.widthM + 0.6, 0.7, b.depthM + 0.6);
        this.scratchObj.updateMatrix();
        roofLod0.setMatrixAt(i, this.scratchObj.matrix);
        roofLod0.setColorAt(i, this.scratchColor.setHex(b.roofColorHex));

        // Оконный пояс (LOD0): короб чуть шире корпуса, текстура окон с alphaTest
        const beltH = b.heightM * 0.72;
        const beltGeo = new THREE.BoxGeometry(b.widthM + 0.14, beltH, b.depthM + 0.14);
        const bPos = beltGeo.getAttribute('position');
        const bNor = beltGeo.getAttribute('normal');
        const bUv = beltGeo.getAttribute('uv');
        const uPhase = (Math.abs(Math.sin(b.x * 12.9898 + b.z * 78.233)) * 7.13) % 1;
        for (let v = 0; v < bPos.count; v++) {
          const ny = bNor.getY(v);
          if (Math.abs(ny) > 0.5) {
            // Верх/низ пояса — в прозрачный уголок атласа (окна не «шапкой» на крыше)
            bUv.setXY(v, 0.004, 0.004);
          } else if (Math.abs(bNor.getX(v)) > 0.5) {
            bUv.setXY(
              v,
              bPos.getZ(v) / WIN_TILE_U + uPhase,
              (bPos.getY(v) + beltH * 0.5) / WIN_TILE_V
            );
          } else {
            bUv.setXY(
              v,
              bPos.getX(v) / WIN_TILE_U + uPhase,
              (bPos.getY(v) + beltH * 0.5) / WIN_TILE_V
            );
          }
        }
        beltGeo.rotateY(b.yawRad);
        beltGeo.translate(lx, this.groundY + b.heightM * 0.52, lz);
        beltGeos.push(beltGeo);

        // Бытовки/вентиляционные блоки на крышах высоких зданий (~40%)
        const rnd = ((Math.imul(i + 1, 2654435761) >>> 0) % 1000) / 1000;
        if (b.heightM >= 10 && rnd < 0.4) rooftopIndices.push(i);
      }

      bldgLod0.instanceMatrix.needsUpdate = true;
      if (bldgLod0.instanceColor) bldgLod0.instanceColor.needsUpdate = true;
      roofLod0.instanceMatrix.needsUpdate = true;
      if (roofLod0.instanceColor) roofLod0.instanceColor.needsUpdate = true;
      bldgLod1.instanceMatrix.needsUpdate = true;

      lod0Group.add(bldgLod0, roofLod0);
      lod1Group.add(bldgLod1);

      if (beltGeos.length > 0) {
        const mergedBelt = mergeGeometries(beltGeos, false);
        for (const g of beltGeos) g.dispose();
        if (mergedBelt) {
          mergedBelt.computeBoundingSphere();
          const beltMesh = new THREE.Mesh(chunkDisposer.track(mergedBelt), this.bldgWinCutoutMat);
          beltMesh.name = 'chunk-building-windows';
          lod0Group.add(beltMesh);
        }
      }

      if (rooftopIndices.length > 0) {
        const roofUnits = new THREE.InstancedMesh(
          this.unitBoxGeo,
          this.bldgRoofMat,
          rooftopIndices.length
        );
        roofUnits.name = 'chunk-rooftop-units';
        for (let k = 0; k < rooftopIndices.length; k++) {
          const b = bucket.buildings[rooftopIndices[k]!]!;
          const bx = toLocalX(b.x);
          const bz = toLocalZ(b.z);
          const uw = 1.6 + ((k * 7) % 5) * 0.35;
          const ud = 1.4 + ((k * 11) % 4) * 0.4;
          const uh = 1.2 + ((k * 13) % 3) * 0.4;
          const offX = ((k % 3) - 1) * b.widthM * 0.22;
          const offZ = (((Math.floor(k / 3)) % 3) - 1) * b.depthM * 0.2;
          const cos = Math.cos(b.yawRad);
          const sin = Math.sin(b.yawRad);
          this.scratchObj.position.set(
            bx + cos * offX + sin * offZ,
            this.groundY + b.heightM + 0.7 + uh * 0.5,
            bz - sin * offX + cos * offZ
          );
          this.scratchObj.rotation.set(0, b.yawRad, 0);
          this.scratchObj.scale.set(uw, uh, ud);
          this.scratchObj.updateMatrix();
          roofUnits.setMatrixAt(k, this.scratchObj.matrix);
          roofUnits.setColorAt(k, this.scratchColor.setHex(b.roofColorHex));
        }
        roofUnits.instanceMatrix.needsUpdate = true;
        if (roofUnits.instanceColor) roofUnits.instanceColor.needsUpdate = true;
        lod0Group.add(roofUnits);
      }
    }

    // 4. Деревья через InstancedMesh (вдоль обочин в LOD0)
    if (bucket.trees.length > 0) {
      const count = bucket.trees.length;
      const trunks = new THREE.InstancedMesh(this.trunkGeo, this.trunkMat, count);
      const crowns = new THREE.InstancedMesh(this.crownGeo, this.crownMat, count);
      trunks.name = 'chunk-trees-trunks';
      crowns.name = 'chunk-trees-crowns';

      for (let i = 0; i < count; i++) {
        const t = bucket.trees[i]!;
        const lx = toLocalX(t.x);
        const lz = toLocalZ(t.z);
        const trunkH = t.heightM * 0.38;
        const crownH = t.heightM * 0.7;

        this.scratchObj.position.set(lx, this.groundY + trunkH * 0.5, lz);
        this.scratchObj.rotation.set(0, 0, 0);
        this.scratchObj.scale.set(1, trunkH, 1);
        this.scratchObj.updateMatrix();
        trunks.setMatrixAt(i, this.scratchObj.matrix);

        this.scratchObj.position.set(lx, this.groundY + trunkH + crownH * 0.45, lz);
        this.scratchObj.scale.set(t.crownRadiusM, crownH, t.crownRadiusM);
        this.scratchObj.updateMatrix();
        crowns.setMatrixAt(i, this.scratchObj.matrix);
        const greenIdx = Math.abs(Math.round(t.x * 13 + t.z * 7)) % TREE_CROWN_GREENS.length;
        crowns.setColorAt(i, this.scratchColor.setHex(TREE_CROWN_GREENS[greenIdx] ?? 0x3f7d3b));
      }
      trunks.instanceMatrix.needsUpdate = true;
      crowns.instanceMatrix.needsUpdate = true;
      if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
      lod0Group.add(trunks, crowns);
    }

    // 5. Остановки (type: 'stop' | 'terminal')
    if (bucket.stops.length > 0) {
      const shelterGeos: THREE.BufferGeometry[] = [];
      const stopSignGeos: THREE.BufferGeometry[] = [];
      const termSignGeos: THREE.BufferGeometry[] = [];

      for (const st of bucket.stops) {
        // Павильон рисуем по сдвинутой за кромку позиции (shelterX/Z),
        // узел маршрута (x/z) остаётся на обочине для симуляции остановки.
        const lx = toLocalX(st.shelterX);
        const lz = toLocalZ(st.shelterZ);
        // Платформа и павильон
        appendBoxPart(shelterGeos, 2.4, 0.18, 9.0, lx, this.groundY + 0.09, lz, st.yawRad);
        appendBoxPart(shelterGeos, 1.5, 0.14, 4.4, lx, this.groundY + 2.45, lz, st.yawRad);
        appendBoxPart(shelterGeos, 0.15, 2.4, 4.2, lx + 0.65, this.groundY + 1.2, lz, st.yawRad);
        // Стойка с табличкой (голубая для остановки, жёлтая для конечной terminal)
        const targetSigns = st.kind === 'terminal' ? termSignGeos : stopSignGeos;
        appendBoxPart(targetSigns, 0.5, 0.5, 0.12, lx, this.groundY + 3.0, lz, st.yawRad);
      }

      if (shelterGeos.length > 0) {
        const m = mergeGeometries(shelterGeos, false);
        for (const g of shelterGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.stopShelterMat);
          mesh.name = 'chunk-stops-shelters';
          chunkGroup.add(mesh);
        }
      }
      if (stopSignGeos.length > 0) {
        const m = mergeGeometries(stopSignGeos, false);
        for (const g of stopSignGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.stopSignMat);
          mesh.name = 'chunk-stops-signs';
          chunkGroup.add(mesh);
        }
      }
      if (termSignGeos.length > 0) {
        const m = mergeGeometries(termSignGeos, false);
        for (const g of termSignGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.terminalSignMat);
          mesh.name = 'chunk-terminals-signs';
          chunkGroup.add(mesh);
        }
      }
    }

    // 6. Зона депо (depot_2_candidate / depot_2_approx) — ангары, ворота, диспетчерская и КПП
    if (bucket.depots.length > 0) {
      const wallGeos: THREE.BufferGeometry[] = [];
      const gateGeos: THREE.BufferGeometry[] = [];

      for (const dp of bucket.depots) {
        const lx = toLocalX(dp.x);
        const lz = toLocalZ(dp.z);
        const cos = Math.cos(dp.yawRad);
        const sin = Math.sin(dp.yawRad);
        const localToChunk = (dx: number, dz: number): [number, number] => [
          lx + dx * cos + dz * sin,
          lz - dx * sin + dz * cos
        ];

        // Два ремонтных ангара
        for (const [ax, az] of [
          [-14, 0],
          [10, 4]
        ] as const) {
          const [hx, hz] = localToChunk(ax, az);
          appendBoxPart(wallGeos, 14, 6.2, 34, hx, this.groundY + 3.1, hz, dp.yawRad);
          appendBoxPart(wallGeos, 14.6, 1.4, 34.6, hx, this.groundY + 6.9, hz, dp.yawRad);
          const [gx, gz] = localToChunk(ax, az - 17.05);
          appendBoxPart(gateGeos, 9.6, 4.4, 0.25, gx, this.groundY + 2.2, gz, dp.yawRad);
        }
        // Диспетчерская и КПП
        const [ox, oz] = localToChunk(-28, -16);
        appendBoxPart(wallGeos, 11, 6.4, 8, ox, this.groundY + 3.2, oz, dp.yawRad);
      }

      if (wallGeos.length > 0) {
        const m = mergeGeometries(wallGeos, false);
        for (const g of wallGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.depotWallMat);
          mesh.name = 'chunk-depot-hangars';
          chunkGroup.add(mesh);
        }
      }
      if (gateGeos.length > 0) {
        const m = mergeGeometries(gateGeos, false);
        for (const g of gateGeos) g.dispose();
        if (m) {
          m.computeBoundingSphere();
          const mesh = new THREE.Mesh(chunkDisposer.track(m), this.depotGateMat);
          mesh.name = 'chunk-depot-gates';
          chunkGroup.add(mesh);
        }
      }
    }

    return {
      key,
      cx,
      cz,
      centerX,
      centerZ,
      group: chunkGroup,
      lod0Group,
      lod1Group,
      disposer: chunkDisposer
    };
  }

  public dispose(): void {
    for (const entry of this.activeChunks.values()) {
      this.group.remove(entry.group);
      entry.disposer.disposeAll();
    }
    this.activeChunks.clear();
    this.sharedDisposer.disposeAll();
  }
}
