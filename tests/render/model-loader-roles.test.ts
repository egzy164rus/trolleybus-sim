/**
 * Привязка GLB-моделей с extras.role (архив trolleybus_all_models): колёса под
 * контейнером Wheels, двери-пивоты, свет по ролям с изоляцией общих материалов,
 * зеркала, штанги; встроенные светильники/лучи/дворники убираются.
 * Сцена синтетическая (та же иерархия, что в реальных GLB) — без WebGL/GLTFLoader.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { validateTrolleybusConfig } from '../../src/config';
import { RenderDisposer } from '../../src/render/memory/disposer';
import { prepareLoadedVehicleScene } from '../../src/render/vehicle/model-loader';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);

function mat(name: string, emissive = 0x000000): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0x888888, emissive, emissiveIntensity: 1 });
}

function namedMat(name: string, emissive = 0x000000): THREE.MeshStandardMaterial {
  const m = mat(name, emissive);
  m.name = name;
  return m;
}

function box(w: number, h: number, d: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d);
}

function node(
  name: string,
  role: string,
  extra: Record<string, unknown> = {}
): THREE.Object3D {
  const o = new THREE.Object3D();
  o.name = name;
  o.userData = { role, ...extra };
  return o;
}

function mesh(geo: THREE.BufferGeometry, material: THREE.Material, name: string): THREE.Mesh {
  const m = new THREE.Mesh(geo, material);
  m.name = name;
  return m;
}

/** Иерархия как в CITYLINER_ELECTRIC_v1.glb (сокращённо, но с теми же ролями). */
function buildSyntheticModel(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'Trolleybus';
  // Кузов 11.9 × 3.2 × 2.5 — задаёт масштаб (scale ≈ 1) и ориентацию (нос в −Z).
  root.add(mesh(box(2.5, 3.2, 11.9), namedMat('MAT_PaintWhite'), 'Body_Paint'));

  // Wheels → Wheel_Steer_* (role) → Wheel_Spin_* (role); средняя ось без цапфы (280T).
  const wheels = new THREE.Group();
  wheels.name = 'Wheels';
  const tire = namedMat('MAT_Tire');
  const rim = namedMat('MAT_Rim');
  for (const [corner, x, z] of [
    ['FL', -0.92, -3.4],
    ['FR', 0.92, -3.4]
  ] as const) {
    const steer = node(`Wheel_Steer_${corner}`, 'wheel_steer_pivot');
    steer.position.set(x, 0.5, z);
    const spin = node(`Wheel_Spin_${corner}`, 'wheel_spin');
    spin.add(mesh(box(0.3, 1.0, 1.0), tire, `tire_${corner}`), mesh(box(0.32, 0.6, 0.6), rim, `rim_${corner}`));
    steer.add(spin);
    wheels.add(steer);
  }
  // Задняя ось 4-колёсных моделей: Wheel_Spin_RL/RR без цапфы (как в CITYLINER/ЗИУ/TROLZA).
  for (const [corner, x, z] of [
    ['RL', -0.92, 3.3],
    ['RR', 0.92, 3.3]
  ] as const) {
    const spin = node(`Wheel_Spin_${corner}`, 'wheel_spin');
    spin.position.set(x, 0.5, z);
    spin.add(mesh(box(0.3, 1.0, 1.0), tire, `tire_${corner}`));
    wheels.add(spin);
  }
  // Средняя ось 280T: тоже без цапфы, смещена к центру.
  const mid = node('Wheel_Spin_ML', 'wheel_spin');
  mid.position.set(-0.92, 0.5, 0.4);
  mid.add(mesh(box(0.3, 1.0, 1.0), tire, 'tire_ML'));
  wheels.add(mid);
  root.add(wheels);

  // Doors → Door*_Pivot (role door_pivot) → меши.
  const doors = new THREE.Group();
  doors.name = 'Doors';
  const doorPaint = namedMat('MAT_PaintGreen');
  for (const [name, z] of [
    ['Door1_FrontLeaf_Pivot', -2.45],
    ['Door1_RearLeaf_Pivot', -1.25],
    ['Door2_FrontLeaf_Pivot', 1.3],
    ['Door2_RearLeaf_Pivot', 2.4]
  ] as const) {
    const pivot = node(name, 'door_pivot');
    pivot.position.set(1.27, 0, z);
    pivot.add(mesh(box(0.05, 2.0, 1.1), doorPaint, `${name}_0`));
    doors.add(pivot);
  }
  root.add(doors);

  // Свет: линзы + корпуса с ОБЩИМ кузовным металлом + квады + лучи.
  const darkMetal = namedMat('MAT_DarkMetal', 0x222222); // не должен попасть в фары
  darkMetal.metalness = 0.9; // отражающий — не запекается в vertex colors
  const lens = namedMat('MAT_HeadlightLens', 0xffddaa);
  const amber = namedMat('MAT_IndicatorAmber', 0xff8800);
  const brakeRed = namedMat('MAT_BrakeRed', 0xff0000);
  const tailRed = namedMat('MAT_TailRed', 0x330000);
  const glowWhite = namedMat('MAT_GlowWhite', 0xffddaa);
  const forSide = (side: 'l' | 'r', sx: number): void => {
    const hl = node(`Headlight_${side.toUpperCase()}`, 'headlight', { side });
    hl.position.set(sx, 1.06, -6.2);
    hl.add(mesh(box(0.3, 0.2, 0.05), lens, `Headlight_${side}_lens`), mesh(box(0.4, 0.3, 0.2), darkMetal, `Headlight_${side}_housing`));
    root.add(hl);
    const ind = node(`Indicator_Front_${side.toUpperCase()}`, 'indicator', { side, position: 'front' });
    ind.add(mesh(box(0.2, 0.1, 0.05), amber, `Indicator_${side}`));
    root.add(ind);
    const br = node(`BrakeLight_${side.toUpperCase()}`, 'brake', { side });
    br.add(mesh(box(0.2, 0.1, 0.05), brakeRed, `Brake_${side}`));
    root.add(br);
    const tail = node(`TailLight_${side.toUpperCase()}`, 'tail', { side });
    tail.add(mesh(box(0.2, 0.1, 0.05), tailRed, `Tail_${side}`));
    root.add(tail);
    const glow = node(`Glow_Headlight_${side.toUpperCase()}`, 'glow');
    glow.add(mesh(box(0.4, 0.3, 0.01), glowWhite, `GlowHead_${side}`));
    root.add(glow);
    const beam = node(`Beam_Headlight_${side.toUpperCase()}`, 'headlight_beam', { side });
    beam.add(mesh(box(1.0, 1.0, 4.0), namedMat('MAT_Beam'), `Beam_${side}`));
    root.add(beam);
    const mirror = node(`Mirror_${side.toUpperCase()}`, 'mirror', { side });
    mirror.position.set(sx * 1.7, 2.4, -5.4);
    mirror.add(mesh(box(0.34, 0.3, 0.1), namedMat('MAT_PlasticBlack'), `Mirror_${side}_housing`), mesh(box(0.3, 0.25, 0.01), namedMat('MAT_MirrorGlass'), `Mirror_${side}_glass`));
    root.add(mirror);
    // KHR_lights_punctual → THREE.SpotLight внутри ноды
    const lightNode = node(`Light_Headlight_${side.toUpperCase()}`, 'punctual_light');
    lightNode.add(new THREE.SpotLight(0xffffff, 55, 32));
    root.add(lightNode);
  };
  forSide('l', -0.8);
  forSide('r', 0.8);

  // Poles → Pole_*_Pivot (role trolley_pole)
  const poles = new THREE.Group();
  poles.name = 'Poles';
  for (const side of ['L', 'R'] as const) {
    const pivot = node(`Pole_${side}_Pivot`, 'trolley_pole');
    pivot.position.set(side === 'L' ? -0.38 : 0.38, 3.34, 4.55);
    pivot.add(mesh(box(0.08, 0.08, 5.0), namedMat('MAT_PoleSteel'), `Pole_${side}_rod`));
    poles.add(pivot);
  }
  root.add(poles);

  const wiper = node('Wiper_L_Pivot', 'wiper');
  wiper.add(mesh(box(0.8, 0.03, 0.03), darkMetal, 'Wiper_L'));
  root.add(wiper);
  root.add(node('Camera_Driver', 'driver_camera'));
  return root;
}

