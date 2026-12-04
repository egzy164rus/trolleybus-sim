import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validateTrolleybusConfig } from '@config/index';
import { BrakesSubsystem } from '@core/vehicle/brakes';
import { DrivetrainSubsystem } from '@core/vehicle/drivetrain';
import { SteeringSubsystem } from '@core/vehicle/steering';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);

describe('core vehicle subsystems (no Rapier)', () => {
  it('drivetrain: applies smooth throttle lag and cuts torque when hasTractionPower=false', () => {
    const dt = 1 / 120;
    const drive = new DrivetrainSubsystem(ziu9.drivetrain, 0.51);

    const out1 = drive.step(dt, 1, 0, false, 0);
    // Через 1/120 с тяга ещё не вышла на максимум (плавная задержка ТЭД).
    expect(out1.driveForceN).toBeGreaterThan(0);
    expect(out1.motorTorqueNm).toBeLessThan(ziu9.drivetrain.maxMotorTorqueNm * 0.1);

    for (let i = 0; i < 120; i++) {
      drive.step(dt, 1, 0, false, 1.0);
    }
    const outFull = drive.step(dt, 1, 0, false, 1.0);
    expect(outFull.motorTorqueNm).toBeGreaterThan(ziu9.drivetrain.maxMotorTorqueNm * 0.9);

    drive.setTractionPower(false);
    for (let i = 0; i < 60; i++) {
      drive.step(dt, 1, 0, false, 5.0);
    }
    const outNoPower = drive.step(dt, 1, 0, false, 5.0);
    expect(outNoPower.hasTractionPower).toBe(false);
    expect(outNoPower.driveForceN).toBe(0);
    expect(outNoPower.regenBrakeForceN).toBe(0);
  });

  it('brakes: builds pneumatic pressure & effectiveBrake over pneumaticBuildDelaySec', () => {
    const dt = 1 / 120;
    const brakes = new BrakesSubsystem(ziu9.brakes);
    const delay = ziu9.brakes.pneumaticBuildDelaySec;

    // Половина времени задержки: давление и effectiveBrake около 0.5 (не мгновенно 1.0!).
    const halfSteps = Math.round((delay * 0.5) / dt);
    let midOut = brakes.step(dt, 1, false);
    for (let i = 1; i < halfSteps; i++) {
      midOut = brakes.step(dt, 1, false);
    }
    expect(midOut.effectiveBrake).toBeGreaterThan(0.35);
    expect(midOut.effectiveBrake).toBeLessThan(0.65);
    expect(midOut.pneumaticPressureBar).toBeCloseTo(
      midOut.effectiveBrake * ziu9.brakes.maxPressureBar,
      4
    );

    // Полное время задержки (+ небольшой запас 1 шаг): effectiveBrake выходит на 1.0.
    const restSteps = Math.ceil((delay * 0.55) / dt);
    let fullOut = midOut;
    for (let i = 0; i < restSteps; i++) {
      fullOut = brakes.step(dt, 1, false);
    }
    expect(fullOut.effectiveBrake).toBeCloseTo(1, 5);
    expect(fullOut.pneumaticPressureBar).toBeCloseTo(ziu9.brakes.maxPressureBar, 5);
  });

  it('steering: non-linear curve gives steerAngle < 0.5 * maxSteerAngle at steerNorm=0.5', () => {
    expect(ziu9.steering.nonLinearityExponent).toBeGreaterThan(1);
    const dt = 1 / 120;
    const steering = new SteeringSubsystem(ziu9.steering, ziu9.drivetrain.maxSpeedKmh);

    let angle = 0;
    for (let i = 0; i < 240; i++) {
      angle = steering.step(dt, 0.5, 0);
    }

    expect(angle).toBeGreaterThan(0);
    expect(angle).toBeLessThan(0.5 * ziu9.steering.maxSteerAngleRad);
  });
});
