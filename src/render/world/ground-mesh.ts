import * as THREE from 'three';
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
  texture.repeat.set(120, 120);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Создаёт плоскость дороги строго на высоте simSettings.groundY (без смещений).
 * Также добавляет продольную ось -Z/+Z (белая осевая полоса, при X=0), не поднимая сам groundMesh.
 */
export function createGroundMesh(groundY: number, disposer: RenderDisposer): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ground-group';

  const geometry = disposer.track(new THREE.PlaneGeometry(1200, 1200));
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

  // Продольная разметка вдоль оси Север-Юг (-Z / +Z) для визуального ориентира движения.
  const laneGeo = disposer.track(new THREE.PlaneGeometry(0.18, 600));
  laneGeo.rotateX(-Math.PI / 2);
  const laneMat = disposer.track(
    new THREE.MeshBasicMaterial({
      color: 0xd9e2ec,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
  );
  const centerLine = new THREE.Mesh(laneGeo, laneMat);
  centerLine.name = 'road-center-line';
  centerLine.position.set(0, groundY, -250);
  group.add(centerLine);

  // Боковая линия правой обочины (X > 0, правый борт), чтобы проверять правило «право = X+».
  const rightEdgeMat = disposer.track(
    new THREE.MeshBasicMaterial({
      color: 0xf0b429,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
  );
  const rightEdge = new THREE.Mesh(laneGeo, rightEdgeMat);
  rightEdge.name = 'road-right-curb-line';
  rightEdge.position.set(2.2, groundY, -250);
  group.add(rightEdge);

  return group;
}
