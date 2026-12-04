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

/**
 * 3D-визуализация остановок строго по StopsConfig и groundY (платформа справа X > 0,
 * тянется назад +Z от знака; стоп-линия и надпись STOP у z=0 ориентир для переднего бампера).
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

  const postGeo = disposer.track(new THREE.CylinderGeometry(0.06, 0.06, 3.0, 8));
  const signGeo = disposer.track(new THREE.BoxGeometry(0.6, 0.7, 0.08));
  const signFaceGeo = disposer.track(new THREE.PlaneGeometry(0.54, 0.64));
  const lineGeo = disposer.track(new THREE.BoxGeometry(3.4, 0.025, 0.28));
  const lineBorderGeo = disposer.track(new THREE.BoxGeometry(3.4, 0.02, 0.44));
  const roadStopGeo = disposer.track(new THREE.PlaneGeometry(2.6, 1.3));
  const nameBoardGeo = disposer.track(new THREE.BoxGeometry(1.9, 0.42, 0.06));
  const nameFaceGeo = disposer.track(new THREE.PlaneGeometry(1.84, 0.36));

  for (const st of stopsCfg.stops) {
    const stopGroup = new THREE.Group();
    stopGroup.name = `stop-${st.id}`;
    stopGroup.position.set(st.position.x, groundY, st.position.z);
    stopGroup.rotation.y = st.forwardYawRad;

    // Платформа длиной lengthM тянется назад (+Z_local) от знака остановки вдоль правого борта.
    const platGeo = disposer.track(new THREE.BoxGeometry(2.2, 0.16, st.lengthM));
    const platform = new THREE.Mesh(platGeo, platformMat);
    platform.position.set(0.9, 0.08, st.lengthM * 0.5);
    platform.receiveShadow = true;
    platform.castShadow = true;
    stopGroup.add(platform);

    // Жёлтая кромка бордюра вдоль платформы
    const curbGeo = disposer.track(new THREE.BoxGeometry(0.14, 0.17, st.lengthM));
    const curb = new THREE.Mesh(curbGeo, curbMat);
    curb.position.set(-0.14, 0.085, st.lengthM * 0.5);
    stopGroup.add(curb);

    // Жирная зелёно-жёлтая стоп-линия на z = 0 (ориентир для переднего бампера)
    const stopBorder = new THREE.Mesh(lineBorderGeo, stopLineBorderMat);
    stopBorder.position.set(-2.4, 0.012, 0);
    const stopLine = new THREE.Mesh(lineGeo, stopLineMat);
    stopLine.position.set(-2.4, 0.018, 0);
    stopGroup.add(stopBorder, stopLine);

    // Крупная надпись "STOP" на дороге перед стоп-линией (+Z от знака)
    const roadStop = new THREE.Mesh(roadStopGeo, roadStopMat);
    roadStop.rotation.x = -Math.PI * 0.5;
    roadStop.position.set(-2.4, 0.02, 1.15);
    stopGroup.add(roadStop);

    // Знак остановки (лицевая сторона смотрит в +Z навстречу подъезжающему водителю)
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(0.2, 1.5, 0);
    post.castShadow = true;
    const sign = new THREE.Mesh(signGeo, signMat);
    sign.position.set(0.2, 2.75, 0);
    sign.castShadow = true;
    const signFace = new THREE.Mesh(signFaceGeo, signFaceMat);
    signFace.position.set(0.2, 2.75, 0.045);
    stopGroup.add(post, sign, signFace);

    // Табличка с названием остановки над началом платформы (лицом в +Z)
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
    const nameBoard = new THREE.Mesh(nameBoardGeo, postMat);
    nameBoard.position.set(0.9, 2.25, 0.25);
    nameBoard.castShadow = true;
    const nameFace = new THREE.Mesh(nameFaceGeo, nameFaceMat);
    nameFace.position.set(0.9, 2.25, 0.285);
    stopGroup.add(nameBoard, nameFace);

    group.add(stopGroup);
  }

  return group;
}
