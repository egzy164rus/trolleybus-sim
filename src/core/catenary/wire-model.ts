import type { CatenaryConfig, CatenarySegmentConfig, CatenarySwitchConfig } from '@config/index';
import type { Side, SwitchPreviewDirection, Vec3 } from '@shared/index';

export interface WireContactHit {
  readonly segmentId: string;
  readonly shoeWorld: Vec3;
  readonly wireDirWorld: Vec3;
  readonly switchId: string | null;
  readonly switchBranch: 'main' | 'branch' | null;
}

export interface SwitchSnapshotUpdate {
  readonly id: string;
  readonly inApproachZone: boolean;
  readonly previewDirection: SwitchPreviewDirection;
  readonly selectedBranch: 'main' | 'branch';
  readonly status: 'approaching' | 'ok' | 'fail';
}

interface SwitchWireSegment {
  readonly id: string;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly wireSpacingM: number;
  readonly switchId: string;
  readonly kind: 'input' | 'main' | 'branch';
  readonly allowedSides: readonly Side[];
}

interface SwitchRuntime {
  readonly cfg: CatenarySwitchConfig;
  readonly inputSeg: SwitchWireSegment;
  readonly mainSeg: SwitchWireSegment;
  readonly branchSeg: SwitchWireSegment;
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly inputLen: number;
  readonly branchSides: readonly Side[];
  poleChoice: { left: 'undecided' | 'main' | 'branch'; right: 'undecided' | 'main' | 'branch' };
  previewDirection: SwitchPreviewDirection;
  inApproachZone: boolean;
  selectedBranch: 'main' | 'branch';
  status: 'approaching' | 'ok' | 'fail';
  emittedEvent: boolean;
}

const PASS_CONFIRM_DIST_M = 18;
const WIRE_GRID_CELL_M = 100;

function gridKey(cx: number, cz: number): number {
  return ((cx + 32768) & 0xffff) * 65536 + ((cz + 32768) & 0xffff);
}

/**
 * Модель контактной сети с поддержкой прямых, зигзагообразных сегментов (ШАГ 7)
 * и стрелочных переводов (ШАГ 8) с независимым выбором ветки для каждой штанги.
 */
export class StraightWireModel {
  private readonly segments: readonly CatenarySegmentConfig[];
  private readonly defaultZigzagAmpM: number;
  private readonly defaultZigzagPeriodM: number;
  private readonly switches: SwitchRuntime[];
  private readonly segmentGrid = new Map<number, number[]>();
  private readonly switchGrid = new Map<number, number[]>();
  private readonly segSeenStamp: Uint32Array;
  private readonly swSeenStamp: Uint32Array;
  private readonly activeApproachSwitchIndices: number[] = [];
  private stampCounter = 1;

