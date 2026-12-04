import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ConfigValidationError,
  validateCatenaryConfig,
  validateCityMapConfig,
  validateRoadsideConfig,
  validateRouteConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');

function cloneJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8')) as T;
}

describe('Runtime config invariant validators (anti-mirroring & geometry)', () => {
  it('accepts valid ziu9.example.json', () => {
    const raw = cloneJson('configs/vehicles/ziu9.example.json');
    const cfg = validateTrolleybusConfig(raw);
    expect(cfg.id).toBe('ziu-682');
    expect(cfg.poles.leftBase.x).toBeLessThan(0);
    expect(cfg.poles.rightBase.x).toBeGreaterThan(0);
    expect(cfg.cabin.driverSeat.x).toBeLessThan(0);
    expect(cfg.cabin.doors.every((d) => d.position.x > 0)).toBe(true);
  });

  it('rejects mirrored driverSeat (x > 0)', () => {
    const raw = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    const cabin = raw['cabin'] as Record<string, unknown>;
    (cabin['driverSeat'] as { x: number }).x = 0.78;
    expect(() => validateTrolleybusConfig(raw)).toThrow(ConfigValidationError);
  });

  it('rejects door on left side (x < 0)', () => {
    const raw = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    const cabin = raw['cabin'] as { doors: Array<{ position: { x: number } }> };
    cabin.doors[0]!.position.x = -1.25;
    expect(() => validateTrolleybusConfig(raw)).toThrow(ConfigValidationError);
  });

  it('rejects swapped left/right poles', () => {
    const raw = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    const poles = raw['poles'] as { leftBase: { x: number }; rightBase: { x: number } };
    poles.leftBase.x = 0.32;
    poles.rightBase.x = -0.32;
    expect(() => validateTrolleybusConfig(raw)).toThrow(ConfigValidationError);
  });

  it('rejects mismatched length / overhangs / wheelbase / width', () => {
    const rawLen = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    (rawLen['dimensions'] as { length: number }).length = 12.5;
    expect(() => validateTrolleybusConfig(rawLen)).toThrow(ConfigValidationError);

    const rawWidth = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    (rawWidth['dimensions'] as { width: number }).width = 2.8;
    expect(() => validateTrolleybusConfig(rawWidth)).toThrow(ConfigValidationError);

    const rawBase = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    (rawBase['dimensions'] as { wheelbase: number }).wheelbase = 5.5;
    expect(() => validateTrolleybusConfig(rawBase)).toThrow(ConfigValidationError);
  });

  it('rejects wheel with wrong side X sign', () => {
    const raw = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    const wheels = raw['wheels'] as Array<{ side: string; position: { x: number } }>;
    wheels[0]!.position.x = 1.02;
    expect(() => validateTrolleybusConfig(raw)).toThrow(ConfigValidationError);
  });

  it('accepts valid test-wire.json', () => {
    const raw = cloneJson('configs/catenary/test-wire.json');
    const cfg = validateCatenaryConfig(raw);
    expect(cfg.switches[0]?.switchMode).toBe('currentDraw');
    expect(cfg.switches[0]?.branchSide).toBe('right');
  });

  it('rejects mirrored catenary switch (branchSide=left but geometry branches right)', () => {
    const raw = cloneJson<{
      switches: Array<{ branchSide: string }>;
    }>('configs/catenary/test-wire.json');
    raw.switches[0]!.branchSide = 'left';
    expect(() => validateCatenaryConfig(raw)).toThrow(ConfigValidationError);
  });

  it('accepts northbound switch with branchSide=left going to -X', () => {
    const raw = cloneJson<{
      switches: Array<{
        branchSide: string;
        inputNode: { x: number; y: number; z: number };
        splitNode: { x: number; y: number; z: number };
        mainBranchEnd: { x: number; y: number; z: number };
        branchEnd: { x: number; y: number; z: number };
      }>;
    }>('configs/catenary/test-wire.json');
    raw.switches[0]!.branchSide = 'left';
    raw.switches[0]!.inputNode = { x: 0, y: 5.7, z: -240 };
    raw.switches[0]!.splitNode = { x: 0, y: 5.7, z: -250 };
    raw.switches[0]!.mainBranchEnd = { x: 0, y: 5.7, z: -300 };
    raw.switches[0]!.branchEnd = { x: -18, y: 5.7, z: -295 };
    const cfg = validateCatenaryConfig(raw);
    expect(cfg.switches[0]?.branchSide).toBe('left');
  });

  it('accepts southbound (+Z) switch with branchSide=left going to +X (East)', () => {
    const raw = cloneJson<{
      switches: Array<{
        branchSide: string;
        inputNode: { x: number; y: number; z: number };
        splitNode: { x: number; y: number; z: number };
        mainBranchEnd: { x: number; y: number; z: number };
        branchEnd: { x: number; y: number; z: number };
      }>;
    }>('configs/catenary/test-wire.json');
    raw.switches[0]!.branchSide = 'left';
    raw.switches[0]!.inputNode = { x: 0, y: 5.7, z: 0 };
    raw.switches[0]!.splitNode = { x: 0, y: 5.7, z: 10 };
    raw.switches[0]!.mainBranchEnd = { x: 0, y: 5.7, z: 60 };
    // При движении на юг (+Z) поворот влево по ходу — это на восток (+X)
    raw.switches[0]!.branchEnd = { x: 18, y: 5.7, z: 55 };
    const cfg = validateCatenaryConfig(raw);
    expect(cfg.switches[0]?.branchSide).toBe('left');
  });

  it('rejects northbound switch with branchSide=right when branch goes to -X', () => {
    const raw = cloneJson<{
      switches: Array<{
        branchSide: string;
        inputNode: { x: number; y: number; z: number };
        splitNode: { x: number; y: number; z: number };
        mainBranchEnd: { x: number; y: number; z: number };
        branchEnd: { x: number; y: number; z: number };
      }>;
    }>('configs/catenary/test-wire.json');
    raw.switches[0]!.branchSide = 'right';
    raw.switches[0]!.inputNode = { x: 0, y: 5.7, z: -240 };
    raw.switches[0]!.splitNode = { x: 0, y: 5.7, z: -250 };
    raw.switches[0]!.mainBranchEnd = { x: 0, y: 5.7, z: -300 };
    raw.switches[0]!.branchEnd = { x: -18, y: 5.7, z: -295 };
    expect(() => validateCatenaryConfig(raw)).toThrow(ConfigValidationError);
  });

  it('rejects collinear catenary switch (delta ≈ 0)', () => {
    const raw = cloneJson<{
      switches: Array<{
        branchSide: string;
        inputNode: { x: number; y: number; z: number };
        splitNode: { x: number; y: number; z: number };
        mainBranchEnd: { x: number; y: number; z: number };
        branchEnd: { x: number; y: number; z: number };
      }>;
    }>('configs/catenary/test-wire.json');
    raw.switches[0]!.branchSide = 'right';
    raw.switches[0]!.inputNode = { x: 0, y: 5.7, z: -240 };
    raw.switches[0]!.splitNode = { x: 0, y: 5.7, z: -250 };
    raw.switches[0]!.mainBranchEnd = { x: 0, y: 5.7, z: -300 };
    raw.switches[0]!.branchEnd = { x: 0, y: 5.7, z: -290 };
    expect(() => validateCatenaryConfig(raw)).toThrow(ConfigValidationError);
  });

  it('rejects centerOfMassY >= roofHeight - 0.5 and mismatched axle Z sign', () => {
    const rawCom = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    (rawCom['dimensions'] as { centerOfMassY: number }).centerOfMassY = 2.9;
    expect(() => validateTrolleybusConfig(rawCom)).toThrow(ConfigValidationError);

    const rawWheelZ = cloneJson<Record<string, unknown>>('configs/vehicles/ziu9.example.json');
    const wheels = rawWheelZ['wheels'] as Array<{ position: { z: number } }>;
    wheels[0]!.position.z = 1.5; // front wheel with z > 0
    expect(() => validateTrolleybusConfig(rawWheelZ)).toThrow(ConfigValidationError);
  });

  it('accepts valid sim-settings.json and rejects fixedHz outside [120..240]', () => {
    const raw = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    const cfg = validateSimSettingsConfig(raw);
    expect(cfg.fixedHz).toBe(120);

    raw['fixedHz'] = 60;
    expect(() => validateSimSettingsConfig(raw)).toThrow(ConfigValidationError);
  });

  it('accepts valid switchTraversal thresholds/speeds and sound config, rejects invalid values', () => {
    const cfg = validateSimSettingsConfig(cloneJson('configs/sim-settings.json'));
    expect(cfg.switchTraversal).toEqual({
      lateralToleranceM: 0.35,
      branchSelectThresholdM: 0.12,
      minSpeedMps: 1.0,
      maxSpeedMps: 12.0,
      crossingZoneM: 0.5,
      derailCooldownS: 2.0
    });
    expect(cfg.sound).toEqual({ enabled: true });

    const withoutSound = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    delete withoutSound['sound'];
    expect(validateSimSettingsConfig(withoutSound).sound).toEqual({ enabled: true });

    const badSoundType = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    badSoundType['sound'] = { enabled: 'yes' };
    expect(() => validateSimSettingsConfig(badSoundType)).toThrow(ConfigValidationError);

    const badThreshold = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (badThreshold['switchTraversal'] as { branchSelectThresholdM: number }).branchSelectThresholdM =
      0.4;
    expect(() => validateSimSettingsConfig(badThreshold)).toThrow(ConfigValidationError);

    const badSpeed = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (badSpeed['switchTraversal'] as { maxSpeedMps: number }).maxSpeedMps = 0.5;
    expect(() => validateSimSettingsConfig(badSpeed)).toThrow(ConfigValidationError);
  });

  it('accepts sim-settings with valid crossingZoneM and rejects 0, -1, 5.0, >= lockDistanceM', () => {
    const cfg = validateSimSettingsConfig(cloneJson('configs/sim-settings.json'));
    expect(cfg.switchTraversal?.crossingZoneM).toBe(0.5);

    const withoutCrossingZone = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    delete (withoutCrossingZone['switchTraversal'] as Record<string, unknown>)['crossingZoneM'];
    expect(validateSimSettingsConfig(withoutCrossingZone).switchTraversal?.crossingZoneM).toBe(
      0.5
    );

    const zeroCrossingZone = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (zeroCrossingZone['switchTraversal'] as { crossingZoneM: number }).crossingZoneM = 0;
    expect(() => validateSimSettingsConfig(zeroCrossingZone)).toThrow(
      /switchTraversal\.crossingZoneM должно быть конечным числом > 0 \(получено: 0\)/
    );

    const negCrossingZone = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (negCrossingZone['switchTraversal'] as { crossingZoneM: number }).crossingZoneM = -1;
    expect(() => validateSimSettingsConfig(negCrossingZone)).toThrow(ConfigValidationError);

    const hugeCrossingZone = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (hugeCrossingZone['switchTraversal'] as { crossingZoneM: number }).crossingZoneM = 5.0;
    expect(() => validateSimSettingsConfig(hugeCrossingZone)).toThrow(ConfigValidationError);

    const lockedCrossingZone = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (
      lockedCrossingZone['switchTraversal'] as { lockDistanceM?: number; crossingZoneM: number }
    ).lockDistanceM = 1.0;
    (lockedCrossingZone['switchTraversal'] as { crossingZoneM: number }).crossingZoneM = 1.5;
    expect(() => validateSimSettingsConfig(lockedCrossingZone)).toThrow(ConfigValidationError);
  });

  it('accepts valid stops.json and rejects left-side stops (anti-mirroring)', () => {
    const raw = cloneJson<{ stops: Array<{ side: string }> }>('configs/stops.json');
    const cfg = validateStopsConfig(raw);
    expect(cfg.stops[0]?.side).toBe('right');
    expect(cfg.stops[0]?.position.x).toBeGreaterThan(0);

    raw.stops[0]!.side = 'left';
    expect(() => validateStopsConfig(raw)).toThrow(ConfigValidationError);
  });

  it('accepts valid route-1.json and rejects mismatched terminalStopId or non-monotonic schedule', () => {
    const stopsCfg = validateStopsConfig(cloneJson('configs/stops.json'));
    const raw = cloneJson<{
      terminalStopId: string;
      stops: Array<{ stopId: string; scheduledTimeSec: number }>;
    }>('configs/routes/route-1.json');
    const route = validateRouteConfig(raw, stopsCfg);
    expect(route.terminalStopId).toBe('stop_terminal');
    expect(route.stops).toHaveLength(3);

    const badTerminal = cloneJson<typeof raw>('configs/routes/route-1.json');
    badTerminal.terminalStopId = 'stop_1';
    expect(() => validateRouteConfig(badTerminal, stopsCfg)).toThrow(ConfigValidationError);

    const badTime = cloneJson<typeof raw>('configs/routes/route-1.json');
    badTime.stops[1]!.scheduledTimeSec = 10;
    expect(() => validateRouteConfig(badTime, stopsCfg)).toThrow(ConfigValidationError);
  });

  it('accepts valid roadside.json and graphics.roadsideBudget, rejects zero/negative/excessive budgets', () => {
    const roadsideCfg = validateRoadsideConfig(cloneJson('configs/roadside.json'));
    expect(roadsideCfg.seed).toBe(68201);
    expect(roadsideCfg.zones).toHaveLength(1);

    const sim = validateSimSettingsConfig(cloneJson('configs/sim-settings.json'));
    expect(sim.graphics?.debugHud).toBe(false);
    expect(sim.graphics?.roadside).toBe(false);

    const debugRoadsideSim = validateSimSettingsConfig(
      cloneJson('configs/sim-settings.debug-roadside.json')
    );
    expect(debugRoadsideSim.graphics?.debugHud).toBe(true);
    expect(debugRoadsideSim.graphics?.roadside).toBe(true);
    expect(sim.graphics?.roadsideBudget).toEqual({
      maxInstancesPerCategory: 600,
      maxDrawCalls: 12,
      maxTotalInstances: 1500
    });

    // Дефолты подставляются при отсутствии graphics.roadside / graphics.roadsideBudget
    const withoutRoadside = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    const graphics = withoutRoadside['graphics'] as Record<string, unknown>;
    delete graphics['roadside'];
    delete graphics['roadsideBudget'];
    const normalized = validateSimSettingsConfig(withoutRoadside);
    expect(normalized.graphics?.roadside).toBe(false);
    expect(normalized.graphics?.roadsideBudget).toEqual({
      maxInstancesPerCategory: 600,
      maxDrawCalls: 12,
      maxTotalInstances: 1500
    });

    // Отрицательные / нулевые бюджеты отвергаются
    const zeroBudget = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    ((zeroBudget['graphics'] as Record<string, unknown>)['roadsideBudget'] as Record<string, number>)[
      'maxTotalInstances'
    ] = 0;
    expect(() => validateSimSettingsConfig(zeroBudget)).toThrow(ConfigValidationError);

    const negBudget = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    ((negBudget['graphics'] as Record<string, unknown>)['roadsideBudget'] as Record<string, number>)[
      'maxDrawCalls'
    ] = -5;
    expect(() => validateSimSettingsConfig(negBudget)).toThrow(ConfigValidationError);

    // Превышение верхних пределов отвергается с явным сообщением
    const tooManyDrawCalls = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (
      (tooManyDrawCalls['graphics'] as Record<string, unknown>)['roadsideBudget'] as Record<
        string,
        number
      >
    )['maxDrawCalls'] = 21;
    expect(() => validateSimSettingsConfig(tooManyDrawCalls)).toThrow(
      /graphics\.roadsideBudget\.maxDrawCalls превышает допустимый предел 20/
    );

    const tooManyTotal = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (
      (tooManyTotal['graphics'] as Record<string, unknown>)['roadsideBudget'] as Record<
        string,
        number
      >
    )['maxTotalInstances'] = 5001;
    expect(() => validateSimSettingsConfig(tooManyTotal)).toThrow(
      /graphics\.roadsideBudget\.maxTotalInstances превышает допустимый предел 5000/
    );

    const tooManyPerCategory = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (
      (tooManyPerCategory['graphics'] as Record<string, unknown>)['roadsideBudget'] as Record<
        string,
        number
      >
    )['maxInstancesPerCategory'] = 2001;
    expect(() => validateSimSettingsConfig(tooManyPerCategory)).toThrow(
      /graphics\.roadsideBudget\.maxInstancesPerCategory превышает допустимый предел 2000/
    );
  });

  it('accepts valid city-map.json and graphics.cityRoads, rejects broken stop roadId or invalid depot/zone', () => {
    const cityMap = validateCityMapConfig(cloneJson('configs/city-map.json'));
    expect(cityMap.zones.length).toBeGreaterThanOrEqual(5);
    expect(cityMap.depots.length).toBe(4);
    expect(cityMap.roads.length).toBeGreaterThanOrEqual(10);
    expect(cityMap.stops.length).toBeGreaterThanOrEqual(30);

    const sim = validateSimSettingsConfig(cloneJson('configs/sim-settings.json'));
    expect(sim.graphics?.cityRoads).toBe(false);
    expect(sim.graphics?.cityDetails).toBe(false);

    const debugCity = validateSimSettingsConfig(cloneJson('configs/sim-settings.debug-city.json'));
    expect(debugCity.graphics?.roadside).toBe(true);
    expect(debugCity.graphics?.cityRoads).toBe(true);
    expect(debugCity.graphics?.cityDetails).toBe(true);
    expect(debugCity.graphics?.debugHud).toBe(true);

    const badDetails = cloneJson<Record<string, unknown>>('configs/sim-settings.json');
    (badDetails['graphics'] as Record<string, unknown>)['cityDetails'] = 'yes';
    expect(() => validateSimSettingsConfig(badDetails)).toThrow(ConfigValidationError);

    const badStopRoad = cloneJson<Record<string, unknown>>('configs/city-map.json');
    ((badStopRoad['stops'] as Array<Record<string, unknown>>)[0]!)['roadId'] = 'missing_road';
    expect(() => validateCityMapConfig(badStopRoad)).toThrow(ConfigValidationError);

    const badDepotRadius = cloneJson<Record<string, unknown>>('configs/city-map.json');
    ((badDepotRadius['depots'] as Array<Record<string, unknown>>)[0]!)['radius'] = -10;
    expect(() => validateCityMapConfig(badDepotRadius)).toThrow(ConfigValidationError);

    const badZoneType = cloneJson<Record<string, unknown>>('configs/city-map.json');
    ((badZoneType['zones'] as Array<Record<string, unknown>>)[0]!)['type'] = 'depot';
    expect(() => validateCityMapConfig(badZoneType)).toThrow(ConfigValidationError);
  });
});
