import * as THREE from 'three';
import type { CatenaryConfig } from '@config/index';
import type { Side, SwitchSnapshot, Vec3 } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

export interface CatenaryVisual {
  readonly group: THREE.Group;
  updateSwitches(switches: readonly SwitchSnapshot[]): void;
  setShadowsEnabled(enabled: boolean): void;
}

class ZigzagWireCurve extends THREE.Curve<THREE.Vector3> {
  private readonly sx: number;
  private readonly sy: number;
  private readonly sz: number;
  private readonly ux: number;
  private readonly uy: number;
  private readonly uz: number;
  private readonly rightX: number;
  private readonly rightZ: number;
  private readonly segLen: number;
  private readonly lateralShift: number;
  private readonly zigAmp: number;
  private readonly twoPiOverP: number;

  public constructor(
    sx: number,
    sy: number,
    sz: number,
    ux: number,
    uy: number,
    uz: number,
    rightX: number,
    rightZ: number,
    segLen: number,
    lateralShift: number,
    zigAmp: number,
    zigPer: number
  ) {
    super();
    this.sx = sx;
    this.sy = sy;
    this.sz = sz;
    this.ux = ux;
    this.uy = uy;
    this.uz = uz;
    this.rightX = rightX;
    this.rightZ = rightZ;
    this.segLen = segLen;
    this.lateralShift = lateralShift;
    this.zigAmp = zigAmp;
    this.twoPiOverP = zigPer > 0 ? (Math.PI * 2) / zigPer : 0;
  }

  public override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const s = t * this.segLen;
    const shift = this.lateralShift + this.zigAmp * Math.sin(this.twoPiOverP * s);
    return optionalTarget.set(
      this.sx + this.ux * s + this.rightX * shift,
      this.sy + this.uy * s,
      this.sz + this.uz * s + this.rightZ * shift
    );
  }
}

