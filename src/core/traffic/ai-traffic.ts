import type { CityMapConfig } from '@config/index';
import type { Vec3 } from '@shared/index';
import type { TrafficLightSystem } from './traffic-lights';

export interface TrafficLanePath {
  readonly id: string;
  readonly roadId: string;
  readonly startX: number;
  readonly startZ: number;
  readonly endX: number;
  readonly endZ: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly lengthM: number;
  readonly yawRad: number;
}

export interface AITrafficVehicleState {
  readonly id: string;
  readonly laneIndex: number;
  readonly distAlongLaneM: number;
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly speedMps: number;
  readonly targetSpeedMps: number;
  readonly colorIndex: number;
  readonly stoppedBySignal: boolean;
  readonly yieldingToTrolleybus: boolean;
}

export interface TrafficCollisionEvent {
  readonly vehicleId: string;
  readonly impactSpeedMps: number;
}

interface MutableTrafficVehicle {
  readonly id: string;
  laneIndex: number;
  distAlongLaneM: number;
  x: number;
  z: number;
  yawRad: number;
  speedMps: number;
  readonly targetSpeedMps: number;
  readonly colorIndex: number;
  stoppedBySignal: boolean;
  yieldingToTrolleybus: boolean;
  collisionCooldownSec: number;
}

const MAX_TRAFFIC_CARS = 32;
const CAR_HALF_LENGTH_M = 2.15;
const CAR_HALF_WIDTH_M = 0.92;
const TROLLEY_RADIUS_M = 2.4;

function buildTrafficLanes(cityMap: CityMapConfig): TrafficLanePath[] {
  const lanes: TrafficLanePath[] = [];

  for (const road of cityMap.roads) {
    const halfW = road.widthM * 0.5;
    // Полоса движения по правому краю (чуть левее контактной сети, либо по встречной/попутной полосе)
    const laneOffset = road.twoWay ? halfW * 0.42 : 0;

    for (let i = 0; i < road.points.length - 1; i++) {
      const [x0, z0] = road.points[i]!;
      const [x1, z1] = road.points[i + 1]!;
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 30) continue;

      const dirX = dx / len;
      const dirZ = dz / len;
      const rightX = -dirZ;
      const rightZ = dirX;

      // Прямое направление
      lanes.push({
        id: `${road.id}_fwd_${i}`,
        roadId: road.id,
        startX: x0 + rightX * laneOffset,
        startZ: z0 + rightZ * laneOffset,
        endX: x1 + rightX * laneOffset,
        endZ: z1 + rightZ * laneOffset,
        dirX,
        dirZ,
        lengthM: len,
        yawRad: Math.atan2(-dirX, -dirZ)
      });

      // Встречная полоса (для двухсторонних дорог)
      if (road.twoWay) {
        const revDirX = -dirX;
        const revDirZ = -dirZ;
        const revRightX = -revDirZ;
        const revRightZ = revDirX;
        lanes.push({
          id: `${road.id}_rev_${i}`,
          roadId: road.id,
          startX: x1 + revRightX * laneOffset,
          startZ: z1 + revRightZ * laneOffset,
          endX: x0 + revRightX * laneOffset,
          endZ: z0 + revRightZ * laneOffset,
          dirX: revDirX,
          dirZ: revDirZ,
          lengthM: len,
          yawRad: Math.atan2(-revDirX, -revDirZ)
        });
      }
    }
  }

  return lanes;
}

/**
 * Система уличного AI-трафика (Фаза 22.1):
 * - Легковые автомобили ездят по встречным и поперечным полосам города;
 * - Останавливаются на красный/жёлтый сигнал светофора;
 * - Пропускают троллейбус;
 * - Детектируют столкновения с троллейбусом.
 */
export class AITrafficSystem {
  private readonly lanes: TrafficLanePath[];
  private readonly vehicles: MutableTrafficVehicle[] = [];
  private readonly spawnAnchorX: number;
  private readonly spawnAnchorZ: number;

  public constructor(
    cityMap: CityMapConfig,
    avoidSpawnPos: { readonly x: number; readonly z: number } = { x: -250, z: 1413 }
  ) {
    this.lanes = buildTrafficLanes(cityMap);
    this.spawnAnchorX = avoidSpawnPos.x;
    this.spawnAnchorZ = avoidSpawnPos.z;
    this.spawnVehicles();
  }

  private spawnVehicles(): void {
    this.vehicles.length = 0;
    if (this.lanes.length === 0) return;

    const count = Math.min(MAX_TRAFFIC_CARS, Math.max(12, this.lanes.length * 2));
    for (let i = 0; i < count; i++) {
      const laneIdx = i % this.lanes.length;
      const lane = this.lanes[laneIdx]!;
      const fraction = ((i * 0.37) % 0.8) + 0.1;
      const dist = lane.lengthM * fraction;
      let x = lane.startX + lane.dirX * dist;
      let z = lane.startZ + lane.dirZ * dist;

      // Не спавним прямо внутри троллейбуса на старте
      if (Math.hypot(x - this.spawnAnchorX, z - this.spawnAnchorZ) < 18) {
        const altDist = (dist + lane.lengthM * 0.45) % lane.lengthM;
        x = lane.startX + lane.dirX * altDist;
        z = lane.startZ + lane.dirZ * altDist;
      }

      this.vehicles.push({
        id: `ai_car_${i}`,
        laneIndex: laneIdx,
        distAlongLaneM: dist,
        x,
        z,
        yawRad: lane.yawRad,
        speedMps: 9.5 + (i % 4) * 1.1,
        targetSpeedMps: 10.0 + (i % 4) * 1.1,
        colorIndex: i % 6,
        stoppedBySignal: false,
        yieldingToTrolleybus: false,
        collisionCooldownSec: 0
      });
    }
  }

