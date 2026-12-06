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

function appendQuadStrip(
  target: THREE.BufferGeometry[],
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  widthM: number,
  y: number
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
  nonIdx.deleteAttribute('uv');
  target.push(nonIdx);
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

  const cyl = new THREE.CylinderGeometry(radius, radius, len, 4);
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
  private readonly wireMat: THREE.MeshBasicMaterial;
  private readonly switchMat: THREE.MeshBasicMaterial;
  private readonly poleMat: THREE.MeshStandardMaterial;
  private readonly bldgLod0Mat: THREE.MeshStandardMaterial;
  private readonly bldgRoofMat: THREE.MeshStandardMaterial;
  private readonly bldgWindowMat: THREE.MeshStandardMaterial;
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
  private readonly switchMarkerGeo: THREE.BoxGeometry;
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly crownGeo: THREE.ConeGeometry;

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
        color: 0x333c48,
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
    this.wireMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0x1e293b })
    );
    this.switchMat = this.sharedDisposer.track(
      new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    );
    this.poleMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.7, metalness: 0.3 })
    );
    this.bldgLod0Mat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05 })
    );
    this.bldgRoofMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.08 })
    );
    this.bldgWindowMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({
        color: 0x38495c,
        emissive: 0x1e293b,
        emissiveIntensity: 0.25,
        roughness: 0.35
      })
    );
    this.bldgLod1Mat = this.sharedDisposer.track(
      new THREE.MeshLambertMaterial({ color: 0xc2c8d1 })
    );
    this.trunkMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x5c4033, roughness: 0.92 })
    );
    this.crownMat = this.sharedDisposer.track(
      new THREE.MeshStandardMaterial({ color: 0x3f7d3b, roughness: 0.88 })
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
    this.switchMarkerGeo = this.sharedDisposer.track(new THREE.BoxGeometry(0.55, 0.32, 0.55));
    this.trunkGeo = this.sharedDisposer.track(new THREE.CylinderGeometry(0.14, 0.22, 1, 5));
    this.crownGeo = this.sharedDisposer.track(new THREE.ConeGeometry(1, 1, 6));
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
      const polePositions: Array<{ x: number; z: number }> = [];

      for (const r of bucket.roads) {
        const lx1 = toLocalX(r.x1);
        const lz1 = toLocalZ(r.z1);
        const lx2 = toLocalX(r.x2);
        const lz2 = toLocalZ(r.z2);
        appendQuadStrip(roadGeos, lx1, lz1, lx2, lz2, r.widthM, this.groundY + 0.015);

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
          // Опоры КС у края дороги (если нет явных опор в JSON)
          if (bucket.poles.length === 0) {
            const mx = (lx1 + lx2) * 0.5;
            const mz = (lz1 + lz2) * 0.5;
            polePositions.push({
              x: mx + rx * (r.widthM * 0.5 + 0.8),
              z: mz + rz * (r.widthM * 0.5 + 0.8)
            });
          }
        }
      }

      for (const jp of bucket.poles) {
        polePositions.push({ x: toLocalX(jp.x), z: toLocalZ(jp.z) });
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
        for (let i = 0; i < polePositions.length; i++) {
          const p = polePositions[i]!;
          this.scratchObj.position.set(p.x, this.groundY + 3.2, p.z);
          this.scratchObj.rotation.set(0, 0, 0);
          this.scratchObj.scale.set(1, 1, 1);
          this.scratchObj.updateMatrix();
          polesInst.setMatrixAt(i, this.scratchObj.matrix);
        }
        polesInst.instanceMatrix.needsUpdate = true;
        lod0Group.add(polesInst);
      }
    }

    // 2. Прямые провода КС от узла к узлу (пара ±wireSpacing/2) + маркеры стрелок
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

        appendWireCylinder(
          wireGeos,
          lx1 - rx * halfSp,
          wy,
          lz1 - rz * halfSp,
          lx2 - rx * halfSp,
          wy,
          lz2 - rz * halfSp,
          0.025,
          this.upVec,
          this.tmpDir,
          this.tmpQuat,
          this.tmpMat,
          this.tmpPos,
          this.tmpScale
        );
        appendWireCylinder(
          wireGeos,
          lx1 + rx * halfSp,
          wy,
          lz1 + rz * halfSp,
          lx2 + rx * halfSp,
          wy,
          lz2 + rz * halfSp,
          0.025,
          this.upVec,
          this.tmpDir,
          this.tmpQuat,
          this.tmpMat,
          this.tmpPos,
          this.tmpScale
        );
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

    // 3. Здания через InstancedMesh + LOD (LOD0 детальные с крышами/окнами, LOD1 простые коробки)
    if (bucket.buildings.length > 0) {
      const count = bucket.buildings.length;
      const bldgLod0 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgLod0Mat, count);
      const roofLod0 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgRoofMat, count);
      const winLod0 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgWindowMat, count);
      const bldgLod1 = new THREE.InstancedMesh(this.unitBoxGeo, this.bldgLod1Mat, count);
      bldgLod0.name = 'chunk-buildings-lod0';
      roofLod0.name = 'chunk-buildings-roofs-lod0';
      winLod0.name = 'chunk-buildings-windows-lod0';
      bldgLod1.name = 'chunk-buildings-lod1';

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

        // Сплошной оконный пояс (LOD0)
        this.scratchObj.position.set(lx, this.groundY + b.heightM * 0.52, lz);
        this.scratchObj.scale.set(b.widthM + 0.14, b.heightM * 0.72, b.depthM + 0.14);
        this.scratchObj.updateMatrix();
        winLod0.setMatrixAt(i, this.scratchObj.matrix);
      }

      bldgLod0.instanceMatrix.needsUpdate = true;
      if (bldgLod0.instanceColor) bldgLod0.instanceColor.needsUpdate = true;
      roofLod0.instanceMatrix.needsUpdate = true;
      if (roofLod0.instanceColor) roofLod0.instanceColor.needsUpdate = true;
      winLod0.instanceMatrix.needsUpdate = true;
      bldgLod1.instanceMatrix.needsUpdate = true;

      lod0Group.add(bldgLod0, roofLod0, winLod0);
      lod1Group.add(bldgLod1);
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
      }
      trunks.instanceMatrix.needsUpdate = true;
      crowns.instanceMatrix.needsUpdate = true;
      lod0Group.add(trunks, crowns);
    }

    // 5. Остановки (type: 'stop' | 'terminal')
    if (bucket.stops.length > 0) {
      const shelterGeos: THREE.BufferGeometry[] = [];
      const stopSignGeos: THREE.BufferGeometry[] = [];
      const termSignGeos: THREE.BufferGeometry[] = [];

      for (const st of bucket.stops) {
        const lx = toLocalX(st.x);
        const lz = toLocalZ(st.z);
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
