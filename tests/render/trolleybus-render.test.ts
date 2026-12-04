import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  type SimSettingsConfig,
  validateCatenaryConfig,
  validateSimSettingsConfig,
  validateStopsConfig,
  validateTrolleybusConfig
} from '@config/index';
import { type SimControlCommand, SimulationCore } from '@core/index';
import { TrolleybusRenderer } from '@render/index';
import { resolveShadowProfile } from '../../src/render/backend/renderer-factory';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);
const testWire = validateCatenaryConfig(
  JSON.parse(readFileSync(join(root, 'configs/catenary/test-wire.json'), 'utf8'))
);
const testStops = validateStopsConfig(
  JSON.parse(readFileSync(join(root, 'configs/stops.json'), 'utf8'))
);

const IDLE_CMD: SimControlCommand = {
  throttle: 0,
  brake: 0,
  steerNorm: 0,
  reverseGear: false,
  handbrake: true,
  doorCommand: 'none',
  reattachPoles: false,
  lowerPoles: false
};

describe('render/TrolleybusRenderer (groundY, wheel contact, cameras, zero-alloc update)', () => {
  it('places ground mesh strictly at simSettings.groundY (not +0.01) and wheels sit on road', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      expect(renderer.getGroundPlaneY()).toBe(simSettings.groundY);

      for (let i = 0; i < 240; i++) {
        core.step(IDLE_CMD);
      }
      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);

      // Каждое колесо визуально касается дороги на уровне groundY (не висит и не утопает).
      for (let w = 0; w < 4; w++) {
        const bottomY = renderer.getWheelBottomY(w);
        expect(Math.abs(bottomY - simSettings.groundY)).toBeLessThan(0.03);
      }
    } finally {
      renderer.dispose();
      core.dispose();
    }

    // Повторяем проверку с groundY = 5.
    const elevatedSettings: SimSettingsConfig = { ...simSettings, groundY: 5 };
    const core5 = new SimulationCore(ziu9, elevatedSettings);
    const renderer5 = new TrolleybusRenderer(null, ziu9, elevatedSettings);
    try {
      expect(renderer5.getGroundPlaneY()).toBe(5);
      for (let i = 0; i < 240; i++) {
        core5.step(IDLE_CMD);
      }
      const { prev, curr } = core5.getSnapshots();
      renderer5.update(prev, curr, 1.0);
      for (let w = 0; w < 4; w++) {
        const bottomY = renderer5.getWheelBottomY(w);
        expect(Math.abs(bottomY - 5)).toBeLessThan(0.03);
      }
    } finally {
      renderer5.dispose();
      core5.dispose();
    }
  });

  it('places left contact wire at X < 0 and right contact wire at X > 0 along -Z segment', () => {
    const core = new SimulationCore(ziu9, simSettings, testWire, 0, testStops);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings, testWire, testStops);
    try {
      expect(renderer.getCatenaryWireX('straight_north', 'left')).toBeLessThan(0);
      expect(renderer.getCatenaryWireX('straight_north', 'right')).toBeGreaterThan(0);
      expect(renderer.getCatenaryWireX('zigzag_north', 'left')).toBeLessThan(0);
      expect(renderer.getCatenaryWireX('zigzag_north', 'right')).toBeGreaterThan(0);
      expect(renderer.getCatenaryWireX('sw_right_01-branch', 'right')).toBeGreaterThan(0);
      expect(renderer.getStopPositionX('stop_1')).toBeGreaterThan(0);

      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      for (let i = 0; i < 1000; i++) {
        renderer.update(prev, curr, (i % 10) / 10);
      }
      expect(Number.isFinite(renderer.getWheelBottomY(0))).toBe(true);
      const closedDoorZ = renderer.getDoorLocalZ(0);

      // Проверяем сдвиг двери при openRatio = 1.
      const openSnap = {
        ...curr,
        doors: curr.doors.map((d) => ({ ...d, openRatio: 1 }))
      };
      renderer.update(openSnap, openSnap, 1.0);
      expect(renderer.getDoorLocalZ(0)).toBeGreaterThan(closedDoorZ + 0.5);

      // Проверяем цвет маркера splitNode на стрелке (neutral -> right orange -> left cyan).
      expect(renderer.getSwitchMarkerColorHex('sw_right_01')).toBe(0xfacc15);

      const rightSnap = {
        ...curr,
        switches: curr.switches.map((s) => ({ ...s, previewDirection: 'right' as const }))
      };
      renderer.update(prev, rightSnap, 1.0);
      expect(renderer.getSwitchMarkerColorHex('sw_right_01')).toBe(0xf97316);

      const leftSnap = {
        ...curr,
        switches: curr.switches.map((s) => ({ ...s, previewDirection: 'left' as const }))
      };
      renderer.update(prev, leftSnap, 1.0);
      expect(renderer.getSwitchMarkerColorHex('sw_right_01')).toBe(0x38bdf8);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  it('cycles through chase -> cockpit -> top-down camera modes', () => {
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      expect(renderer.getCameraMode()).toBe('chase');
      expect(renderer.cycleCameraMode()).toBe('cockpit');
      expect(renderer.cycleCameraMode()).toBe('top-down');
      expect(renderer.cycleCameraMode()).toBe('chase');
    } finally {
      renderer.dispose();
    }
  });

  it('runs 1000 consecutive update() calls cleanly without errors', () => {
    const core = new SimulationCore(ziu9, simSettings);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
    try {
      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      for (let i = 0; i < 1000; i++) {
        renderer.update(prev, curr, (i % 10) / 10);
      }
      expect(Number.isFinite(renderer.getWheelBottomY(0))).toBe(true);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });

  const hasPerfMemory =
    typeof performance !== 'undefined' &&
    'memory' in performance &&
    typeof (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory
      ?.usedJSHeapSize === 'number';

  it.skipIf(!hasPerfMemory)(
    'allocates < 1 KB usedJSHeapSize over 1000 consecutive update() calls in Chrome',
    () => {
      const core = new SimulationCore(ziu9, simSettings);
      const renderer = new TrolleybusRenderer(null, ziu9, simSettings);
      const perfMem = (performance as unknown as { memory: { usedJSHeapSize: number } }).memory;
      try {
        core.step(IDLE_CMD);
        const { prev, curr } = core.getSnapshots();

        for (let i = 0; i < 2000; i++) {
          renderer.update(prev, curr, 0.5);
        }

        const memBefore = perfMem.usedJSHeapSize;
        for (let i = 0; i < 1000; i++) {
          renderer.update(prev, curr, (i % 10) / 10);
        }
        const memAfter = perfMem.usedJSHeapSize;
        expect(memAfter - memBefore).toBeLessThan(1024);
      } finally {
        renderer.dispose();
        core.dispose();
      }
    }
  );

  it('parses public/models/trolleybus.glb, aligns -Z forward and Y=0 ground, and binds 4 wheels', async () => {
    const g = globalThis as unknown as {
      self?: unknown;
      createImageBitmap?: () => Promise<{ width: number; height: number; close: () => void }>;
    };
    g.self ??= globalThis;
    g.createImageBitmap ??= async () => ({ width: 1, height: 1, close: () => {} });

    const glbBuf = readFileSync(join(root, 'public/models/trolleybus.glb'));
    const arrayBuf = glbBuf.buffer.slice(
      glbBuf.byteOffset,
      glbBuf.byteOffset + glbBuf.byteLength
    );
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolveParse, rejectParse) => {
      loader.parse(arrayBuf, '', resolveParse, rejectParse);
    });

    const disposer = new RenderDisposer();
    try {
      const prepared = prepareLoadedVehicleScene(gltf.scene, ziu9, disposer);
      prepared.group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(prepared.group);
      const size = new THREE.Vector3();
      box.getSize(size);

      expect(Math.abs(box.min.y)).toBeLessThan(0.05);
      expect(size.z).toBeCloseTo(ziu9.dimensions.length, 1);
      expect(size.x).toBeGreaterThanOrEqual(ziu9.dimensions.width - 0.1);
      expect(size.x).toBeLessThanOrEqual(3.25);
      expect(prepared.wheels).toHaveLength(4);
      expect(prepared.wheels.some((w) => w.side === 'left' && w.axle === 'front')).toBe(true);
      expect(prepared.wheels.some((w) => w.side === 'right' && w.axle === 'front')).toBe(true);
      expect(prepared.wheels.some((w) => w.side === 'left' && w.axle === 'rear')).toBe(true);
      expect(prepared.wheels.some((w) => w.side === 'right' && w.axle === 'rear')).toBe(true);
      expect(prepared.doors).toHaveLength(3);
      expect(prepared.doors[0]!.closedZ).toBeLessThan(prepared.doors[1]!.closedZ);
      expect(prepared.doors[1]!.closedZ).toBeLessThan(prepared.doors[2]!.closedZ);
    } finally {
      disposer.disposeAll();
    }
  });

  it('configures daytime Sky, shadows, shadowMapType profile, and keeps poles/wires visible in chase camera during turns', () => {
    // 1. Проверка профиля shadowMapType='auto': Basic 1024 на мобильном, PCF 2048 на десктопе.
    const mobileProfile = resolveShadowProfile(simSettings.graphics, true);
    expect(mobileProfile.enabled).toBe(true);
    expect(mobileProfile.type).toBe(THREE.BasicShadowMap);
    expect(mobileProfile.mapSize).toBe(1024);

    const desktopProfile = resolveShadowProfile(simSettings.graphics, false);
    expect(desktopProfile.enabled).toBe(true);
    expect(desktopProfile.type).toBe(THREE.PCFShadowMap);
    expect(desktopProfile.mapSize).toBe(2048);

    const core = new SimulationCore(ziu9, simSettings, testWire, 0, testStops);
    const renderer = new TrolleybusRenderer(null, ziu9, simSettings, testWire, testStops);
    try {
      renderer.resize(1280, 720); // 16:9 landscape
      expect(renderer.isGroundReceivingShadow()).toBe(true);

      const sun = renderer.getSunLight();
      expect(sun.castShadow).toBe(true);
      expect(renderer.isWireShadowsVisible()).toBe(true);

      // Переключение теней на лету (включая видимость теневых полос проводов)
      expect(renderer.setShadowsEnabled(false)).toBe(false);
      expect(sun.castShadow).toBe(false);
      expect(renderer.isWireShadowsVisible()).toBe(false);
      expect(renderer.setShadowsEnabled(true)).toBe(true);
      expect(sun.castShadow).toBe(true);
      expect(renderer.isWireShadowsVisible()).toBe(true);

      // Проверка параметров дневного Sky под ACESFilmicToneMapping
      const sky = renderer.getSky();
      const uniforms = sky.material.uniforms as Record<string, THREE.IUniform>;
      expect(uniforms['turbidity']?.value).toBeCloseTo(3.5, 2);
      expect(uniforms['rayleigh']?.value).toBeCloseTo(1.6, 2);
      const sunVec = uniforms['sunPosition']?.value as THREE.Vector3;
      expect(sunVec.y).toBeGreaterThan(100000); // Дневное положение солнца высоко над горизонтом

      // Проверка, что оба башмака штанг (y ~ 5.7м) и провода остаются в кадре chase-камеры
      // как на прямой, так и при повороте (~15 градусов).
      core.step(IDLE_CMD);
      const { prev, curr } = core.getSnapshots();
      renderer.update(prev, curr, 1.0);

      const cam = renderer.getCamera();
      cam.updateMatrixWorld(true);

      const projLeft = new THREE.Vector3(
        curr.poles[0]!.shoeWorld.x,
        curr.poles[0]!.shoeWorld.y,
        curr.poles[0]!.shoeWorld.z
      ).project(cam);
      const projRight = new THREE.Vector3(
        curr.poles[1]!.shoeWorld.x,
        curr.poles[1]!.shoeWorld.y,
        curr.poles[1]!.shoeWorld.z
      ).project(cam);
      expect(Math.abs(projLeft.x)).toBeLessThan(0.95);
      expect(Math.abs(projLeft.y)).toBeLessThan(0.92);
      expect(Math.abs(projRight.x)).toBeLessThan(0.95);
      expect(Math.abs(projRight.y)).toBeLessThan(0.92);

      // Поворот кузова на 15° (yaw = +0.26 рад) — провода впереди и башмаки остаются в кадре
      const yaw = 0.26;
      const turnedQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      const turnedCurr = {
        ...curr,
        vehicle: {
          ...curr.vehicle,
          yawRad: yaw,
          rotation: {
            x: turnedQuat.x,
            y: turnedQuat.y,
            z: turnedQuat.z,
            w: turnedQuat.w
          }
        }
      };
      renderer.update(turnedCurr, turnedCurr, 1.0);
      cam.updateMatrixWorld(true);

      const projTurnedShoe = new THREE.Vector3(
        curr.poles[0]!.shoeWorld.x,
        curr.poles[0]!.shoeWorld.y,
        curr.poles[0]!.shoeWorld.z
      ).project(cam);
      expect(Math.abs(projTurnedShoe.x)).toBeLessThan(0.95);
      expect(Math.abs(projTurnedShoe.y)).toBeLessThan(0.92);
    } finally {
      renderer.dispose();
      core.dispose();
    }
  });
});