  public constructor(catenaryCfg: CatenaryConfig) {
    this.segments = catenaryCfg.segments;
    this.defaultZigzagAmpM = catenaryCfg.zigzagAmplitudeM ?? 0;
    this.defaultZigzagPeriodM = catenaryCfg.zigzagPeriodM ?? 0;
    this.segSeenStamp = new Uint32Array(this.segments.length);

    for (let i = 0; i < this.segments.length; i++) {
      const s = this.segments[i]!;
      const margin = 16;
      const minCx = Math.floor((Math.min(s.start.x, s.end.x) - margin) / WIRE_GRID_CELL_M);
      const maxCx = Math.floor((Math.max(s.start.x, s.end.x) + margin) / WIRE_GRID_CELL_M);
      const minCz = Math.floor((Math.min(s.start.z, s.end.z) - margin) / WIRE_GRID_CELL_M);
      const maxCz = Math.floor((Math.max(s.start.z, s.end.z) + margin) / WIRE_GRID_CELL_M);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = gridKey(cx, cz);
          let arr = this.segmentGrid.get(k);
          if (!arr) {
            arr = [];
            this.segmentGrid.set(k, arr);
          }
          arr.push(i);
        }
      }
    }

    this.switches = catenaryCfg.switches.map((sw) => {
      const dx = sw.splitNode.x - sw.inputNode.x;
      const dz = sw.splitNode.z - sw.inputNode.z;
      const inputLen = Math.hypot(dx, dz) || 1;
      const fwdX = dx / inputLen;
      const fwdZ = dz / inputLen;
      const rightX = -fwdZ;
      const rightZ = fwdX;
      const branchSides: readonly Side[] = sw.branchSides ?? ['left', 'right'];

      return {
        cfg: sw,
        inputSeg: {
          id: `${sw.id}_input`,
          start: sw.inputNode,
          end: sw.splitNode,
          wireSpacingM: sw.wireSpacingM,
          switchId: sw.id,
          kind: 'input',
          allowedSides: ['left', 'right']
        },
        mainSeg: {
          id: `${sw.id}_main`,
          start: sw.splitNode,
          end: sw.mainBranchEnd,
          wireSpacingM: sw.wireSpacingM,
          switchId: sw.id,
          kind: 'main',
          allowedSides: ['left', 'right']
        },
        branchSeg: {
          id: `${sw.id}_branch`,
          start: sw.splitNode,
          end: sw.branchEnd,
          wireSpacingM: sw.wireSpacingM,
          switchId: sw.id,
          kind: 'branch',
          allowedSides: branchSides
        },
        fwdX,
        fwdZ,
        rightX,
        rightZ,
        inputLen,
        branchSides,
        poleChoice: { left: 'undecided', right: 'undecided' },
        previewDirection: 'neutral',
        inApproachZone: false,
        selectedBranch: 'main',
        status: 'approaching',
        emittedEvent: false
      };
    });

    this.swSeenStamp = new Uint32Array(this.switches.length);
    for (let i = 0; i < this.switches.length; i++) {
      const sw = this.switches[i]!.cfg;
      const margin = 25;
      const minX = Math.min(sw.inputNode.x, sw.splitNode.x, sw.mainBranchEnd.x, sw.branchEnd.x) - margin;
      const maxX = Math.max(sw.inputNode.x, sw.splitNode.x, sw.mainBranchEnd.x, sw.branchEnd.x) + margin;
      const minZ = Math.min(sw.inputNode.z, sw.splitNode.z, sw.mainBranchEnd.z, sw.branchEnd.z) - margin;
      const maxZ = Math.max(sw.inputNode.z, sw.splitNode.z, sw.mainBranchEnd.z, sw.branchEnd.z) + margin;
      const minCx = Math.floor(minX / WIRE_GRID_CELL_M);
      const maxCx = Math.floor(maxX / WIRE_GRID_CELL_M);
      const minCz = Math.floor(minZ / WIRE_GRID_CELL_M);
      const maxCz = Math.floor(maxZ / WIRE_GRID_CELL_M);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const k = gridKey(cx, cz);
          let arr = this.switchGrid.get(k);
          if (!arr) {
            arr = [];
            this.switchGrid.set(k, arr);
          }
          arr.push(i);
        }
      }
    }
  }

  /**
   * Обновляет превью направления стрелок на основе положения ТС и режима стрелки ('currentDraw' / 'positionPole').
   */
  public updateSwitchApproaches(vehPos: Vec3, isDrawingCurrent: boolean): void {
    for (let i = 0; i < this.activeApproachSwitchIndices.length; i++) {
      const idx = this.activeApproachSwitchIndices[i]!;
      this.switches[idx]!.inApproachZone = false;
    }
    this.activeApproachSwitchIndices.length = 0;

    if (this.switches.length === 0) return;

    const stamp = ++this.stampCounter;
    const baseCx = Math.floor(vehPos.x / WIRE_GRID_CELL_M);
    const baseCz = Math.floor(vehPos.z / WIRE_GRID_CELL_M);

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.switchGrid.get(gridKey(baseCx + ox, baseCz + oz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k]!;
          if (this.swSeenStamp[i] === stamp) continue;
          this.swSeenStamp[i] = stamp;

          const sw = this.switches[i]!;
          const relX = vehPos.x - sw.cfg.inputNode.x;
          const relZ = vehPos.z - sw.cfg.inputNode.z;
          const sVeh = relX * sw.fwdX + relZ * sw.fwdZ;
          const lateralVeh = relX * sw.rightX + relZ * sw.rightZ;

          const inInputZone = sVeh >= -15 && sVeh <= sw.inputLen + 3 && Math.abs(lateralVeh) <= 4.5;
          sw.inApproachZone = inInputZone;
          if (inInputZone) {
            this.activeApproachSwitchIndices.push(i);
          }

          // Предварительное направление обновляется, пока хотя бы одна штанга ещё не зафиксирована.
          if (
            inInputZone &&
            (sw.poleChoice.left === 'undecided' || sw.poleChoice.right === 'undecided')
          ) {
            if (sw.cfg.switchMode === 'currentDraw') {
              if (isDrawingCurrent) {
                sw.previewDirection = 'neutral';
                if (sw.status === 'approaching') {
                  sw.selectedBranch = 'main';
                }
              } else {
                sw.previewDirection = sw.cfg.branchSide;
                if (sw.status === 'approaching') {
                  sw.selectedBranch = 'branch';
                }
              }
            } else {
              if (lateralVeh > sw.cfg.lateralSelectThresholdM) {
                sw.previewDirection = 'right';
              } else if (lateralVeh < -sw.cfg.lateralSelectThresholdM) {
                sw.previewDirection = 'left';
              } else {
                sw.previewDirection = 'neutral';
              }

              if (sw.status === 'approaching') {
                sw.selectedBranch =
                  sw.previewDirection === sw.cfg.branchSide ? 'branch' : 'main';
              }
            }
          }
        }
      }
    }
  }

  /**
   * Решает выбор ветки для конкретной штанги:
   * - в режиме 'currentDraw' фиксируется за 5 м до splitNode по наличию тяги (throttle > 0.1);
   * - в режиме 'positionPole' фиксируется у splitNode по поперечному смещению штанги.
   */
  public evaluatePoleSwitchCrossing(
    side: Side,
    baseWorld: Vec3,
    prevShoeWorld: Vec3,
    forwardSpeedMps: number,
    isDrawingCurrent: boolean
  ): void {
    if (forwardSpeedMps < -0.05) return;

    for (let i = 0; i < this.switches.length; i++) {
      const sw = this.switches[i]!;
      if (sw.poleChoice[side] !== 'undecided') continue;

      const shoeS =
        (prevShoeWorld.x - sw.cfg.inputNode.x) * sw.fwdX +
        (prevShoeWorld.z - sw.cfg.inputNode.z) * sw.fwdZ;
      const shoeLat =
        (prevShoeWorld.x - sw.cfg.inputNode.x) * sw.rightX +
        (prevShoeWorld.z - sw.cfg.inputNode.z) * sw.rightZ;
      if (Math.abs(shoeLat) > 3.5) continue;

      const baseS =
        (baseWorld.x - sw.cfg.inputNode.x) * sw.fwdX +
        (baseWorld.z - sw.cfg.inputNode.z) * sw.fwdZ;

      if (sw.cfg.switchMode === 'currentDraw') {
        const lockStartS = Math.max(0, sw.inputLen - 5);
        if (shoeS >= lockStartS && shoeS <= sw.inputLen + 6) {
          if (isDrawingCurrent) {
            sw.poleChoice[side] = 'main';
          } else {
            sw.poleChoice[side] = sw.branchSides.includes(side) ? 'branch' : 'main';
          }
          sw.selectedBranch =
            sw.poleChoice.left === 'branch' || sw.poleChoice.right === 'branch'
              ? 'branch'
              : 'main';
        }
        continue;
      }

      // Режим 'positionPole': выбираем ветку, когда башмак приближается к splitNode.
      if (shoeS >= sw.inputLen - 1.5 && shoeS <= sw.inputLen + 6 && baseS >= sw.inputLen - 3) {
        const halfSpace = sw.cfg.wireSpacingM * 0.5;
        const sideOffset = side === 'left' ? -halfSpace : halfSpace;
        const baseLatFromInputWire =
          (baseWorld.x - (sw.cfg.inputNode.x + sw.rightX * sideOffset)) * sw.rightX +
          (baseWorld.z - (sw.cfg.inputNode.z + sw.rightZ * sideOffset)) * sw.rightZ;

        let dir: SwitchPreviewDirection = 'neutral';
        if (baseLatFromInputWire > sw.cfg.lateralSelectThresholdM) {
          dir = 'right';
        } else if (baseLatFromInputWire < -sw.cfg.lateralSelectThresholdM) {
          dir = 'left';
        }

        if (dir === sw.cfg.branchSide && sw.branchSides.includes(side)) {
          sw.poleChoice[side] = 'branch';
        } else {
          sw.poleChoice[side] = 'main';
        }
        sw.selectedBranch =
          sw.poleChoice.left === 'branch' || sw.poleChoice.right === 'branch'
            ? 'branch'
            : 'main';
      }
    }
  }

  /**
   * Помечает отказ стрелки при сходе штанги на её участке и генерирует событие при проходе.
   */
  public notifyPoleDewiredOnSwitch(switchId: string): {
    switchId: string;
    selectedBranch: 'main' | 'branch';
    success: boolean;
  } | null {
    const sw = this.switches.find((s) => s.cfg.id === switchId);
    if (!sw) return null;
    sw.status = 'fail';
    if (!sw.emittedEvent) {
      sw.emittedEvent = true;
      return {
        switchId: sw.cfg.id,
        selectedBranch: sw.selectedBranch,
        success: false
      };
    }
    return null;
  }

  /**
   * Проверяет успешный проезд стрелки (пройдено >= PASS_CONFIRM_DIST_M после splitNode без схода).
   */
  public checkSwitchCompletion(
    leftShoeWorld: Vec3,
    rightShoeWorld: Vec3,
    leftOnWire: boolean,
    rightOnWire: boolean
  ): Array<{ switchId: string; selectedBranch: 'main' | 'branch'; success: boolean }> {
    const events: Array<{
      switchId: string;
      selectedBranch: 'main' | 'branch';
      success: boolean;
    }> = [];

    for (let i = 0; i < this.switches.length; i++) {
      const sw = this.switches[i]!;
      if (sw.emittedEvent) continue;
      if (sw.poleChoice.left === 'undecided' && sw.poleChoice.right === 'undecided') continue;

      const leftDist =
        (leftShoeWorld.x - sw.cfg.splitNode.x) * sw.fwdX +
        (leftShoeWorld.z - sw.cfg.splitNode.z) * sw.fwdZ;
      const rightDist =
        (rightShoeWorld.x - sw.cfg.splitNode.x) * sw.fwdX +
        (rightShoeWorld.z - sw.cfg.splitNode.z) * sw.fwdZ;

      if (leftOnWire && rightOnWire && leftDist >= PASS_CONFIRM_DIST_M && rightDist >= PASS_CONFIRM_DIST_M) {
        sw.status = 'ok';
        sw.emittedEvent = true;
        events.push({
          switchId: sw.cfg.id,
          selectedBranch: sw.selectedBranch,
          success: true
        });
      }
    }

    return events;
  }

  public isSwitchCompleted(switchId: string): boolean {
    const sw = this.switches.find((s) => s.cfg.id === switchId);
    return sw ? sw.status === 'ok' : false;
  }

  public copySwitchSnapshotsInto(
    dst: Array<{
      id: string;
      inApproachZone: boolean;
      previewDirection: SwitchPreviewDirection;
      selectedBranch: 'main' | 'branch';
      status: 'approaching' | 'ok' | 'fail';
    }>
  ): void {
    for (let i = 0; i < this.switches.length && i < dst.length; i++) {
      const sw = this.switches[i]!;
      const out = dst[i]!;
      out.id = sw.cfg.id;
      out.inApproachZone = sw.inApproachZone;
      out.previewDirection = sw.previewDirection;
      out.selectedBranch = sw.selectedBranch;
      out.status = sw.status;
    }
  }

  /**
   * Ищет точку контакта башмака штанги длиной poleLengthM с проводом стороны `side`,
   * находящуюся позади основания штанги (вдоль vehicleBackwardWorld, т.е. +Z_local).
   */
  public findTrailingContact(
    baseWorld: Vec3,
    poleLengthM: number,
    side: Side,
    vehicleBackwardWorld: Vec3
  ): WireContactHit | null {
    let bestHit: WireContactHit | null = null;
    let bestBackwardDot = 0.05; // Башмак должен тянуться назад (+Z_local)
    const targetSq = poleLengthM * poleLengthM;

    const baseCx = Math.floor(baseWorld.x / WIRE_GRID_CELL_M);
    const baseCz = Math.floor(baseWorld.z / WIRE_GRID_CELL_M);

    // 1. Основные сегменты сети (прямые и зигзагообразные) через spatial grid.
    const segStamp = ++this.stampCounter;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.segmentGrid.get(gridKey(baseCx + ox, baseCz + oz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k]!;
          if (this.segSeenStamp[i] === segStamp) continue;
          this.segSeenStamp[i] = segStamp;
          const seg = this.segments[i]!;
          const hit = this.intersectSegment(
            seg.id,
            seg.start,
            seg.end,
            seg.wireSpacingM,
            seg.zigzagAmplitudeM ?? this.defaultZigzagAmpM,
            seg.zigzagPeriodM ?? this.defaultZigzagPeriodM,
            null,
            null,
            baseWorld,
            poleLengthM,
            targetSq,
            side,
            vehicleBackwardWorld,
            bestBackwardDot,
            0.18
          );
          if (hit) {
            bestBackwardDot = hit.backwardDot;
            bestHit = hit.contact;
          }
        }
      }
    }

    // 2. Входные и выбранные выходные ветки стрелок через spatial grid.
    const swStamp = ++this.stampCounter;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const list = this.switchGrid.get(gridKey(baseCx + ox, baseCz + oz));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const i = list[k]!;
          if (this.swSeenStamp[i] === swStamp) continue;
          this.swSeenStamp[i] = swStamp;
          const sw = this.switches[i]!;
          const choice = sw.poleChoice[side];

          const candidateSegs: SwitchWireSegment[] = [sw.inputSeg];
          if (choice === 'main') {
            candidateSegs.push(sw.mainSeg);
          } else if (choice === 'branch') {
            if (sw.branchSeg.allowedSides.includes(side)) {
              candidateSegs.push(sw.branchSeg);
            }
          }

          for (let j = 0; j < candidateSegs.length; j++) {
            const sSeg = candidateSegs[j]!;
            const hit = this.intersectSegment(
              sSeg.id,
              sSeg.start,
              sSeg.end,
              sSeg.wireSpacingM,
              0,
              0,
              sSeg.switchId,
              sSeg.kind === 'input' ? null : sSeg.kind,
              baseWorld,
              poleLengthM,
              targetSq,
              side,
              vehicleBackwardWorld,
              bestBackwardDot,
              sSeg.kind === 'input' ? 0 : 0.4
            );
            if (hit) {
              bestBackwardDot = hit.backwardDot;
              bestHit = hit.contact;
            }
          }
        }
      }
    }

    return bestHit;
  }

  private intersectSegment(
    segId: string,
    start: Vec3,
    end: Vec3,
    wireSpacingM: number,
    zigAmp: number,
    zigPer: number,
    switchId: string | null,
    switchBranch: 'main' | 'branch' | null,
    baseWorld: Vec3,
    poleLengthM: number,
    targetSq: number,
    side: Side,
    vehicleBackwardWorld: Vec3,
    minBackwardDot: number,
    startOverlapM = 0
  ): { backwardDot: number; contact: WireContactHit } | null {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dz = end.z - start.z;

    // Быстрая bounding-отсечка по XZ (для сотен сегментов городской КС)
    const reachMargin = poleLengthM + wireSpacingM + zigAmp + startOverlapM + 1.0;
    const minX = (start.x < end.x ? start.x : end.x) - reachMargin;
    const maxX = (start.x > end.x ? start.x : end.x) + reachMargin;
    if (baseWorld.x < minX || baseWorld.x > maxX) return null;
    const minZ = (start.z < end.z ? start.z : end.z) - reachMargin;
    const maxZ = (start.z > end.z ? start.z : end.z) + reachMargin;
    if (baseWorld.z < minZ || baseWorld.z > maxZ) return null;

    const segLen = Math.hypot(dx, dy, dz);
    if (segLen < 0.01) return null;

    const ux = dx / segLen;
    const uy = dy / segLen;
    const uz = dz / segLen;

    const horizLen = Math.hypot(ux, uz);
    if (horizLen < 1e-4) return null;
    const rightX = -uz / horizLen;
    const rightZ = ux / horizLen;

    const lateralShift = side === 'left' ? -wireSpacingM * 0.5 : wireSpacingM * 0.5;
    let bestBackwardDot = minBackwardDot;
    let bestContact: WireContactHit | null = null;

    if (zigAmp <= 0 || zigPer <= 0) {
      const p0x = start.x + rightX * lateralShift;
      const p0y = start.y;
      const p0z = start.z + rightZ * lateralShift;

      const ocX = p0x - baseWorld.x;
      const ocY = p0y - baseWorld.y;
      const ocZ = p0z - baseWorld.z;

      const b = ocX * ux + ocY * uy + ocZ * uz;
      const c = ocX * ocX + ocY * ocY + ocZ * ocZ - targetSq;
      const disc = b * b - c;
      if (disc < 0) return null;

      const sqrtDisc = Math.sqrt(disc);
      const s0 = -b - sqrtDisc;
      const s1 = -b + sqrtDisc;

      for (let k = 0; k < 2; k++) {
        const s = k === 0 ? s0 : s1;
        if (s < -startOverlapM || s > segLen + startOverlapM) continue;

        const hx = p0x + ux * s;
        const hy = p0y + uy * s;
        const hz = p0z + uz * s;

        const backwardDot =
          (hx - baseWorld.x) * vehicleBackwardWorld.x +
          (hy - baseWorld.y) * vehicleBackwardWorld.y +
          (hz - baseWorld.z) * vehicleBackwardWorld.z;

        if (backwardDot > bestBackwardDot) {
          bestBackwardDot = backwardDot;
          bestContact = {
            segmentId: segId,
            shoeWorld: { x: hx, y: hy, z: hz },
            wireDirWorld: { x: ux, y: uy, z: uz },
            switchId,
            switchBranch
          };
        }
      }
      return bestContact ? { backwardDot: bestBackwardDot, contact: bestContact } : null;
    }

    const kTwoPiOverP = (Math.PI * 2) / zigPer;
    const sProj =
      (baseWorld.x - start.x) * ux +
      (baseWorld.y - start.y) * uy +
      (baseWorld.z - start.z) * uz;
    const searchRadius = poleLengthM + zigAmp + 0.5;
    const sMin = Math.max(0, sProj - searchRadius);
    const sMax = Math.min(segLen, sProj + searchRadius);
    if (sMax <= sMin) return null;

    const evalF = (s: number): number => {
      const shift = lateralShift + zigAmp * Math.sin(kTwoPiOverP * s);
      const px = start.x + ux * s + rightX * shift - baseWorld.x;
      const py = start.y + uy * s - baseWorld.y;
      const pz = start.z + uz * s + rightZ * shift - baseWorld.z;
      return px * px + py * py + pz * pz - targetSq;
    };

    const stepM = 0.25;
    let prevS = sMin;
    let prevF = evalF(prevS);

    const nSteps = Math.max(1, Math.ceil((sMax - sMin) / stepM));
    const dtS = (sMax - sMin) / nSteps;

    for (let stepIdx = 1; stepIdx <= nSteps; stepIdx++) {
      const currS = stepIdx === nSteps ? sMax : sMin + stepIdx * dtS;
      const currF = evalF(currS);

      if ((prevF <= 0 && currF >= 0) || (prevF >= 0 && currF <= 0)) {
        let lo = prevS;
        let hi = currS;
        let fLo = prevF;
        for (let it = 0; it < 14; it++) {
          const mid = 0.5 * (lo + hi);
          const fMid = evalF(mid);
          if ((fLo <= 0 && fMid <= 0) || (fLo >= 0 && fMid >= 0)) {
            lo = mid;
            fLo = fMid;
          } else {
            hi = mid;
          }
        }
        const sRoot = 0.5 * (lo + hi);
        const shift = lateralShift + zigAmp * Math.sin(kTwoPiOverP * sRoot);
        const hx = start.x + ux * sRoot + rightX * shift;
        const hy = start.y + uy * sRoot;
        const hz = start.z + uz * sRoot + rightZ * shift;

        const backwardDot =
          (hx - baseWorld.x) * vehicleBackwardWorld.x +
          (hy - baseWorld.y) * vehicleBackwardWorld.y +
          (hz - baseWorld.z) * vehicleBackwardWorld.z;

        if (backwardDot > bestBackwardDot) {
          bestBackwardDot = backwardDot;
          const dShiftDs = zigAmp * kTwoPiOverP * Math.cos(kTwoPiOverP * sRoot);
          const tx = ux + rightX * dShiftDs;
          const ty = uy;
          const tz = uz + rightZ * dShiftDs;
          const tLen = Math.hypot(tx, ty, tz) || 1;
          bestContact = {
            segmentId: segId,
            shoeWorld: { x: hx, y: hy, z: hz },
            wireDirWorld: { x: tx / tLen, y: ty / tLen, z: tz / tLen },
            switchId,
            switchBranch
          };
        }
      }

      prevS = currS;
      prevF = currF;
    }

    return bestContact ? { backwardDot: bestBackwardDot, contact: bestContact } : null;
  }
}
