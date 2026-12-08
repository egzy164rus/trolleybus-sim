import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RenderDisposer } from '../memory/disposer';

function createRoadGridTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') {
    return null;
  }

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Дневной асфальтовый фон (светлее ночного для контрастных теней)
  ctx.fillStyle = '#475261';
  ctx.fillRect(0, 0, size, size);

  // Мелкая сетка (шаг 1 м при тайле 10 м)
  ctx.strokeStyle = '#566375';
  ctx.lineWidth = 2;
  const step = size / 10;
  for (let i = 0; i <= 10; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // Крупная рамка каждые 10 м
  ctx.strokeStyle = '#6d7c91';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, size, size);

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(640, 640);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Стиль текстуры планеты грунта: чертёжная сетка (демо) или природа (статичный город). */
export type GroundStyle = 'road-grid' | 'terrain';

/**
 * Натуральный грунт: сухая трава, земляные проплешинки, лёгкая пятнистость.
 * Тайл 10 м (repeat 640 на плоскости 6400) — как у сеточного стиля,
 * чтобы syncGroundOriginOffset продолжал привязку к мировым координатам.
 */
function createTerrainTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 512;
  const canvas = document.createElement('canvas');
  if (typeof canvas.getContext !== 'function') return null;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Смешиваем зелень и сухую землю (тестовые стабы canvas без градиентов —
  // тогда просто однотонная трава). Цвета темнее газонов (createGrassTexture),
  // чтобы зелёные полигоны green_areas читались на фоне подложки.
  if (typeof ctx.createLinearGradient === 'function') {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#6b7a4e');
    grad.addColorStop(0.5, '#757e52');
    grad.addColorStop(1, '#67754c');
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = '#7f8f5e';
  }
  ctx.fillRect(0, 0, size, size);

  let seed = 0x2f6e2b1;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Травяная мозаика (темнее прежней на ~15 %)
  for (let i = 0; i < 4200; i++) {
    const g = rnd();
    const r = Math.floor(88 + g * 48);
    const gg = Math.floor(106 + g * 48);
    const b = Math.floor(56 + g * 36);
    ctx.fillStyle = `rgb(${r},${gg},${b})`;
    ctx.fillRect(rnd() * size, rnd() * size, 3, 3);
  }
  // Земляные проплешинки
  for (let i = 0; i < 26; i++) {
    const cx = rnd() * size;
    const cy = rnd() * size;
    const rad = 8 + rnd() * 30;
    if (typeof ctx.createRadialGradient !== 'function') break;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, 'rgba(116,100,76,0.34)');
    g.addColorStop(1, 'rgba(116,100,76,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  // Камушки
  for (let i = 0; i < 160; i++) {
    const v = Math.floor(104 + rnd() * 62);
    ctx.fillStyle = `rgba(${v},${v - 6},${v - 14},0.5)`;
    ctx.fillRect(rnd() * size, rnd() * size, 1.5 + rnd() * 2, 1.5 + rnd() * 2);
  }

  const texture = disposer.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(640, 640);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Создаёт плоскость дороги строго на высоте simSettings.groundY (без смещений).
 * Также добавляет продольную ось -Z/+Z (белая осевая полоса, при X=0), не поднимая сам groundMesh.
 */
export function createGroundMesh(
  groundY: number,
  disposer: RenderDisposer,
  buryLanesUnderGround = false,
  style: GroundStyle = 'road-grid',
  /**
   * Визуальное опускание подложки вниз (м). В статическом городе полосы улиц
   * лежат на +0.015 и опускаются грунта на 0.5 м, чтобы плоскость вообще
   * не пересекалась с дорогой (z-fighting «провалов» кусками).
   * В демо-режиме грунт САМ является дорогой (сетка на texture) — не опускаем.
   */
  sinkM = 0
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ground-group';
  const planeY = groundY - sinkM;

  const geometry = disposer.track(new THREE.PlaneGeometry(6400, 6400));
  geometry.rotateX(-Math.PI / 2);

  const texture =
    style === 'terrain' ? createTerrainTexture(disposer) : createRoadGridTexture(disposer);
  const material = disposer.track(
    new THREE.MeshStandardMaterial({
      color: texture ? 0xffffff : style === 'terrain' ? 0x7f8f5e : 0x475261,
      map: texture,
      roughness: 0.92,
      metalness: 0.05
    })
  );

  const groundMesh = new THREE.Mesh(geometry, material);
  groundMesh.name = 'ground-plane';
  groundMesh.receiveShadow = true;
  // Явно: высота подложки = simSettings.groundY минус sinkM (в демо sinkM=0).
  groundMesh.position.y = planeY;
  group.add(groundMesh);

  // Продольная разметка вдоль оси Север-Юг (-Z / +Z) и жёлтая боковая линия объединены в 1 Mesh.
  // В статическом городе она закапывается под грунт (buryLanesUnderGround=true)
  // и не видна — но mesh остаётся в сцене для стабильности draw-call статистики.
  const makeLaneGeo = (x: number, hexColor: number): THREE.BufferGeometry => {
    const g = new THREE.PlaneGeometry(0.18, 600);
    g.rotateX(-Math.PI / 2);
    // Оси лежат на подложке (planeY); при закапывании (bury) mesh уходит
    // ещё на -0.05 ниже — и в статическом городе остаётся под грунтом.
    g.translate(x, planeY, -250);
    const nonIdx = g.toNonIndexed();
    g.dispose();
    const count = nonIdx.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    const col = new THREE.Color(hexColor);
    for (let i = 0; i < count; i++) {
      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return nonIdx;
  };

  const centerLane = makeLaneGeo(0, 0xd9e2ec);
  const rightCurbLane = makeLaneGeo(2.2, 0xf0b429);
  const mergedLanes = mergeGeometries([centerLane, rightCurbLane], false);
  centerLane.dispose();
  rightCurbLane.dispose();

  if (mergedLanes) {
    const laneMat = disposer.track(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
    );
    const laneMesh = new THREE.Mesh(disposer.track(mergedLanes), laneMat);
    laneMesh.name = 'road-lane-markings';
    if (buryLanesUnderGround) {
      laneMesh.position.y = -0.05;
    }
    group.add(laneMesh);
  }

  return group;
}

/**
 * Сдвигает UV текстуры земли при Origin Shifting, чтобы сетка/покрытие земли
 * визуально оставались неподвижными в мире, пока сам ground-plane остаётся около (0, 0).
 */
export function syncGroundOriginOffset(
  groundGroup: THREE.Group,
  originX: number,
  originZ: number
): void {
  const plane = groundGroup.getObjectByName('ground-plane');
  if (!(plane instanceof THREE.Mesh)) return;
  const mat = plane.material as THREE.MeshStandardMaterial;
  if (!mat.map) return;
  // Плоскость 6400x6400 м с repeat 640x640 => 1 тайл = 10 м.
  // Размер кратен 20, чтобы size/20 было целым числом тайлов и смещение UV
  // (origin / tileM) % 1 продолжало привязывать сетку к мировым координатам.
  const tileM = 10;
  mat.map.offset.set((originX / tileM) % 1, -(originZ / tileM) % 1);
}
