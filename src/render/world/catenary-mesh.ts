import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CatenaryConfig } from '@config/index';
import type { Side, SwitchSnapshot, Vec3 } from '@shared/index';
import type { RenderDisposer } from '../memory/disposer';

export interface CatenaryVisual {
  readonly group: THREE.Group;
  updateSwitches(switches: readonly SwitchSnapshot[]): void;
  setShadowsEnabled(enabled: boolean): void;
  /**
   * Пересчитать смещение опор КС к бордюру: offset = ширина/2 + 1.0 м.
   * widthAt(x, z) — ширина проезжейной части (RoadWidthIndex: core-коридоры +
   * тайлы). Вызывается при старте и по мере загрузки тайлов.
   */
  refreshMasts(widthAt: (x: number, z: number) => number): void;
  /** Ночь0..1: светильники на опорах КС (эмиссия) — синхронно с фонарями улиц. */
  setNightFactor(night: number): void;
}

/** Дефолтная ширина полотна, пока нет данных (м). */
const DEFAULT_ROAD_WIDTH_M = 7;
/** Опора стоит на 1 м за краем проезжейной части — на бордюре/тротуаре. */
const MAST_ROAD_OFFSET_M = 1.0;

/** Якорь опоры: точка на оси сегмента + данные для расчёта смещения. */
interface MastAnchor {
  readonly axisX: number;
  readonly axisZ: number;
  readonly axisY: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly dist: number;
  readonly mastHeight: number;
  readonly armYaw: number;
  readonly halfSpacing: number;
  readonly zigAmp: number;
  readonly zigPer: number;
}

interface WireInstanceTransform {
  readonly startX: number;
  readonly startY: number;
  readonly startZ: number;
  readonly endX: number;
  readonly endY: number;
  readonly endZ: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly quat: THREE.Quaternion;
  readonly len: number;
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
  const nonIdx = geo.toNonIndexed();
  geo.dispose();
  return nonIdx;
}

function createStraightShadowRibbonGeometry(
  x: number,
  z: number,
  horizSegLen: number,
  shadowYaw: number,
  groundY: number
): THREE.BufferGeometry {
  const plane = new THREE.PlaneGeometry(0.06, horizSegLen);
  plane.rotateX(-Math.PI * 0.5);
  plane.rotateY(shadowYaw);
  plane.translate(x, groundY + 0.012, z);
  const nonIdx = plane.toNonIndexed();
  plane.dispose();
  nonIdx.deleteAttribute('normal');
  nonIdx.deleteAttribute('uv');
  return nonIdx;
}

function addIndividualStraightWirePair(
  group: THREE.Group,
  shadowGeometries: THREE.BufferGeometry[],
  idPrefix: string,
  start: Vec3,
  end: Vec3,
  wireSpacingM: number,
  allowedSides: readonly Side[],
  leftWireMat: THREE.Material,
  rightWireMat: THREE.Material,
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

    shadowGeometries.push(
      createStraightShadowRibbonGeometry(
        lx + shadowOffsetX,
        lz + shadowOffsetZ,
        horizSegLen,
        shadowYaw,
        groundY
      )
    );
  }

  if (allowedSides.includes('right')) {
    const rx = midX + rightX * halfSpacing;
    const rz = midZ + rightZ * halfSpacing;
    const rightWire = new THREE.Mesh(wireGeo, rightWireMat);
    rightWire.name = `wire-${idPrefix}-right`;
    rightWire.position.set(rx, midY, rz);
    rightWire.quaternion.copy(wireQuat);
    group.add(rightWire);

    shadowGeometries.push(
      createStraightShadowRibbonGeometry(
        rx + shadowOffsetX,
        rz + shadowOffsetZ,
        horizSegLen,
        shadowYaw,
        groundY
      )
    );
  }
}