function createRibbonShadowGeometry(
  curve: THREE.Curve<THREE.Vector3>,
  segments: number,
  halfWidth: number,
  groundY: number,
  sunSlopeX: number,
  sunSlopeZ: number
): THREE.BufferGeometry {
  const count = segments + 1;
  const positions = new Float32Array(count * 2 * 3);
  const indices: number[] = [];
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const shadowY = groundY + 0.012;

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPoint(t, pt);
    curve.getTangent(t, tan);

    const h = Math.max(0, pt.y - groundY);
    const sx = pt.x - sunSlopeX * h;
    const sz = pt.z - sunSlopeZ * h;

    const th = Math.hypot(tan.x, tan.z) || 1;
    const rx = (-tan.z / th) * halfWidth;
    const rz = (tan.x / th) * halfWidth;

    const base = i * 6;
    positions[base] = sx - rx;
    positions[base + 1] = shadowY;
    positions[base + 2] = sz - rz;
    positions[base + 3] = sx + rx;
    positions[base + 4] = shadowY;
    positions[base + 5] = sz + rz;

    if (i < segments) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

function addStraightWirePair(
  group: THREE.Group,
  shadowGroup: THREE.Group,
  idPrefix: string,
  start: Vec3,
  end: Vec3,
  wireSpacingM: number,
  allowedSides: readonly Side[],
  leftWireMat: THREE.Material,
  rightWireMat: THREE.Material,
  wireShadowMat: THREE.Material,
  groundY: number,
  sunSlopeX: number,
  sunSlopeZ: number,
  disposer: RenderDisposer,
  up: THREE.Vector3
): void {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const segLen = Math.hypot(dx, dy, dz);
  if (segLen < 0.05) return;

  const ux = dx / segLen;
  const uy = dy / segLen;
  const uz = dz / segLen;
  const horizLen = Math.hypot(ux, uz);
  if (horizLen < 1e-4) return;

  const rightX = -uz / horizLen;
  const rightZ = ux / horizLen;
  const halfSpacing = wireSpacingM * 0.5;

  const dir = new THREE.Vector3(ux, uy, uz);
  const wireGeo = disposer.track(new THREE.CylinderGeometry(0.025, 0.025, segLen, 6));
  const wireQuat = new THREE.Quaternion().setFromUnitVectors(up, dir);

  const midX = (start.x + end.x) * 0.5;
  const midY = (start.y + end.y) * 0.5;
  const midZ = (start.z + end.z) * 0.5;

  const horizSegLen = Math.hypot(dx, dz);
  const shadowGeo = disposer.track(new THREE.PlaneGeometry(0.06, horizSegLen));
  shadowGeo.rotateX(-Math.PI * 0.5);
  const shadowYaw = Math.atan2(-dx, -dz);
  const shadowOffsetX = -sunSlopeX * Math.max(0, midY - groundY);
  const shadowOffsetZ = -sunSlopeZ * Math.max(0, midY - groundY);

  if (allowedSides.includes('left')) {
    const lx = midX - rightX * halfSpacing;
    const lz = midZ - rightZ * halfSpacing;
    const leftWire = new THREE.Mesh(wireGeo, leftWireMat);
    leftWire.name = `wire-${idPrefix}-left`;
    leftWire.position.set(lx, midY, lz);
    leftWire.quaternion.copy(wireQuat);
    group.add(leftWire);

    const leftShadow = new THREE.Mesh(shadowGeo, wireShadowMat);
    leftShadow.position.set(lx + shadowOffsetX, groundY + 0.012, lz + shadowOffsetZ);
    leftShadow.rotation.y = shadowYaw;
    shadowGroup.add(leftShadow);
  }

  if (allowedSides.includes('right')) {
    const rx = midX + rightX * halfSpacing;
    const rz = midZ + rightZ * halfSpacing;
    const rightWire = new THREE.Mesh(wireGeo, rightWireMat);
    rightWire.name = `wire-${idPrefix}-right`;
    rightWire.position.set(rx, midY, rz);
    rightWire.quaternion.copy(wireQuat);
    group.add(rightWire);

    const rightShadow = new THREE.Mesh(shadowGeo, wireShadowMat);
    rightShadow.position.set(rx + shadowOffsetX, groundY + 0.012, rz + shadowOffsetZ);
    rightShadow.rotation.y = shadowYaw;
    shadowGroup.add(rightShadow);
  }
}

const COLOR_NEUTRAL = 0xfacc15;
const COLOR_RIGHT = 0xf97316;
const COLOR_LEFT = 0x38bdf8;

/**
 * 3D-визуализация контактной сети по CatenaryConfig (без хардкодов высот).
 * Строит прямые/зигзагообразные провода, опоры с консолями, стрелки и дешёвые проекционные тени проводов на земле.
 */
export function createCatenaryMesh(
  catenaryCfg: CatenaryConfig,
  disposer: RenderDisposer,
  groundY = 0,
  sunDirection: Vec3 = { x: 24, y: 38, z: 18 }
): CatenaryVisual {
  const group = new THREE.Group();
  group.name = 'catenary-group';

  const shadowGroup = new THREE.Group();
  shadowGroup.name = 'catenary-wire-shadows';
  group.add(shadowGroup);

  const safeSunY = Math.max(0.5, sunDirection.y);
  const sunSlopeX = sunDirection.x / safeSunY;
  const sunSlopeZ = sunDirection.z / safeSunY;

  const leftWireMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
  const rightWireMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xfb923c }));
  const wireShadowMat = disposer.track(
    new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
  );
  const mastMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.7, metalness: 0.3 })
  );

  const up = new THREE.Vector3(0, 1, 0);
  const defaultAmp = catenaryCfg.zigzagAmplitudeM ?? 0;
  const defaultPer = catenaryCfg.zigzagPeriodM ?? 0;

  for (const seg of catenaryCfg.segments) {
    const dx = seg.end.x - seg.start.x;
    const dy = seg.end.y - seg.start.y;
    const dz = seg.end.z - seg.start.z;
    const segLen = Math.hypot(dx, dy, dz);
    if (segLen < 0.1) continue;

    const ux = dx / segLen;
    const uy = dy / segLen;
    const uz = dz / segLen;
    const horizLen = Math.hypot(ux, uz);
    if (horizLen < 1e-4) continue;

    const rightX = -uz / horizLen;
    const rightZ = ux / horizLen;
    const halfSpacing = seg.wireSpacingM * 0.5;
    const zigAmp = seg.zigzagAmplitudeM ?? defaultAmp;
    const zigPer = seg.zigzagPeriodM ?? defaultPer;

    if (zigAmp <= 0 || zigPer <= 0) {
      addStraightWirePair(
        group,
        shadowGroup,
        seg.id,
        seg.start,
        seg.end,
        seg.wireSpacingM,
        ['left', 'right'],
        leftWireMat,
        rightWireMat,
        wireShadowMat,
        groundY,
        sunSlopeX,
        sunSlopeZ,
        disposer,
        up
      );
    } else {
      const tubularSegments = Math.max(16, Math.ceil(segLen));
      const leftCurve = new ZigzagWireCurve(
        seg.start.x,
        seg.start.y,
        seg.start.z,
        ux,
        uy,
        uz,
        rightX,
        rightZ,
        segLen,
        -halfSpacing,
        zigAmp,
        zigPer
      );
      const rightCurve = new ZigzagWireCurve(
        seg.start.x,
        seg.start.y,
        seg.start.z,
        ux,
        uy,
        uz,
        rightX,
        rightZ,
        segLen,
        +halfSpacing,
        zigAmp,
        zigPer
      );

      const leftGeo = disposer.track(new THREE.TubeGeometry(leftCurve, tubularSegments, 0.025, 5, false));
      const rightGeo = disposer.track(new THREE.TubeGeometry(rightCurve, tubularSegments, 0.025, 5, false));

      const leftWire = new THREE.Mesh(leftGeo, leftWireMat);
      leftWire.name = `wire-${seg.id}-left`;
      const rightWire = new THREE.Mesh(rightGeo, rightWireMat);
      rightWire.name = `wire-${seg.id}-right`;

      group.add(leftWire, rightWire);

      const leftShadowGeo = disposer.track(
        createRibbonShadowGeometry(leftCurve, tubularSegments, 0.03, groundY, sunSlopeX, sunSlopeZ)
      );
      const rightShadowGeo = disposer.track(
        createRibbonShadowGeometry(rightCurve, tubularSegments, 0.03, groundY, sunSlopeX, sunSlopeZ)
      );
      shadowGroup.add(
        new THREE.Mesh(leftShadowGeo, wireShadowMat),
        new THREE.Mesh(rightShadowGeo, wireShadowMat)
      );
    }

    const mastInterval = zigAmp > 0 && zigPer > 0 ? 15 : 30;
    const mastHeight = seg.start.y + 0.8;
    const mastGeo = disposer.track(new THREE.CylinderGeometry(0.11, 0.14, mastHeight, 8));
    const twoPiOverP = zigPer > 0 ? (Math.PI * 2) / zigPer : 0;

    const numMasts = Math.floor(segLen / mastInterval);
    const armYaw = Math.atan2(-rightZ, rightX);
    for (let m = 0; m <= numMasts; m++) {
      const dist = m * mastInterval;
      const px = seg.start.x + ux * dist + rightX * 3.8;
      const pz = seg.start.z + uz * dist + rightZ * 3.8;

      const mast = new THREE.Mesh(mastGeo, mastMat);
      mast.position.set(px, mastHeight * 0.5, pz);
      mast.castShadow = true;
      group.add(mast);

      const zigShift = zigAmp > 0 && zigPer > 0 ? zigAmp * Math.sin(twoPiOverP * dist) : 0;
      const innerEdge = zigShift - halfSpacing - 0.15;
      const armLen = 3.8 - innerEdge;
      const armGeo = disposer.track(new THREE.BoxGeometry(armLen, 0.08, 0.08));
      const armCenterRight = (3.8 + innerEdge) * 0.5;

      const arm = new THREE.Mesh(armGeo, mastMat);
      arm.rotation.y = armYaw;
      arm.position.set(
        seg.start.x + ux * dist + rightX * armCenterRight,
        seg.start.y + 0.25,
        seg.start.z + uz * dist + rightZ * armCenterRight
      );
      arm.castShadow = true;
      group.add(arm);
    }
  }

  // Стрелочные переводы: вход, основная ветка, ответвление + маркер splitNode.
  const markerGeo = disposer.track(new THREE.BoxGeometry(0.45, 0.28, 0.45));
  const markerEntries: Array<{ id: string; mat: THREE.MeshBasicMaterial }> = [];

  for (const sw of catenaryCfg.switches) {
    const branchSides = sw.branchSides ?? ['left', 'right'];
    addStraightWirePair(
      group,
      shadowGroup,
      `${sw.id}-input`,
      sw.inputNode,
      sw.splitNode,
      sw.wireSpacingM,
      ['left', 'right'],
      leftWireMat,
      rightWireMat,
      wireShadowMat,
      groundY,
      sunSlopeX,
      sunSlopeZ,
      disposer,
      up
    );
    addStraightWirePair(
      group,
      shadowGroup,
      `${sw.id}-main`,
      sw.splitNode,
      sw.mainBranchEnd,
      sw.wireSpacingM,
      ['left', 'right'],
      leftWireMat,
      rightWireMat,
      wireShadowMat,
      groundY,
      sunSlopeX,
      sunSlopeZ,
      disposer,
      up
    );
    addStraightWirePair(
      group,
      shadowGroup,
      `${sw.id}-branch`,
      sw.splitNode,
      sw.branchEnd,
      sw.wireSpacingM,
      branchSides,
      leftWireMat,
      rightWireMat,
      wireShadowMat,
      groundY,
      sunSlopeX,
      sunSlopeZ,
      disposer,
      up
    );

    const markerMat = disposer.track(new THREE.MeshBasicMaterial({ color: COLOR_NEUTRAL }));
    const marker = new THREE.Mesh(markerGeo, markerMat);
    marker.name = `switch-marker-${sw.id}`;
    marker.position.set(sw.splitNode.x, sw.splitNode.y + 0.26, sw.splitNode.z);
    group.add(marker);
    markerEntries.push({ id: sw.id, mat: markerMat });
  }

  return {
    group,
    setShadowsEnabled(enabled: boolean): void {
      shadowGroup.visible = enabled;
    },
    updateSwitches(switches: readonly SwitchSnapshot[]): void {
      for (let i = 0; i < markerEntries.length; i++) {
        const entry = markerEntries[i]!;
        let matched: SwitchSnapshot | undefined;
        for (let j = 0; j < switches.length; j++) {
          if (switches[j]!.id === entry.id) {
            matched = switches[j];
            break;
          }
        }
        if (!matched) continue;

        if (matched.previewDirection === 'right') {
          entry.mat.color.setHex(COLOR_RIGHT);
        } else if (matched.previewDirection === 'left') {
          entry.mat.color.setHex(COLOR_LEFT);
        } else {
          entry.mat.color.setHex(COLOR_NEUTRAL);
        }
      }
    }
  };
}
