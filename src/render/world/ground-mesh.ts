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

/**
 * Создаёт плоскость дороги строго на высоте simSettings.groundY (без смещений).
 * Также добавляет продольную ось -Z/+Z (белая осевая полоса, при X=0), не поднимая сам groundMesh.
 */
export function createGroundMesh(
  groundY: number,
  disposer: RenderDisposer,
  buryLanesUnderGround = false
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ground-group';

  const geometry = disposer.track(new THREE.PlaneGeometry(6400, 6400));
  geometry.rotateX(-Math.PI / 2);

  const texture = createRoadGridTexture(disposer);
  const material = disposer.track(
    new THREE.MeshStandardMaterial({
      color: texture ? 0xffffff : 0x475261,
      map: texture,
      roughness: 0.92,
      metalness: 0.05
    })
  );

  const groundMesh = new THREE.Mesh(geometry, material);
  groundMesh.name = 'ground-plane';
  groundMesh.receiveShadow = true;
  // Явно: высота дороги строго равна simSettings.groundY (не +0.01).
  groundMesh.position.y = groundY;
  group.add(groundMesh);

  // Продольная разметка вдоль оси Север-Юг (-Z / +Z) и жёлтая боковая линия объединены в 1 Mesh.
  const makeLaneGeo = (x: number, hexColor: number): THREE.BufferGeometry => {
    const g = new THREE.PlaneGeometry(0.18, 600);
    g.rotateX(-Math.PI / 2);
    g.translate(x, groundY, -250);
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
