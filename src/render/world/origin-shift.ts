/**
 * Менеджер сдвига мира (Floating Origin / Origin Shifting) для карт масштаба 1:1 (до ±12 км).
 * Когда троллейбус отъезжает от локального нуля дальше thresholdM,
 * worldOriginOffset смещается к ближайшему кратному snapStepM центру.
 * Все координаты в Three.js остаются в пределах [-thresholdM..+thresholdM],
 * что полностью исключает дрожание float32-матриц камеры и геометрии на GPU.
 */
export interface OriginShiftStepResult {
  shifted: boolean;
  deltaX: number;
  deltaZ: number;
  originX: number;
  originZ: number;
}

export class OriginShiftManager {
  private readonly thresholdM: number;
  private readonly snapStepM: number;
  private originX = 0;
  private originZ = 0;
  private shiftCount = 0;
  private readonly resultTmp: OriginShiftStepResult = {
    shifted: false,
    deltaX: 0,
    deltaZ: 0,
    originX: 0,
    originZ: 0
  };

  public constructor(thresholdM = 400, snapStepM = 200) {
    this.thresholdM = Math.max(100, thresholdM);
    this.snapStepM = Math.max(50, snapStepM);
  }

  public getOriginX(): number {
    return this.originX;
  }

  public getOriginZ(): number {
    return this.originZ;
  }

  public getShiftCount(): number {
    return this.shiftCount;
  }

  public snapTo(worldX: number, worldZ: number): OriginShiftStepResult {
    const nextX = Math.round(worldX / this.snapStepM) * this.snapStepM;
    const nextZ = Math.round(worldZ / this.snapStepM) * this.snapStepM;
    const dx = nextX - this.originX;
    const dz = nextZ - this.originZ;
    this.originX = nextX;
    this.originZ = nextZ;
    const shifted = dx !== 0 || dz !== 0;
    if (shifted) this.shiftCount++;
    this.resultTmp.shifted = shifted;
    this.resultTmp.deltaX = dx;
    this.resultTmp.deltaZ = dz;
    this.resultTmp.originX = this.originX;
    this.resultTmp.originZ = this.originZ;
    return this.resultTmp;
  }

  public update(worldX: number, worldZ: number): OriginShiftStepResult {
    const localX = worldX - this.originX;
    const localZ = worldZ - this.originZ;

    if (Math.abs(localX) <= this.thresholdM && Math.abs(localZ) <= this.thresholdM) {
      this.resultTmp.shifted = false;
      this.resultTmp.deltaX = 0;
      this.resultTmp.deltaZ = 0;
      this.resultTmp.originX = this.originX;
      this.resultTmp.originZ = this.originZ;
      return this.resultTmp;
    }

    return this.snapTo(worldX, worldZ);
  }
}