describe('model-loader: привязка по extras.role (trolleybus_all_models)', () => {
  const disposer = new RenderDisposer();
  const scene = buildSyntheticModel();
  const model = prepareLoadedVehicleScene(scene, ziu9, disposer);

  it('колёса: контейнер Wheels не глушит привязку; цапфа/вращение, средняя ось без цапфы', () => {
    expect(model.wheels.length).toBe(5);
    const fl = model.wheels.find((w) => w.side === 'left' && w.axle === 'front');
    const fr = model.wheels.find((w) => w.side === 'right' && w.axle === 'front');
    const rl = model.wheels.find((w) => w.side === 'left' && w.axle === 'rear' && w.steerGroup.position.z > 2);
    const rr = model.wheels.find((w) => w.side === 'right' && w.axle === 'rear' && w.steerGroup.position.z > 2);
    const ml = model.wheels.find((w) => w.side === 'left' && w.axle === 'rear' && w.steerGroup.position.z < 1);
    expect(fl && fr && rl && rr && ml).toBeTruthy();
    expect(rl!.spinGroup.children.length).toBeGreaterThan(0);
    expect(rr!.spinGroup.children.length).toBeGreaterThan(0);
    expect(fl!.steerGroup.position.z).toBeLessThan(0);
    expect(fr!.steerGroup.position.x).toBeGreaterThan(0);
    // Средняя ось: без цапфы — steer = spin (сдвиг между ними нулевой).
    expect(ml!.spinGroup.position.length()).toBeLessThan(1e-6);
    expect(ml!.steerGroup.position.z).toBeGreaterThan(0);
    for (const w of model.wheels) {
      expect(w.spinGroup.children.length).toBeGreaterThan(0);
      expect(w.steerGroup.parent).toBe(model.group.getObjectByName('loaded-vehicle-orient'));
    }
    expect(model.spinAxis).toBe('x');
  });

  it('двери: 4 пивота → 2 проёма, створки разъезжаются в противоположные стороны', () => {
    expect(model.doors.length).toBe(4);
    expect(model.doors.map((d) => d.index).sort()).toEqual([0, 0, 1, 1]);
    const first = model.doors.filter((d) => d.index === 0);
    expect(first.map((d) => d.slideDir).sort()).toEqual([-1, 1]);
    for (const d of model.doors) {
      expect(d.group.position.x).toBeGreaterThan(0); // двери справа (+X)
      expect(d.group.children.length).toBeGreaterThan(0);
    }
  });

  it('свет: только линзы/квады, корпуса с общим металлом не тронуты, поворотники изолированы по бортам', () => {
    const lensNames = model.headlightMeshes.map((m) => m.name);
    expect(lensNames).toContain('Headlight_l_lens');
    expect(lensNames).toContain('GlowHead_r');
    expect(lensNames.some((n) => n.includes('housing'))).toBe(false);
    // Общий MAT_DarkMetal не попал в управляемые материалы → его emissive не сброшен
    // (после merge статичного кузова материал может лежать в массиве групп).
    const darkMetals: THREE.MeshStandardMaterial[] = [];
    model.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if ((m as THREE.MeshStandardMaterial).name === 'MAT_DarkMetal') {
            darkMetals.push(m as THREE.MeshStandardMaterial);
          }
        }
      }
    });
    expect(darkMetals.length).toBeGreaterThan(0);
    for (const m of darkMetals) expect(m.emissive.getHex()).toBe(0x222222);
    for (const m of model.headlightMeshes) {
      expect((m.material as THREE.MeshStandardMaterial).name).not.toBe('MAT_DarkMetal');
    }

    expect(model.turnLeftMeshes.length).toBe(1);
    expect(model.turnRightMeshes.length).toBe(1);
    const leftMat = model.turnLeftMeshes[0]!.material as THREE.MeshStandardMaterial;
    const rightMat = model.turnRightMeshes[0]!.material as THREE.MeshStandardMaterial;
    expect(leftMat).not.toBe(rightMat); // разные клоны — мигает только свой борт
    expect(leftMat.emissive.getHex()).toBe(0x000000);
    expect(model.brakeLightMeshes.length).toBe(2);
    expect(model.tailLightMeshes.length).toBe(2);
    // Позиции фар для SpotLight симулятора — из нод role=headlight.
    expect(model.headlightPositions?.left.x).toBeLessThan(0);
    expect(model.headlightPositions?.right.x).toBeGreaterThan(0);
    expect(model.headlightPositions?.left.z).toBeLessThan(0);
  });

  it('убирает встроенные светильники, конусы лучей и дворники модели', () => {
    let lights = 0;
    let beams = 0;
    let wipers = 0;
    model.group.traverse((o) => {
      if (o instanceof THREE.Light) lights++;
      if (o.name.startsWith('Beam_')) beams++;
      if (o.name.startsWith('Wiper_')) wipers++;
    });
    expect(lights).toBe(0);
    expect(beams).toBe(0);
    expect(wipers).toBe(0);
  });

  it('штанги привязаны к физике (обе), зеркала — стёкла role=mirror', () => {
    expect(model.poleMounts?.[0]).not.toBeNull();
    expect(model.poleMounts?.[1]).not.toBeNull();
    const left = model.mirrorMeshes?.left;
    const right = model.mirrorMeshes?.right;
    expect(left?.name).toBe('Mirror_l_glass');
    expect(right?.name).toBe('Mirror_r_glass');
  });

  it('ливрея: MAT_PaintGreen — основной цвет, MAT_PaintWhite не перекрашивается', () => {
    const names = model.liveryMaterials?.bodyMain.map((m) => m.name) ?? [];
    expect(names).toContain('MAT_PaintGreen');
    expect(names).not.toContain('MAT_PaintWhite');
    expect(model.liveryMaterials?.skirtAccent.length ?? 0).toBe(0);
  });

  it('все GPU-ресурсы учтены в disposer и освобождаются', () => {
    expect(disposer.getCount()).toBeGreaterThan(0);
    disposer.disposeAll();
    expect(disposer.getCount()).toBe(0);
  });
});