function collectStraightWirePair(
  leftWires: WireInstanceTransform[],
  rightWires: WireInstanceTransform[],
  shadowGeometries: THREE.BufferGeometry[],
  start: Vec3,
  end: Vec3,
  wireSpacingM: number,
  allowedSides: readonly Side[],
  groundY: number,
  sunSlopeX: number,
  sunSlopeZ: number,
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
  const wireQuat = new THREE.Quaternion().setFromUnitVectors(up, dir);

  const midX = (start.x + end.x) * 0.5;
  const midY = (start.y + end.y) * 0.5;
  const midZ = (start.z + end.z) * 0.5;

  const horizSegLen = Math.hypot(dx, dz);
  const shadowYaw = Math.atan2(-dx, -dz);
  const shadowOffsetX = -sunSlopeX * Math.max(0, midY - groundY);
  const shadowOffsetZ = -sunSlopeZ * Math.max(0, midY - groundY);

  if (allowedSides.includes('left')) {
    const sx = start.x - rightX * halfSpacing;
    const sz = start.z - rightZ * halfSpacing;
    const ex = end.x - rightX * halfSpacing;
    const ez = end.z - rightZ * halfSpacing;
    const lx = midX - rightX * halfSpacing;
    const lz = midZ - rightZ * halfSpacing;
    leftWires.push({
      startX: sx,
      startY: start.y,
      startZ: sz,
      endX: ex,
      endY: end.y,
      endZ: ez,
      x: lx,
      y: midY,
      z: lz,
      quat: wireQuat,
      len: segLen
    });

    shadowGeometries.push(
      createStraightShadowRibbonGeometry(
        lx + shadowOffsetX,
        lz + shadowOffsetZ,
        horizSegLen,
        shadowYaw,
        groundY
      )
    );
  }

  if (allowedSides.includes('right')) {
    const sx = start.x + rightX * halfSpacing;
    const sz = start.z + rightZ * halfSpacing;
    const ex = end.x + rightX * halfSpacing;
    const ez = end.z + rightZ * halfSpacing;
    const rx = midX + rightX * halfSpacing;
    const rz = midZ + rightZ * halfSpacing;
    rightWires.push({
      startX: sx,
      startY: start.y,
      startZ: sz,
      endX: ex,
      endY: end.y,
      endZ: ez,
      x: rx,
      y: midY,
      z: rz,
      quat: wireQuat,
      len: segLen
    });

    shadowGeometries.push(
      createStraightShadowRibbonGeometry(
        rx + shadowOffsetX,
        rz + shadowOffsetZ,
        horizSegLen,
        shadowYaw,
        groundY
      )
    );
  }
}

const COLOR_NEUTRAL = 0xfacc15;
const COLOR_RIGHT = 0xf97316;
const COLOR_LEFT = 0x38bdf8;

