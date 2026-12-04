import * as THREE from 'three';
import type { StopsConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';

function createTextTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  disposer: RenderDisposer
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return disposer.track(tex);
}

interface InstanceSpec {
  readonly matrix: THREE.Matrix4;
}

function createInstancedBatch(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  specs: readonly InstanceSpec[],
  castShadow: boolean,
  receiveShadow: boolean
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, specs.length));
  mesh.name = name;
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  mesh.count = specs.length;
  for (let i = 0; i < specs.length; i++) {
    mesh.setMatrixAt(i, specs[i]!.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (specs.length > 0) {
    mesh.computeBoundingSphere();
  }
  return mesh;
}

/**
 * 3D-визуализация остановок строго по StopsConfig и groundY (платформа справа X > 0,
 * тянется назад +Z от знака; стоп-линия и надпись STOP у z=0 ориентир для переднего бампера).
 * Повторяющиеся элементы всех остановок объединены в InstancedMesh для снижения draw calls.
 */
export function createStopsMesh(
  stopsCfg: StopsConfig,
  groundY: number,
  disposer: RenderDisposer
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'stops-group';

  const platformMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.85 })
  );
  const curbMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
  const stopLineMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x22c55e }));
  const stopLineBorderMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xfacc15 }));
  const postMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.6, metalness: 0.4 })
  );
  const signMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x2563eb }));
  const signFaceTex = createTextTexture(
    256,
    256,
    (ctx, w, h) => {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 14;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(36, 36, w - 72, h - 72);
      ctx.fillStyle = '#1d4ed8';
      ctx.font = 'bold 140px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('T', w * 0.5, h * 0.54);
    },
    disposer
  );
  const signFaceMat = disposer.track(
    signFaceTex
      ? new THREE.MeshBasicMaterial({ map: signFaceTex })
      : new THREE.MeshBasicMaterial({ color: 0xeff6ff })
  );

  const roadStopTex = createTextTexture(
    512,
    256,
    (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#facc15';
      ctx.font = 'bold 165px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('STOP', w * 0.5, h * 0.52);
    },
    disposer
  );
  const roadStopMat = disposer.track(
    roadStopTex
      ? new THREE.MeshBasicMaterial({ map: roadStopTex, transparent: true })
      : new THREE.MeshBasicMaterial({ color: 0xfacc15 })
  );

  const unitPlatGeo = disposer.track(new THREE.BoxGeometry(2.2, 0.16, 1));
  const unitCurbGeo = disposer.track(new THREE.BoxGeometry(0.14, 0.17, 1));
  const postGeo = disposer.track(new THREE.CylinderGeometry(0.06, 0.06, 3.0, 8));
  const signGeo = disposer.track(new THREE.BoxGeometry(0.6, 0.7, 0.08));
  const signFaceGeo = disposer.track(new THREE.PlaneGeometry(0.54, 0.64));
  const lineGeo = disposer.track(new THREE.BoxGeometry(3.4, 0.025, 0.28));
  const lineBorderGeo = disposer.track(new THREE.BoxGeometry(3.4, 0.02, 0.44));
  const roadStopGeo = disposer.track(new THREE.PlaneGeometry(2.6, 1.3));
  const nameBoardGeo = disposer.track(new THREE.BoxGeometry(1.9, 0.42, 0.06));
  const nameFaceGeo = disposer.track(new THREE.PlaneGeometry(1.84, 0.36));

  const platSpecs: InstanceSpec[] = [];
  const curbSpecs: InstanceSpec[] = [];
  const stopBorderSpecs: InstanceSpec[] = [];
  const stopLineSpecs: InstanceSpec[] = [];
  const roadStopSpecs: InstanceSpec[] = [];
  const postSpecs: InstanceSpec[] = [];
  const signSpecs: InstanceSpec[] = [];
  const signFaceSpecs: InstanceSpec[] = [];
  const nameBoardSpecs: InstanceSpec[] = [];

  const stopWorld = new THREE.Matrix4();
  const stopQuat = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const xAxis = new THREE.Vector3(1, 0, 0);
  const localMat = new THREE.Matrix4();
  const localPos = new THREE.Vector3();
  const localQuat = new THREE.Quaternion();
  const localScale = new THREE.Vector3();
  const identityQuat = new THREE.Quaternion();
  const unitScale = new THREE.Vector3(1, 1, 1);
  const roadStopQuat = new THREE.Quaternion().setFromAxisAngle(xAxis, -Math.PI * 0.5);

  const pushSpec = (
    target: InstanceSpec[],
    lx: number,
    ly: number,
    lz: number,
    quat: THREE.Quaternion,
    sx = 1,
    sy = 1,
    sz = 1
  ): void => {
    localPos.set(lx, ly, lz);
    localScale.set(sx, sy, sz);
    localMat.compose(localPos, quat, localScale);
    target.push({ matrix: stopWorld.clone().multiply(localMat) });
  };

  for (const st of stopsCfg.stops) {
    const stopAnchor = new THREE.Group();
    stopAnchor.name = `stop-${st.id}`;
    stopAnchor.position.set(st.position.x, groundY, st.position.z);
    stopAnchor.rotation.y = st.forwardYawRad;
    group.add(stopAnchor);

    stopQuat.setFromAxisAngle(yAxis, st.forwardYawRad);
    stopWorld.compose(
      localPos.set(st.position.x, groundY, st.position.z),
      stopQuat,
      unitScale
    );

    // Платформа и кромка бордюра длиной lengthM
    pushSpec(platSpecs, 0.9, 0.08, st.lengthM * 0.5, identityQuat, 1, 1, st.lengthM);
    pushSpec(curbSpecs, -0.14, 0.085, st.lengthM * 0.5, identityQuat, 1, 1, st.lengthM);

    // Стоп-линия и надпись STOP на дороге
    pushSpec(stopBorderSpecs, -2.4, 0.012, 0, identityQuat);
    pushSpec(stopLineSpecs, -2.4, 0.018, 0, identityQuat);
    pushSpec(roadStopSpecs, -2.4, 0.02, 1.15, roadStopQuat);

    // Столб, знак остановки и основа таблички названия
    pushSpec(postSpecs, 0.2, 1.5, 0, identityQuat);
    pushSpec(signSpecs, 0.2, 2.75, 0, identityQuat);
    pushSpec(signFaceSpecs, 0.2, 2.75, 0.045, identityQuat);
    pushSpec(nameBoardSpecs, 0.9, 2.25, 0.25, identityQuat);

    // Индивидуальная табличка с названием остановки
    const nameTex = createTextTexture(
      512,
      128,
      (ctx, w, h) => {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 6;
        ctx.strokeRect(4, 4, w - 8, h - 8);
        ctx.fillStyle = '#f8fafc';
        ctx.font = 'bold 44px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(st.name, w * 0.5, h * 0.52);
      },
      disposer
    );
    const nameFaceMat = disposer.track(
      nameTex
        ? new THREE.MeshBasicMaterial({ map: nameTex })
        : new THREE.MeshBasicMaterial({ color: 0x0f172a })
    );
    const nameFace = new THREE.Mesh(nameFaceGeo, nameFaceMat);
    nameFace.position.set(0.9, 2.25, 0.285);
    stopAnchor.add(nameFace);
  }

  localQuat.identity();
  if (stopsCfg.stops.length > 0) {
    group.add(
      createInstancedBatch('stops-platforms', unitPlatGeo, platformMat, platSpecs, true, true),
      createInstancedBatch('stops-curbs', unitCurbGeo, curbMat, curbSpecs, false, false),
      createInstancedBatch(
        'stops-stop-borders',
        lineBorderGeo,
        stopLineBorderMat,
        stopBorderSpecs,
        false,
        false
      ),
      createInstancedBatch('stops-stop-lines', lineGeo, stopLineMat, stopLineSpecs, false, false),
      createInstancedBatch('stops-road-stop-labels', roadStopGeo, roadStopMat, roadStopSpecs, false, false),
      createInstancedBatch('stops-posts', postGeo, postMat, postSpecs, true, false),
      createInstancedBatch('stops-signs', signGeo, signMat, signSpecs, true, false),
      createInstancedBatch('stops-sign-faces', signFaceGeo, signFaceMat, signFaceSpecs, false, false),
      createInstancedBatch('stops-name-boards', nameBoardGeo, postMat, nameBoardSpecs, false, false)
    );
  }

  return group;
}