  public reset(): void {
    this.spawnVehicles();
  }

  public getVehicles(): readonly AITrafficVehicleState[] {
    return this.vehicles;
  }

  public getLanes(): readonly TrafficLanePath[] {
    return this.lanes;
  }

  public step(
    dtSec: number,
    trafficLights: TrafficLightSystem | null,
    trolleyPos: Vec3,
    trolleySpeedMps: number
  ): TrafficCollisionEvent | null {
    const dt = Math.max(0, Math.min(0.1, dtSec));
    if (this.lanes.length === 0) return null;

    let collision: TrafficCollisionEvent | null = null;

    for (let i = 0; i < this.vehicles.length; i++) {
      const car = this.vehicles[i]!;
      const lane = this.lanes[car.laneIndex]!;
      if (car.collisionCooldownSec > 0) {
        car.collisionCooldownSec = Math.max(0, car.collisionCooldownSec - dt);
      }

      let desiredSpeed = car.targetSpeedMps;
      car.stoppedBySignal = false;
      car.yieldingToTrolleybus = false;

      // 1. Проверка светофора впереди
      if (trafficLights) {
        const ahead = trafficLights.findNearestAhead(car.x, car.z, lane.dirX, lane.dirZ, 18);
        if (ahead && ahead.color !== 'green' && ahead.distToStopLineM > 0.5) {
          if (ahead.distToStopLineM < 12) {
            desiredSpeed = Math.min(desiredSpeed, Math.max(0, (ahead.distToStopLineM - 2.2) * 1.1));
            if (ahead.distToStopLineM < 3.0) {
              desiredSpeed = 0;
              car.stoppedBySignal = true;
            }
          }
        }
      }

      // 2. Уступаем дорогу троллейбусу впереди / на перекрёстке
      const toTrolleyX = trolleyPos.x - car.x;
      const toTrolleyZ = trolleyPos.z - car.z;
      const projTrolley = toTrolleyX * lane.dirX + toTrolleyZ * lane.dirZ;
      const rightX = -lane.dirZ;
      const rightZ = lane.dirX;
      const latTrolley = Math.abs(toTrolleyX * rightX + toTrolleyZ * rightZ);

      if (projTrolley > 0 && projTrolley < 16 && latTrolley < 3.4) {
        car.yieldingToTrolleybus = true;
        desiredSpeed = projTrolley < 7.5 ? 0 : Math.min(desiredSpeed, 3.0);
      }

      // 3. Не догоняем впереди идущую AI-машину на той же полосе
      for (let j = 0; j < this.vehicles.length; j++) {
        if (i === j) continue;
        const other = this.vehicles[j]!;
        if (other.laneIndex !== car.laneIndex) continue;
        const gap = other.distAlongLaneM - car.distAlongLaneM;
        if (gap > 0 && gap < 11) {
          desiredSpeed = Math.min(desiredSpeed, gap < 6.5 ? 0 : other.speedMps * 0.8);
        }
      }

      // Плавное ускорение/торможение
      const accel = desiredSpeed < car.speedMps ? 9.0 : 4.2;
      if (car.speedMps < desiredSpeed) {
        car.speedMps = Math.min(desiredSpeed, car.speedMps + accel * dt);
      } else {
        car.speedMps = Math.max(desiredSpeed, car.speedMps - accel * dt);
      }

      car.distAlongLaneM += car.speedMps * dt;
      if (car.distAlongLaneM >= lane.lengthM) {
        // Переход на следующую полосу (встречную или соседнюю улицу)
        car.laneIndex = (car.laneIndex + 1) % this.lanes.length;
        car.distAlongLaneM = 4;
      }

      const activeLane = this.lanes[car.laneIndex]!;
      car.x = activeLane.startX + activeLane.dirX * car.distAlongLaneM;
      car.z = activeLane.startZ + activeLane.dirZ * car.distAlongLaneM;
      car.yawRad = activeLane.yawRad;

      // 4. Проверка столкновения с троллейбусом
      const distToTrolley = Math.hypot(trolleyPos.x - car.x, trolleyPos.z - car.z);
      const hitRadius = TROLLEY_RADIUS_M + Math.max(CAR_HALF_WIDTH_M, CAR_HALF_LENGTH_M * 0.72);
      if (distToTrolley < hitRadius && car.collisionCooldownSec <= 0) {
        const impact = Math.abs(trolleySpeedMps) + car.speedMps;
        if (impact > 1.2) {
          car.collisionCooldownSec = 3.0;
          car.speedMps = 0;
          // Слегка отодвигаем машину назад по полосе, чтобы не застревала в троллейбусе
          car.distAlongLaneM = Math.max(0, car.distAlongLaneM - 3.5);
          car.x = activeLane.startX + activeLane.dirX * car.distAlongLaneM;
          car.z = activeLane.startZ + activeLane.dirZ * car.distAlongLaneM;
          if (!collision) {
            collision = {
              vehicleId: car.id,
              impactSpeedMps: impact
            };
          }
        }
      }
    }

    return collision;
  }
}