/**
 * 3D-визуализация контактной сети по CatenaryConfig (без хардкодов высот).
 * Строит провода, опоры с консолями (батчед через InstancedMesh), стрелки и объединённые
 * проекционные тени проводов. Для городской сети (>20 сегментов) все прямые провода и
 * маркеры стрелок также батчатся через InstancedMesh (всего ~6 draw calls на весь город).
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

  const leftWireTransforms: WireInstanceTransform[] = [];
  const rightWireTransforms: WireInstanceTransform[] = [];
  const shadowGeometries: THREE.BufferGeometry[] = [];
  const mastTransforms: Array<{ x: number; y: number; z: number; height: number }> = [];
  /** Светильники на опорах (Блок3): головка luminaires чуть в сторону проезжей. */
  const lampTransforms: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  const armTransforms: Array<{ x: number; y: number; z: number; yaw: number; length: number }> = [];
  const mastAnchors: MastAnchor[] = [];
  const isCityScale = catenaryCfg.segments.length > 20;

  const hasNearbyMast = (x: number, z: number): boolean => {
    if (!isCityScale) return false;
    for (let i = mastTransforms.length - 1; i >= 0; i--) {
      const m = mastTransforms[i]!;
      const dx = m.x - x;
      const dz = m.z - z;
      if (dx * dx + dz * dz < 144) return true;
    }
    return false;
  };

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
      if (isCityScale) {
        collectStraightWirePair(
          leftWireTransforms,
          rightWireTransforms,
          shadowGeometries,
          seg.start,
          seg.end,
          seg.wireSpacingM,
          ['left', 'right'],
          groundY,
          sunSlopeX,
          sunSlopeZ,
          up
        );
      } else {
        addIndividualStraightWirePair(
          group,
          shadowGeometries,
          seg.id,
          seg.start,
          seg.end,
          seg.wireSpacingM,
          ['left', 'right'],
          leftWireMat,
          rightWireMat,
          groundY,
          sunSlopeX,
          sunSlopeZ,
          disposer,
          up
        );
      }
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

      shadowGeometries.push(
        createRibbonShadowGeometry(leftCurve, tubularSegments, 0.03, groundY, sunSlopeX, sunSlopeZ),
        createRibbonShadowGeometry(rightCurve, tubularSegments, 0.03, groundY, sunSlopeX, sunSlopeZ)
      );
    }

    if (isCityScale && segLen < 12) continue;

    const mastInterval = zigAmp > 0 && zigPer > 0 ? 15 : 30;
    const mastHeight = seg.start.y + 0.8;

    const numMasts = Math.floor(segLen / mastInterval);
    const armYaw = Math.atan2(-rightZ, rightX);
    for (let m = 0; m <= numMasts; m++) {
      const dist = m * mastInterval;
      // Якорь: позиция опоры считается позже по индексу ширины дороги —
      // смещение к бордюру (ш/2 + 1.0 м), а не фиксированные 3.8 м.
      mastAnchors.push({
        axisX: seg.start.x + ux * dist,
        axisZ: seg.start.z + uz * dist,
        axisY: seg.start.y,
        rightX,
        rightZ,
        dist,
        mastHeight,
        armYaw,
        halfSpacing,
        zigAmp,
        zigPer
      });
    }
  }

  // Опоры/кронштейны: смещение от оси = ширина полотна/2 + 1.0 м (бордюр).
  const placeMasts = (widthAt: (x: number, z: number) => number): void => {
    mastTransforms.length = 0;
    armTransforms.length = 0;
    lampTransforms.length = 0;
    for (const a of mastAnchors) {
      const offset = widthAt(a.axisX, a.axisZ) * 0.5 + MAST_ROAD_OFFSET_M;
      const px = a.axisX + a.rightX * offset;
      const pz = a.axisZ + a.rightZ * offset;
      if (hasNearbyMast(px, pz)) continue;

      mastTransforms.push({ x: px, y: a.mastHeight * 0.5, z: pz, height: a.mastHeight });
      // Светильник: головка у верха опоры, подана в сторону проезжей части
      // (mast стоит на rightX-смещении от оси → дорога в сторону −right).
      lampTransforms.push({
        x: px - a.rightX * 0.62,
        y: a.mastHeight - 0.28,
        z: pz - a.rightZ * 0.62,
        yaw: a.armYaw
      });

      const twoPiOverP = a.zigPer > 0 ? (Math.PI * 2) / a.zigPer : 0;
      const zigShift =
        a.zigAmp > 0 && a.zigPer > 0 ? a.zigAmp * Math.sin(twoPiOverP * a.dist) : 0;
      const innerEdge = zigShift - a.halfSpacing - 0.15;
      const armLen = offset - innerEdge;
      const armCenterRight = (offset + innerEdge) * 0.5;
      armTransforms.push({
        x: a.axisX + a.rightX * armCenterRight,
        y: a.axisY + 0.25,
        z: a.axisZ + a.rightZ * armCenterRight,
        yaw: a.armYaw,
        length: armLen
      });
    }
  };
  placeMasts(() => DEFAULT_ROAD_WIDTH_M);

  const markerIndexById = new Map<string, number>();
  const markerEntries: Array<{ id: string; mat: THREE.MeshBasicMaterial }> = [];
  const smallMarkerGeo = isCityScale ? null : disposer.track(new THREE.BoxGeometry(0.45, 0.28, 0.45));

  for (let i = 0; i < catenaryCfg.switches.length; i++) {
    const sw = catenaryCfg.switches[i]!;
    const branchSides = sw.branchSides ?? ['left', 'right'];
    if (isCityScale) {
      collectStraightWirePair(
        leftWireTransforms,
        rightWireTransforms,
        shadowGeometries,
        sw.inputNode,
        sw.splitNode,
        sw.wireSpacingM,
        ['left', 'right'],
        groundY,
        sunSlopeX,
        sunSlopeZ,
        up
      );
      collectStraightWirePair(
        leftWireTransforms,
        rightWireTransforms,
        shadowGeometries,
        sw.splitNode,
        sw.mainBranchEnd,
        sw.wireSpacingM,
        ['left', 'right'],
        groundY,
        sunSlopeX,
        sunSlopeZ,
        up
      );
      collectStraightWirePair(
        leftWireTransforms,
        rightWireTransforms,
        shadowGeometries,
        sw.splitNode,
        sw.branchEnd,
        sw.wireSpacingM,
        branchSides,
        groundY,
        sunSlopeX,
        sunSlopeZ,
        up
      );
      markerIndexById.set(sw.id, i);
    } else {
      addIndividualStraightWirePair(
        group,
        shadowGeometries,
        `${sw.id}-input`,
        sw.inputNode,
        sw.splitNode,
        sw.wireSpacingM,
        ['left', 'right'],
        leftWireMat,
        rightWireMat,
        groundY,
        sunSlopeX,
        sunSlopeZ,
        disposer,
        up
      );
      addIndividualStraightWirePair(
        group,
        shadowGeometries,
        `${sw.id}-main`,
        sw.splitNode,
        sw.mainBranchEnd,
        sw.wireSpacingM,
        ['left', 'right'],
        leftWireMat,
        rightWireMat,
        groundY,
        sunSlopeX,
        sunSlopeZ,
        disposer,
        up
      );
      addIndividualStraightWirePair(
        group,
        shadowGeometries,
        `${sw.id}-branch`,
        sw.splitNode,
        sw.branchEnd,
        sw.wireSpacingM,
        branchSides,
        leftWireMat,
        rightWireMat,
        groundY,
        sunSlopeX,
        sunSlopeZ,
        disposer,
        up
      );
      const markerMat = disposer.track(new THREE.MeshBasicMaterial({ color: COLOR_NEUTRAL }));
      const marker = new THREE.Mesh(smallMarkerGeo!, markerMat);
      marker.name = `switch-marker-${sw.id}`;
      marker.position.set(sw.splitNode.x, sw.splitNode.y + 0.26, sw.splitNode.z);
      group.add(marker);
      markerEntries.push({ id: sw.id, mat: markerMat });
    }
  }

  const instMatrix = new THREE.Matrix4();
  const instPos = new THREE.Vector3();
  const instQuat = new THREE.Quaternion();
  const instScale = new THREE.Vector3();

  /**
   * Городские провода: прямые цилиндры по сегментам конфига — ТОЧНО как в физике
   * (StraightWireModel рисует те же start→end). Раньше здесь был CatmullRom-сплайн
   * по склеенным цепочкам: на изгибах визуальный провод отклонялся от прямой
   * физики, и штанги (привязанные к физическому проводу) «уезжали» от нарисованного.
   */
  const buildStraightWires = (
    name: string,
    items: readonly WireInstanceTransform[],
    mat: THREE.Material
  ): void => {
    if (items.length === 0) return;

    const partGeos: THREE.BufferGeometry[] = [];
    const tmpMat = new THREE.Matrix4();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();
    const dirVec = new THREE.Vector3();
    // Единичный цилиндр (ось y) клонируется и растягивается на длину сегмента;
    // +0.08 м на стыках, чтобы не мелькали щели между соприкасающимися концами.
    const unitCylinder = new THREE.CylinderGeometry(0.026, 0.026, 1, 6, 1, true);

    for (const item of items) {
      const dx = item.endX - item.startX;
      const dy = item.endY - item.startY;
      const dz = item.endZ - item.startZ;
      const len = Math.hypot(dx, dy, dz);
      if (len < 0.05) continue;
      dirVec.set(dx / len, dy / len, dz / len);
      tmpQuat.setFromUnitVectors(up, dirVec);
      tmpPos.set(
        (item.startX + item.endX) * 0.5,
        (item.startY + item.endY) * 0.5,
        (item.startZ + item.endZ) * 0.5
      );
      tmpScale.set(1, len + 0.08, 1);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      const cyl = unitCylinder.clone();
      cyl.applyMatrix4(tmpMat);
      const nonIdx = cyl.index ? cyl.toNonIndexed() : cyl;
      if (nonIdx !== cyl) cyl.dispose();
      nonIdx.deleteAttribute('uv');
      partGeos.push(nonIdx);
    }
    unitCylinder.dispose();

    if (partGeos.length === 0) return;
    const merged = mergeGeometries(partGeos, false);
    for (const g of partGeos) g.dispose();
    if (!merged) return;

    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(disposer.track(merged), mat);
    mesh.name = name;
    group.add(mesh);
  };

  if (isCityScale) {
    buildStraightWires('catenary-wires-left', leftWireTransforms, leftWireMat);
    buildStraightWires('catenary-wires-right', rightWireTransforms, rightWireMat);
  }

  let markersMesh: THREE.InstancedMesh | null = null;
  if (isCityScale && catenaryCfg.switches.length > 0) {
    const markerGeo = disposer.track(new THREE.BoxGeometry(0.45, 0.28, 0.45));
    const markerMat = disposer.track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    markersMesh = new THREE.InstancedMesh(markerGeo, markerMat, catenaryCfg.switches.length);
    markersMesh.name = 'catenary-switch-markers';
    const neutralColor = new THREE.Color(COLOR_NEUTRAL);
    instQuat.identity();
    instScale.set(1, 1, 1);
    for (let i = 0; i < catenaryCfg.switches.length; i++) {
      const sw = catenaryCfg.switches[i]!;
      instPos.set(sw.splitNode.x, sw.splitNode.y + 0.26, sw.splitNode.z);
      instMatrix.compose(instPos, instQuat, instScale);
      markersMesh.setMatrixAt(i, instMatrix);
      markersMesh.setColorAt(i, neutralColor);
    }
    markersMesh.instanceMatrix.needsUpdate = true;
    if (markersMesh.instanceColor) markersMesh.instanceColor.needsUpdate = true;
    markersMesh.computeBoundingSphere();
    group.add(markersMesh);
  }

  // Ёмкость = числу якорей: refreshMasts может дать другое (за счёт другого
  // смещения и дедупа) количество опор, но не больше якорей.
  const mastCapacity = mastAnchors.length;
  let mastsMesh: THREE.InstancedMesh | null = null;
  let armsMesh: THREE.InstancedMesh | null = null;
  let lampsMesh: THREE.InstancedMesh | null = null;
  // Светильники КС: днём тёмный корпус, ночью — тёплая эмиссия (как у фонарей).
  const lampHeadMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x2e3238,
      emissive: 0xffd27a,
      emissiveIntensity: 0,
      roughness: 0.5,
      metalness: 0.35
    })
  );

  if (mastCapacity > 0) {
    const unitMastGeo = disposer.track(new THREE.CylinderGeometry(0.11, 0.14, 1, 8));
    mastsMesh = new THREE.InstancedMesh(unitMastGeo, mastMat, mastCapacity);
    mastsMesh.name = 'catenary-masts';
    mastsMesh.castShadow = true;
    mastsMesh.count = 0;
    group.add(mastsMesh);

    const unitArmGeo = disposer.track(new THREE.BoxGeometry(1, 0.08, 0.08));
    armsMesh = new THREE.InstancedMesh(unitArmGeo, mastMat, mastCapacity);
    armsMesh.name = 'catenary-arms';
    armsMesh.castShadow = true;
    armsMesh.count = 0;
    group.add(armsMesh);

    const unitLampGeo = disposer.track(new THREE.BoxGeometry(0.62, 0.15, 0.24));
    lampsMesh = new THREE.InstancedMesh(unitLampGeo, lampHeadMat, mastCapacity);
    lampsMesh.name = 'catenary-lamp-heads';
    lampsMesh.castShadow = true;
    lampsMesh.count = 0;
    group.add(lampsMesh);
  }

  const writeMastMeshes = (): void => {
    if (mastsMesh) {
      const n = Math.min(mastTransforms.length, mastCapacity);
      for (let i = 0; i < n; i++) {
        const mt = mastTransforms[i]!;
        instPos.set(mt.x, mt.y, mt.z);
        instQuat.identity();
        instScale.set(1, mt.height, 1);
        instMatrix.compose(instPos, instQuat, instScale);
        mastsMesh.setMatrixAt(i, instMatrix);
      }
      mastsMesh.count = n;
      mastsMesh.instanceMatrix.needsUpdate = true;
      mastsMesh.computeBoundingSphere();
    }
    if (armsMesh) {
      const n = Math.min(armTransforms.length, mastCapacity);
      for (let i = 0; i < n; i++) {
        const at = armTransforms[i]!;
        instPos.set(at.x, at.y, at.z);
        instQuat.setFromAxisAngle(up, at.yaw);
        instScale.set(at.length, 1, 1);
        instMatrix.compose(instPos, instQuat, instScale);
        armsMesh.setMatrixAt(i, instMatrix);
      }
      armsMesh.count = n;
      armsMesh.instanceMatrix.needsUpdate = true;
      armsMesh.computeBoundingSphere();
    }
    if (lampsMesh) {
      const n = Math.min(lampTransforms.length, mastCapacity);
      for (let i = 0; i < n; i++) {
        const lt = lampTransforms[i]!;
        instPos.set(lt.x, lt.y, lt.z);
        instQuat.setFromAxisAngle(up, lt.yaw);
        instScale.set(1, 1, 1);
        instMatrix.compose(instPos, instQuat, instScale);
        lampsMesh.setMatrixAt(i, instMatrix);
      }
      lampsMesh.count = n;
      lampsMesh.instanceMatrix.needsUpdate = true;
      lampsMesh.computeBoundingSphere();
    }
  };
  writeMastMeshes();

  if (shadowGeometries.length > 0) {
    const mergedShadows = mergeGeometries(shadowGeometries, false);
    for (const g of shadowGeometries) {
      g.dispose();
    }
    if (mergedShadows) {
      const shadowMesh = new THREE.Mesh(disposer.track(mergedShadows), wireShadowMat);
      shadowMesh.name = 'catenary-wire-shadows-merged';
      shadowGroup.add(shadowMesh);
    }
  }

  const markerColor = new THREE.Color();

  // Диагностика (?map=new): сколько чего реально построено.
  console.log(
    `[catenary] segments: ${catenaryCfg.segments.length} | cityScale: ${isCityScale}` +
      ` | wires L/R: ${leftWireTransforms.length}/${rightWireTransforms.length}` +
      ` | masts: ${mastTransforms.length} | arms: ${armTransforms.length}` +
      ` | switches: ${catenaryCfg.switches.length}`
  );

  return {
    group,
    setShadowsEnabled(enabled: boolean): void {
      shadowGroup.visible = enabled;
    },
    setNightFactor(night: number): void {
      lampHeadMat.emissiveIntensity = night * 3.4;
    },
    refreshMasts(widthAt: (x: number, z: number) => number): void {
      if (mastAnchors.length === 0) return;
      placeMasts(widthAt);
      writeMastMeshes();
    },
    updateSwitches(switches: readonly SwitchSnapshot[]): void {
      if (markersMesh) {
        let dirty = false;
        for (let i = 0; i < switches.length; i++) {
          const sw = switches[i]!;
          const idx = markerIndexById.get(sw.id);
          if (idx === undefined) continue;
          const hex =
            sw.previewDirection === 'right'
              ? COLOR_RIGHT
              : sw.previewDirection === 'left'
                ? COLOR_LEFT
                : COLOR_NEUTRAL;
          markerColor.setHex(hex);
          markersMesh.setColorAt(idx, markerColor);
          dirty = true;
        }
        if (dirty && markersMesh.instanceColor) {
          markersMesh.instanceColor.needsUpdate = true;
        }
        return;
      }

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
