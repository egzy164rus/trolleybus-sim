import type { TrolleybusConfig, WheelConfig } from '../types/trolleybus';
import {
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

const GEOM_EPS = 0.01;

function assertVec3(
  raw: unknown,
  label: string,
  issues: string[]
): raw is { x: number; y: number; z: number } {
  if (!isRecord(raw)) {
    issues.push(`${label} должен быть объектом { x, y, z }`);
    return false;
  }
  const okX = assertFiniteNumber(raw['x'], `${label}.x`, issues);
  const okY = assertFiniteNumber(raw['y'], `${label}.y`, issues);
  const okZ = assertFiniteNumber(raw['z'], `${label}.z`, issues);
  return okX && okY && okZ;
}

export function validateTrolleybusConfig(raw: unknown): TrolleybusConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('trolleybus', ['Корень конфига должен быть объектом']);
  }

  if (typeof raw['id'] !== 'string' || raw['id'].length === 0) {
    issues.push('id должен быть непустой строкой');
  }
  if (typeof raw['name'] !== 'string' || raw['name'].length === 0) {
    issues.push('name должен быть непустой строкой');
  }
  if (raw['hasAutonomousMode'] !== undefined && typeof raw['hasAutonomousMode'] !== 'boolean') {
    issues.push('hasAutonomousMode должен быть boolean');
  }

  const dim = raw['dimensions'];
  if (!isRecord(dim)) {
    issues.push('dimensions обязателен');
  } else {
    assertFinitePositive(dim['length'], 'dimensions.length', issues);
    assertFinitePositive(dim['width'], 'dimensions.width', issues);
    assertFinitePositive(dim['height'], 'dimensions.height', issues);
    assertFinitePositive(dim['wheelbase'], 'dimensions.wheelbase', issues);
    assertFiniteNumber(dim['frontAxleZ'], 'dimensions.frontAxleZ', issues);
    assertFiniteNumber(dim['rearAxleZ'], 'dimensions.rearAxleZ', issues);
    assertFinitePositive(dim['frontOverhang'], 'dimensions.frontOverhang', issues);
    assertFinitePositive(dim['rearOverhang'], 'dimensions.rearOverhang', issues);
    assertFiniteNumber(dim['leftSideX'], 'dimensions.leftSideX', issues);
    assertFiniteNumber(dim['rightSideX'], 'dimensions.rightSideX', issues);
    assertFinitePositive(dim['frontTrackWidth'], 'dimensions.frontTrackWidth', issues);
    assertFinitePositive(dim['rearTrackWidth'], 'dimensions.rearTrackWidth', issues);
    assertFinitePositive(dim['floorHeight'], 'dimensions.floorHeight', issues);
    assertFinitePositive(dim['roofHeight'], 'dimensions.roofHeight', issues);
    assertFinitePositive(dim['centerOfMassY'], 'dimensions.centerOfMassY', issues);

    const frontAxleZ = dim['frontAxleZ'];
    const rearAxleZ = dim['rearAxleZ'];
    const frontOverhang = dim['frontOverhang'];
    const rearOverhang = dim['rearOverhang'];
    const leftSideX = dim['leftSideX'];
    const rightSideX = dim['rightSideX'];
    const length = dim['length'];
    const width = dim['width'];
    const height = dim['height'];
    const wheelbase = dim['wheelbase'];
    const floorHeight = dim['floorHeight'];
    const roofHeight = dim['roofHeight'];
    const comY = dim['centerOfMassY'];

    if (typeof frontAxleZ === 'number' && frontAxleZ >= 0) {
      issues.push(
        `dimensions.frontAxleZ должен быть < 0 (передняя ось в Z-, получено: ${frontAxleZ})`
      );
    }
    if (typeof rearAxleZ === 'number' && rearAxleZ <= 0) {
      issues.push(
        `dimensions.rearAxleZ должен быть > 0 (задняя ось в Z+, получено: ${rearAxleZ})`
      );
    }
    if (typeof leftSideX === 'number' && leftSideX >= 0) {
      issues.push(
        `dimensions.leftSideX должен быть < 0 (левый борт в X-, получено: ${leftSideX})`
      );
    }
    if (typeof rightSideX === 'number' && rightSideX <= 0) {
      issues.push(
        `dimensions.rightSideX должен быть > 0 (правый борт в X+, получено: ${rightSideX})`
      );
    }

    if (
      typeof frontAxleZ === 'number' &&
      typeof rearAxleZ === 'number' &&
      typeof wheelbase === 'number'
    ) {
      const computedWheelbase = rearAxleZ - frontAxleZ;
      if (Math.abs(computedWheelbase - wheelbase) > GEOM_EPS) {
        issues.push(
          `Несовпадение колёсной базы: rearAxleZ - frontAxleZ = ${computedWheelbase.toFixed(3)}, а dimensions.wheelbase = ${wheelbase}`
        );
      }
    }

    if (
      typeof frontAxleZ === 'number' &&
      typeof rearAxleZ === 'number' &&
      typeof frontOverhang === 'number' &&
      typeof rearOverhang === 'number' &&
      typeof length === 'number'
    ) {
      const computedLength = rearAxleZ + rearOverhang - (frontAxleZ - frontOverhang);
      if (Math.abs(computedLength - length) > GEOM_EPS) {
        issues.push(
          `Несовпадение длины: (rearAxleZ + rearOverhang) - (frontAxleZ - frontOverhang) = ${computedLength.toFixed(3)}, а dimensions.length = ${length}`
        );
      }
    }

    if (
      typeof leftSideX === 'number' &&
      typeof rightSideX === 'number' &&
      typeof width === 'number'
    ) {
      const computedWidth = rightSideX - leftSideX;
      if (Math.abs(computedWidth - width) > GEOM_EPS) {
        issues.push(
          `Несовпадение ширины: rightSideX - leftSideX = ${computedWidth.toFixed(3)}, а dimensions.width = ${width}`
        );
      }
    }

    if (
      typeof floorHeight === 'number' &&
      typeof roofHeight === 'number' &&
      typeof height === 'number'
    ) {
      if (floorHeight >= roofHeight) {
        issues.push('dimensions.floorHeight должен быть < dimensions.roofHeight');
      }
      if (roofHeight > height + GEOM_EPS) {
        issues.push('dimensions.roofHeight не может превышать dimensions.height');
      }
    }

    if (
      typeof comY === 'number' &&
      typeof roofHeight === 'number' &&
      (comY <= 0 || comY >= roofHeight - 0.5)
    ) {
      issues.push(
        `dimensions.centerOfMassY (${comY}) должен быть в диапазоне (0, roofHeight - 0.5 = ${(roofHeight - 0.5).toFixed(2)})`
      );
    }
  }

  const mass = raw['mass'];
  if (!isRecord(mass)) {
    issues.push('mass обязателен');
  } else {
    assertFinitePositive(mass['emptyMassKg'], 'mass.emptyMassKg', issues);
    assertFinitePositive(mass['maxPassengerMassKg'], 'mass.maxPassengerMassKg', issues);
    if (assertVec3(mass['inertiaDiagonal'], 'mass.inertiaDiagonal', issues)) {
      const inDiag = mass['inertiaDiagonal'];
      assertFinitePositive(inDiag.x, 'mass.inertiaDiagonal.x', issues);
      assertFinitePositive(inDiag.y, 'mass.inertiaDiagonal.y', issues);
      assertFinitePositive(inDiag.z, 'mass.inertiaDiagonal.z', issues);
    }
  }

  const wheelsRaw = raw['wheels'];
  if (!Array.isArray(wheelsRaw) || wheelsRaw.length !== 4) {
    issues.push('wheels должен содержать ровно 4 колеса (2 передних + 2 задних)');
  } else if (isRecord(dim)) {
    const seen = new Set<string>();
    const byKey = new Map<string, WheelConfig>();

    for (let i = 0; i < wheelsRaw.length; i++) {
      const w = wheelsRaw[i];
      if (!isRecord(w)) {
        issues.push(`wheels[${i}] должен быть объектом`);
        continue;
      }
      const side = w['side'];
      const axle = w['axle'];
      if (side !== 'left' && side !== 'right') {
        issues.push(`wheels[${i}].side должен быть 'left' или 'right'`);
      }
      if (axle !== 'front' && axle !== 'rear') {
        issues.push(`wheels[${i}].axle должен быть 'front' или 'rear'`);
      }
      if (typeof w['id'] !== 'string' || w['id'].length === 0) {
        issues.push(`wheels[${i}].id обязателен`);
      }
      assertFinitePositive(w['radius'], `wheels[${i}].radius`, issues);
      assertFinitePositive(w['width'], `wheels[${i}].width`, issues);
      assertFinitePositive(
        w['suspensionRestLengthM'],
        `wheels[${i}].suspensionRestLengthM`,
        issues
      );
      assertFinitePositive(w['suspensionStiffness'], `wheels[${i}].suspensionStiffness`, issues);
      assertFinitePositive(
        w['suspensionDampingCompression'],
        `wheels[${i}].suspensionDampingCompression`,
        issues
      );
      assertFinitePositive(
        w['suspensionDampingRebound'],
        `wheels[${i}].suspensionDampingRebound`,
        issues
      );
      assertFinitePositive(
        w['maxSuspensionTravelM'],
        `wheels[${i}].maxSuspensionTravelM`,
        issues
      );
      assertFinitePositive(w['maxSuspensionForceN'], `wheels[${i}].maxSuspensionForceN`, issues);
      assertFinitePositive(w['frictionSlip'], `wheels[${i}].frictionSlip`, issues);

      if (assertVec3(w['position'], `wheels[${i}].position`, issues)) {
        const pos = w['position'];
        if (side === 'left' && pos.x >= 0) {
          issues.push(`wheels[${i}] (side='left') обязан иметь position.x < 0, получено ${pos.x}`);
        }
        if (side === 'right' && pos.x <= 0) {
          issues.push(`wheels[${i}] (side='right') обязан иметь position.x > 0, получено ${pos.x}`);
        }
        if (axle === 'front' && pos.z >= 0) {
          issues.push(
            `wheels[${i}] (axle='front') обязан иметь position.z < 0, получено ${pos.z}`
          );
        }
        if (axle === 'rear' && pos.z <= 0) {
          issues.push(
            `wheels[${i}] (axle='rear') обязан иметь position.z > 0, получено ${pos.z}`
          );
        }
        if (
          axle === 'front' &&
          typeof dim['frontAxleZ'] === 'number' &&
          Math.abs(pos.z - dim['frontAxleZ']) > GEOM_EPS
        ) {
          issues.push(
            `wheels[${i}].position.z (${pos.z}) не совпадает с dimensions.frontAxleZ (${dim['frontAxleZ']})`
          );
        }
        if (
          axle === 'rear' &&
          typeof dim['rearAxleZ'] === 'number' &&
          Math.abs(pos.z - dim['rearAxleZ']) > GEOM_EPS
        ) {
          issues.push(
            `wheels[${i}].position.z (${pos.z}) не совпадает с dimensions.rearAxleZ (${dim['rearAxleZ']})`
          );
        }
        if (
          typeof w['width'] === 'number' &&
          typeof dim['leftSideX'] === 'number' &&
          typeof dim['rightSideX'] === 'number'
        ) {
          const halfW = w['width'] * 0.5;
          if (pos.x - halfW < dim['leftSideX'] - GEOM_EPS) {
            issues.push(`wheels[${i}] выходит за левый габарит кузова (leftSideX)`);
          }
          if (pos.x + halfW > dim['rightSideX'] + GEOM_EPS) {
            issues.push(`wheels[${i}] выходит за правый габарит кузова (rightSideX)`);
          }
        }
      }

      if ((side === 'left' || side === 'right') && (axle === 'front' || axle === 'rear')) {
        const key = `${axle}_${side}`;
        if (seen.has(key)) {
          issues.push(`Дублируется колесо ${key}`);
        } else {
          seen.add(key);
          byKey.set(key, w as unknown as WheelConfig);
        }
      }
    }

    const fl = byKey.get('front_left');
    const fr = byKey.get('front_right');
    if (fl && fr && typeof dim['frontTrackWidth'] === 'number') {
      const computedFrontTrack = fr.position.x - fl.position.x;
      if (Math.abs(computedFrontTrack - dim['frontTrackWidth']) > GEOM_EPS) {
        issues.push(
          `Передняя колея: right.x - left.x = ${computedFrontTrack.toFixed(3)}, а frontTrackWidth = ${dim['frontTrackWidth']}`
        );
      }
    }

    const rl = byKey.get('rear_left');
    const rr = byKey.get('rear_right');
    if (rl && rr && typeof dim['rearTrackWidth'] === 'number') {
      const computedRearTrack = rr.position.x - rl.position.x;
      if (Math.abs(computedRearTrack - dim['rearTrackWidth']) > GEOM_EPS) {
        issues.push(
          `Задняя колея: right.x - left.x = ${computedRearTrack.toFixed(3)}, а rearTrackWidth = ${dim['rearTrackWidth']}`
        );
      }
    }
  }

  const drivetrain = raw['drivetrain'];
  if (!isRecord(drivetrain)) {
    issues.push('drivetrain обязателен');
  } else {
    assertFinitePositive(drivetrain['maxMotorTorqueNm'], 'drivetrain.maxMotorTorqueNm', issues);
    assertFinitePositive(drivetrain['maxPowerKw'], 'drivetrain.maxPowerKw', issues);
    assertFinitePositive(drivetrain['maxSpeedKmh'], 'drivetrain.maxSpeedKmh', issues);
    assertFinitePositive(
      drivetrain['maxReverseSpeedKmh'],
      'drivetrain.maxReverseSpeedKmh',
      issues
    );
    assertFinitePositive(drivetrain['gearRatio'], 'drivetrain.gearRatio', issues);
    assertFinitePositive(
      drivetrain['throttleRiseRatePerSec'],
      'drivetrain.throttleRiseRatePerSec',
      issues
    );
    assertFinitePositive(
      drivetrain['throttleFallRatePerSec'],
      'drivetrain.throttleFallRatePerSec',
      issues
    );
    assertFinitePositive(drivetrain['regenMaxTorqueNm'], 'drivetrain.regenMaxTorqueNm', issues);
    assertFinitePositive(drivetrain['regenMinSpeedMps'], 'drivetrain.regenMinSpeedMps', issues);
  }

  const brakes = raw['brakes'];
  if (!isRecord(brakes)) {
    issues.push('brakes обязателен');
  } else {
    assertFinitePositive(brakes['maxPneumaticTorqueNm'], 'brakes.maxPneumaticTorqueNm', issues);
    assertFinitePositive(
      brakes['pneumaticBuildDelaySec'],
      'brakes.pneumaticBuildDelaySec',
      issues
    );
    assertFinitePositive(
      brakes['pneumaticReleaseDelaySec'],
      'brakes.pneumaticReleaseDelaySec',
      issues
    );
    assertFinitePositive(brakes['maxPressureBar'], 'brakes.maxPressureBar', issues);
    assertFinitePositive(brakes['handbrakeTorqueNm'], 'brakes.handbrakeTorqueNm', issues);
  }

  const steering = raw['steering'];
  if (!isRecord(steering)) {
    issues.push('steering обязателен');
  } else {
    assertFinitePositive(steering['maxSteerAngleRad'], 'steering.maxSteerAngleRad', issues);
    assertFinitePositive(steering['steerSpeedRadPerSec'], 'steering.steerSpeedRadPerSec', issues);
    const exp = steering['nonLinearityExponent'];
    if (assertFinitePositive(exp, 'steering.nonLinearityExponent', issues) && exp < 1) {
      issues.push('steering.nonLinearityExponent должен быть >= 1');
    }
    const hsFactor = steering['highSpeedReductionFactor'];
    if (assertFiniteNumber(hsFactor, 'steering.highSpeedReductionFactor', issues)) {
      if (hsFactor < 0 || hsFactor >= 1) {
        issues.push('steering.highSpeedReductionFactor должен быть в [0, 1)');
      }
    }
  }

  const cabin = raw['cabin'];
  if (!isRecord(cabin)) {
    issues.push('cabin обязателен');
  } else {
    if (assertVec3(cabin['driverSeat'], 'cabin.driverSeat', issues)) {
      const seat = cabin['driverSeat'];
      if (seat.x >= 0) {
        issues.push(
          `cabin.driverSeat.x должен быть < 0 (место водителя слева), получено: ${seat.x}`
        );
      }
      if (seat.z >= 0) {
        issues.push(
          `cabin.driverSeat.z должен быть < 0 (кабина спереди в Z-), получено: ${seat.z}`
        );
      }
    }
    const doors = cabin['doors'];
    if (!Array.isArray(doors) || doors.length === 0) {
      issues.push('cabin.doors должен содержать хотя бы 1 дверь');
    } else {
      for (let i = 0; i < doors.length; i++) {
        const d = doors[i];
        if (!isRecord(d)) {
          issues.push(`cabin.doors[${i}] должен быть объектом`);
          continue;
        }
        if (typeof d['id'] !== 'string' || d['id'].length === 0) {
          issues.push(`cabin.doors[${i}].id обязателен`);
        }
        if (assertVec3(d['position'], `cabin.doors[${i}].position`, issues)) {
          if (d['position'].x <= 0) {
            issues.push(
              `cabin.doors[${i}].position.x должен быть > 0 (двери строго на правом борту), получено: ${d['position'].x}`
            );
          }
        }
        assertFinitePositive(d['width'], `cabin.doors[${i}].width`, issues);
        assertFinitePositive(d['height'], `cabin.doors[${i}].height`, issues);
        assertFinitePositive(d['openDurationSec'], `cabin.doors[${i}].openDurationSec`, issues);
        assertFinitePositive(d['closeDurationSec'], `cabin.doors[${i}].closeDurationSec`, issues);
      }
    }
  }

  const poles = raw['poles'];
  if (!isRecord(poles)) {
    issues.push('poles обязателен');
  } else {
    const okLeft = assertVec3(poles['leftBase'], 'poles.leftBase', issues);
    const okRight = assertVec3(poles['rightBase'], 'poles.rightBase', issues);
    assertFinitePositive(poles['poleLengthM'], 'poles.poleLengthM', issues);
    assertFinitePositive(poles['shoeMassKg'], 'poles.shoeMassKg', issues);
    assertFinitePositive(poles['nominalWireHeightM'], 'poles.nominalWireHeightM', issues);
    assertFinitePositive(poles['upwardSpringForceN'], 'poles.upwardSpringForceN', issues);
    assertFinitePositive(
      poles['lateralCenteringStiffnessNmPerRad'],
      'poles.lateralCenteringStiffnessNmPerRad',
      issues
    );
    assertFinitePositive(
      poles['lateralDampingNmsPerRad'],
      'poles.lateralDampingNmsPerRad',
      issues
    );
    assertFinitePositive(poles['maxYawDeviationRad'], 'poles.maxYawDeviationRad', issues);
    assertFinitePositive(
      poles['maxLateralDisplacementM'],
      'poles.maxLateralDisplacementM',
      issues
    );
    assertFinitePositive(poles['reattachDurationSec'], 'poles.reattachDurationSec', issues);

    if (okLeft) {
      const lb = poles['leftBase'] as { x: number; y: number; z: number };
      if (lb.x >= 0) {
        issues.push(`poles.leftBase.x должен быть < 0 (левая штанга в X-), получено: ${lb.x}`);
      }
      if (isRecord(dim) && typeof dim['roofHeight'] === 'number' && lb.y < dim['roofHeight']) {
        issues.push('poles.leftBase.y должен быть >= dimensions.roofHeight');
      }
    }
    if (okRight) {
      const rb = poles['rightBase'] as { x: number; y: number; z: number };
      if (rb.x <= 0) {
        issues.push(`poles.rightBase.x должен быть > 0 (правая штанга в X+), получено: ${rb.x}`);
      }
      if (isRecord(dim) && typeof dim['roofHeight'] === 'number' && rb.y < dim['roofHeight']) {
        issues.push('poles.rightBase.y должен быть >= dimensions.roofHeight');
      }
    }
    if (
      okLeft &&
      okRight &&
      typeof poles['nominalWireHeightM'] === 'number' &&
      typeof poles['poleLengthM'] === 'number'
    ) {
      const lb = poles['leftBase'] as { y: number };
      const rb = poles['rightBase'] as { y: number };
      const maxBaseY = Math.max(lb.y, rb.y);
      const minBaseY = Math.min(lb.y, rb.y);
      if (poles['nominalWireHeightM'] <= maxBaseY) {
        issues.push('poles.nominalWireHeightM должен быть выше оснований штанг');
      }
      if (poles['poleLengthM'] <= poles['nominalWireHeightM'] - minBaseY) {
        issues.push('poles.poleLengthM слишком мала и не достаёт до nominalWireHeightM');
      }
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('trolleybus', issues);
  }

  return raw as unknown as TrolleybusConfig;
}
