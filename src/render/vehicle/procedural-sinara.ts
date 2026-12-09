import * as THREE from 'three';
import type { TrolleybusConfig } from '@config/index';
import type { RenderDisposer } from '../memory/disposer';
import type {
  LoadedVehicleModel,
  ModelDoorNode,
  ModelWheelNode
} from './model-loader';

/**
 * Процедурная 3D-модель современного обтекаемого троллейбуса «Синара» (СМЗ / 6254):
 * - Кузов на базе ExtrudeGeometry со скруглёнными углами + скруглённые канты крыши (CylinderGeometry);
 * - Наклонное панорамное лобовое стекло и панорамное боковое остекление;
 * - 3 двустворчатые прислонно-сдвижные двери (6 створок с плавным разъездом по Z);
 * - Кабина водителя с торпедо и 3D-рулём (TorusGeometry), вращающимся от steerAngleRad;
 * - Круглые линзы передних фар (CylinderGeometry) и поворотники с управлением emissive.
 */
export function buildProceduralSinaraModel(
  cfg: TrolleybusConfig,
  disposer: RenderDisposer
): LoadedVehicleModel {
  const dim = cfg.dimensions;
  const frontZ = dim.frontAxleZ - dim.frontOverhang;
  const rearZ = dim.rearAxleZ + dim.rearOverhang;
  const bodyCenterZ = (frontZ + rearZ) * 0.5;
  const bodyCenterX = (dim.leftSideX + dim.rightSideX) * 0.5;
  const floorY = Math.max(0.32, dim.floorHeight - 0.36);
  const roofY = dim.roofHeight;

  const rootGroup = new THREE.Group();
  rootGroup.name = 'procedural-sinara-model';

  // Материалы фирменной ливреи Синары (белый перламутр, сине-голубой акцент, тёмная маска/стёкла)
  const bodyWhiteMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.38,
      metalness: 0.14
    })
  );
  const sinaraBlueMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      roughness: 0.35,
      metalness: 0.18
    })
  );
  const darkTrimMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.65,
      metalness: 0.15
    })
  );
  const glassMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.12,
      metalness: 0.35,
      transparent: true,
      opacity: 0.2,
      depthWrite: false
    })
  );
  const interiorMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.78
    })
  );
  const dashScreenMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.85,
      roughness: 0.25
    })
  );

  // 1. Основной обтекаемый кузов (ExtrudeGeometry в плоскости Z-Y, экструзия по X)
  // После rotateY(-PI/2): shape.x -> +Z, shape.y -> +Y, depth (+z shape) -> -X!
  const bodyProfile = new THREE.Shape();
  const zFrontBumper = frontZ + 0.06;
  const zFrontSlopeTop = frontZ + 0.42;
  const zRearBumper = rearZ - 0.06;
  const zRearSlopeTop = rearZ - 0.22;
  const bumperTopY = floorY + 0.68;

  bodyProfile.moveTo(zFrontBumper, floorY + 0.12);
  bodyProfile.lineTo(zRearBumper, floorY + 0.12);
  bodyProfile.quadraticCurveTo(zRearBumper + 0.05, floorY + 0.45, zRearBumper, bumperTopY);
  bodyProfile.lineTo(zRearSlopeTop, roofY - 0.22);
  bodyProfile.quadraticCurveTo(zRearSlopeTop - 0.04, roofY - 0.04, zRearSlopeTop - 0.26, roofY - 0.04);
  bodyProfile.lineTo(zFrontSlopeTop + 0.34, roofY - 0.04);
  bodyProfile.quadraticCurveTo(zFrontSlopeTop + 0.04, roofY - 0.04, zFrontSlopeTop, roofY - 0.26);
  bodyProfile.lineTo(zFrontBumper, bumperTopY);
  bodyProfile.quadraticCurveTo(zFrontBumper - 0.06, floorY + 0.36, zFrontBumper, floorY + 0.12);

  const innerBevel = 0.08;
  const extrudeDepth = Math.max(1.2, dim.width - innerBevel * 2);
  const bodyGeo = disposer.track(
    new THREE.ExtrudeGeometry(bodyProfile, {
      depth: extrudeDepth,
      bevelEnabled: true,
      bevelThickness: innerBevel,
      bevelSize: innerBevel,
      bevelSegments: 4,
      curveSegments: 8
    })
  );
  bodyGeo.rotateY(-Math.PI / 2);
  bodyGeo.translate(bodyCenterX + extrudeDepth * 0.5, 0, 0);

  const bodyMesh = new THREE.Mesh(bodyGeo, bodyWhiteMat);
  bodyMesh.name = 'sinara-body-shell';
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  rootGroup.add(bodyMesh);

  // 2. Скруглённые боковые канты крыши + аэродинамический кожух оборудования (CylinderGeometry)
  const roofLength = zRearSlopeTop - zFrontSlopeTop - 0.55;
  const roofMidZ = (zFrontSlopeTop + zRearSlopeTop) * 0.5;
  const roofEdgeRadius = 0.18;
  const roofEdgeGeo = disposer.track(
    new THREE.CylinderGeometry(roofEdgeRadius, roofEdgeRadius, roofLength, 14)
  );
  roofEdgeGeo.rotateX(Math.PI / 2);
  for (const sx of [dim.leftSideX + roofEdgeRadius, dim.rightSideX - roofEdgeRadius]) {
    const edgeMesh = new THREE.Mesh(roofEdgeGeo, bodyWhiteMat);
    edgeMesh.name = sx < 0 ? 'sinara-roof-edge-left' : 'sinara-roof-edge-right';
    edgeMesh.position.set(sx, roofY - 0.1, roofMidZ);
    edgeMesh.castShadow = true;
    rootGroup.add(edgeMesh);
  }

  // Аэродинамический обтекатель оборудования на крыше
  const shroudShape = new THREE.Shape();
  shroudShape.moveTo(frontZ + 1.5, roofY);
  shroudShape.lineTo(rearZ - 1.2, roofY);
  shroudShape.lineTo(rearZ - 1.55, roofY + 0.28);
  shroudShape.lineTo(frontZ + 2.05, roofY + 0.28);
  shroudShape.closePath();
  const shroudGeo = disposer.track(
    new THREE.ExtrudeGeometry(shroudShape, {
      depth: dim.width * 0.62,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.05,
      bevelSegments: 3
    })
  );
  shroudGeo.rotateY(-Math.PI / 2);
  shroudGeo.translate(bodyCenterX + dim.width * 0.31, 0, 0);
  const shroudMesh = new THREE.Mesh(shroudGeo, sinaraBlueMat);
  shroudMesh.name = 'sinara-roof-shroud';
  rootGroup.add(shroudMesh);

  // 3. Фирменная голубая полоса + нижняя юбка + панорамное остекление
  const stripeLen = dim.length - 0.32;
  const stripeGeo = disposer.track(new THREE.BoxGeometry(dim.width + 0.03, 0.34, stripeLen));
  const stripeMesh = new THREE.Mesh(stripeGeo, sinaraBlueMat);
  stripeMesh.position.set(bodyCenterX, floorY + 0.44, bodyCenterZ);
  rootGroup.add(stripeMesh);

  const skirtGeo = disposer.track(new THREE.BoxGeometry(dim.width - 0.04, 0.28, stripeLen));
  const skirtMesh = new THREE.Mesh(skirtGeo, darkTrimMat);
  skirtMesh.position.set(bodyCenterX, floorY + 0.16, bodyCenterZ);
  rootGroup.add(skirtMesh);

  // Наклонное лобовое стекло (по углу передней стойки от bumperTopY до roofY - 0.28)
  const wsBottomY = bumperTopY + 0.06;
  const wsTopY = roofY - 0.24;
  const wsBottomZ = zFrontBumper - 0.06;
  const wsTopZ = zFrontSlopeTop - 0.04;
  const wsHeight = Math.hypot(wsTopY - wsBottomY, wsTopZ - wsBottomZ);
  const wsTilt = Math.atan2(wsTopZ - wsBottomZ, wsTopY - wsBottomY);
  const wsGeo = disposer.track(new THREE.BoxGeometry(dim.width * 0.86, wsHeight, 0.04));
  const windshield = new THREE.Mesh(wsGeo, glassMat);
  windshield.name = 'sinara-windshield';
  windshield.position.set(bodyCenterX, (wsBottomY + wsTopY) * 0.5, (wsBottomZ + wsTopZ) * 0.5);
  windshield.rotation.x = -wsTilt;
  rootGroup.add(windshield);

  // Боковое панорамное остекление (левый сплошной и правый над/между дверями)
  const sideGlassHeight = 1.24;
  const sideGlassY = bumperTopY + 0.72;
  const leftSideGlassGeo = disposer.track(
    new THREE.BoxGeometry(0.03, sideGlassHeight, dim.length - 1.1)
  );
  const leftSideGlass = new THREE.Mesh(leftSideGlassGeo, glassMat);
  leftSideGlass.position.set(dim.leftSideX - 0.005, sideGlassY, bodyCenterZ + 0.15);
  const rightSideGlass = new THREE.Mesh(leftSideGlassGeo, glassMat);
  rightSideGlass.position.set(dim.rightSideX + 0.005, sideGlassY, bodyCenterZ + 0.15);
  rootGroup.add(leftSideGlass, rightSideGlass);

  // 4. Кабина водителя: пол, торпедо (приборная панель), сиденье и 3D-руль (TorusGeometry)
  const seat = cfg.cabin.driverSeat;
  const dashGroup = new THREE.Group();
  dashGroup.name = 'sinara-dashboard';
  const dashBodyGeo = disposer.track(new THREE.BoxGeometry(0.92, 0.42, 0.52));
  const dashBody = new THREE.Mesh(dashBodyGeo, darkTrimMat);
  dashBody.position.set(seat.x + 0.06, dim.floorHeight + 0.52, seat.z - 0.62);
  const dashHoodGeo = disposer.track(new THREE.BoxGeometry(0.56, 0.14, 0.28));
  const dashHood = new THREE.Mesh(dashHoodGeo, interiorMat);
  dashHood.position.set(seat.x, dim.floorHeight + 0.76, seat.z - 0.66);
  const dashScreenGeo = disposer.track(new THREE.BoxGeometry(0.36, 0.1, 0.02));
  const dashScreen = new THREE.Mesh(dashScreenGeo, dashScreenMat);
  dashScreen.position.set(seat.x, dim.floorHeight + 0.76, seat.z - 0.51);
  dashScreen.rotation.x = -0.35;

  const seatBaseGeo = disposer.track(new THREE.BoxGeometry(0.5, 0.24, 0.52));
  const seatBackGeo = disposer.track(new THREE.BoxGeometry(0.48, 0.72, 0.14));
  const seatBase = new THREE.Mesh(seatBaseGeo, interiorMat);
  seatBase.position.set(seat.x, dim.floorHeight + 0.36, seat.z);
  const seatBack = new THREE.Mesh(seatBackGeo, interiorMat);
  seatBack.position.set(seat.x, dim.floorHeight + 0.74, seat.z + 0.22);
  seatBack.rotation.x = -0.14;
  dashGroup.add(dashBody, dashHood, dashScreen, seatBase, seatBack);
  rootGroup.add(dashGroup);

  // Рулевая колонка + 3D-руль из TorusGeometry
  const steeringPivot = new THREE.Group();
  steeringPivot.name = 'sinara-steering-wheel-pivot';
  steeringPivot.position.set(seat.x, dim.floorHeight + 0.76, seat.z - 0.36);

  // Локальная плоскость обода наклонена на ~24° к водителю; ось вращения — вдоль колонки
  const colTiltRad = (24 * Math.PI) / 180;
  const steeringAxis = new THREE.Vector3(0, Math.cos(colTiltRad), Math.sin(colTiltRad)).normalize();

  const wheelRimGeo = disposer.track(new THREE.TorusGeometry(0.21, 0.022, 10, 28));
  wheelRimGeo.rotateX(Math.PI / 2 - colTiltRad);
  const wheelRim = new THREE.Mesh(wheelRimGeo, darkTrimMat);

  const hubGeo = disposer.track(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 16));
  hubGeo.rotateX(-colTiltRad);
  const hubMesh = new THREE.Mesh(hubGeo, interiorMat);

  const spokeGeo = disposer.track(new THREE.BoxGeometry(0.4, 0.02, 0.032));
  spokeGeo.rotateX(-colTiltRad);
  const spokeH = new THREE.Mesh(spokeGeo, interiorMat);

  const spokeVGeo = disposer.track(new THREE.BoxGeometry(0.032, 0.02, 0.2));
  spokeVGeo.translate(0, 0, 0.1);
  spokeVGeo.rotateX(-colTiltRad);
  const spokeV = new THREE.Mesh(spokeVGeo, interiorMat);

  steeringPivot.add(wheelRim, hubMesh, spokeH, spokeV);
  rootGroup.add(steeringPivot);

  // 5. 3 раздвижные двери по 2 створки (6 отдельных створок с анимацией сдвига вдоль Z)
  const doorNodes: ModelDoorNode[] = [];
  const doorFrameMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.2 })
  );
  for (let i = 0; i < cfg.cabin.doors.length; i++) {
    const d = cfg.cabin.doors[i]!;
    const leafW = d.width * 0.48;
    const leafH = d.height;
    const leafGeo = disposer.track(new THREE.BoxGeometry(0.055, leafH, leafW));
    const leafGlassGeo = disposer.track(
      new THREE.BoxGeometry(0.065, leafH * 0.56, leafW * 0.72)
    );

    const sides: ReadonlyArray<{ suffix: string; dir: 1 | -1 }> = [
      { suffix: 'left', dir: -1 },
      { suffix: 'right', dir: 1 }
    ];
    for (const s of sides) {
      const leafGroup = new THREE.Group();
      leafGroup.name = `sinara-door-${i}-${s.suffix}`;
      const closedX = d.position.x + 0.025;
      const closedY = d.position.y + leafH * 0.5;
      const closedZ = d.position.z + s.dir * (d.width * 0.25);
      leafGroup.position.set(closedX, closedY, closedZ);

      const frameMesh = new THREE.Mesh(leafGeo, doorFrameMat);
      const paneMesh = new THREE.Mesh(leafGlassGeo, glassMat);
      paneMesh.position.y = leafH * 0.12;
      leafGroup.add(frameMesh, paneMesh);
      rootGroup.add(leafGroup);

      doorNodes.push({
        index: i,
        leafId: leafGroup.name,
        group: leafGroup,
        closedX,
        closedY,
        closedZ,
        widthM: leafW,
        slideDir: s.dir,
        slideDistM: leafW * 0.92
      });
    }
  }

  // 6. Круглые линзы передних фар (CylinderGeometry) + поворотники спереди и сзади
  const headlightMeshes: THREE.Mesh[] = [];
  const turnLeftMeshes: THREE.Mesh[] = [];
  const turnRightMeshes: THREE.Mesh[] = [];

  const lensGeo = disposer.track(new THREE.CylinderGeometry(0.11, 0.11, 0.04, 20));
  lensGeo.rotateX(Math.PI / 2);

  const hlLeftPos = new THREE.Vector3(dim.leftSideX + 0.36, floorY + 0.34, zFrontBumper - 0.07);
  const hlRightPos = new THREE.Vector3(dim.rightSideX - 0.36, floorY + 0.34, zFrontBumper - 0.07);

  for (const [idx, pos] of [hlLeftPos, hlRightPos].entries()) {
    const hlMat = disposer.track(
      new THREE.MeshStandardMaterial({
        color: 0xfef9c3,
        emissive: 0xfff7d6,
        emissiveIntensity: 2.2,
        roughness: 0.15
      })
    );
    const lensMesh = new THREE.Mesh(lensGeo, hlMat);
    lensMesh.name = idx === 0 ? 'sinara-headlight-left' : 'sinara-headlight-right';
    lensMesh.position.copy(pos);
    rootGroup.add(lensMesh);
    headlightMeshes.push(lensMesh);
  }

  const turnGeo = disposer.track(new THREE.CylinderGeometry(0.055, 0.055, 0.035, 16));
  turnGeo.rotateX(Math.PI / 2);

  const leftTurnMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.25
    })
  );
  const rightTurnMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.25
    })
  );

  const turnSpecs: ReadonlyArray<{
    name: string;
    x: number;
    y: number;
    z: number;
    mat: THREE.MeshStandardMaterial;
    bucket: THREE.Mesh[];
  }> = [
    {
      name: 'sinara-turn-front-left',
      x: dim.leftSideX + 0.16,
      y: floorY + 0.36,
      z: zFrontBumper - 0.07,
      mat: leftTurnMat,
      bucket: turnLeftMeshes
    },
    {
      name: 'sinara-turn-rear-left',
      x: dim.leftSideX + 0.18,
      y: floorY + 0.42,
      z: zRearBumper + 0.07,
      mat: leftTurnMat,
      bucket: turnLeftMeshes
    },
    {
      name: 'sinara-turn-front-right',
      x: dim.rightSideX - 0.16,
      y: floorY + 0.36,
      z: zFrontBumper - 0.07,
      mat: rightTurnMat,
      bucket: turnRightMeshes
    },
    {
      name: 'sinara-turn-rear-right',
      x: dim.rightSideX - 0.18,
      y: floorY + 0.42,
      z: zRearBumper + 0.07,
      mat: rightTurnMat,
      bucket: turnRightMeshes
    }
  ];
  for (const ts of turnSpecs) {
    const m = new THREE.Mesh(turnGeo, ts.mat);
    m.name = ts.name;
    m.position.set(ts.x, ts.y, ts.z);
    rootGroup.add(m);
    ts.bucket.push(m);
  }

  // Задние красные стоп-сигналы
  const brakeLightMeshes: THREE.Mesh[] = [];
  const rearLampMat = disposer.track(
    new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.25
    })
  );
  for (const [idx, sx] of [dim.leftSideX + 0.36, dim.rightSideX - 0.36].entries()) {
    const rl = new THREE.Mesh(lensGeo, rearLampMat);
    rl.name = idx === 0 ? 'sinara-brake-left' : 'sinara-brake-right';
    rl.position.set(sx, floorY + 0.42, zRearBumper + 0.07);
    rootGroup.add(rl);
    brakeLightMeshes.push(rl);
  }

  // 7. Колёса Синары (4 узла с шинами и дисками)
  const wheelNodes: ModelWheelNode[] = [];
  const tireMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.8 })
  );
  const rimMat = disposer.track(
    new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.3, metalness: 0.55 })
  );

  for (const w of cfg.wheels) {
    const steerGroup = new THREE.Group();
    steerGroup.name = `sinara-wheel-steer-${w.id}`;
    steerGroup.position.set(w.position.x, w.radius, w.position.z);

    const spinGroup = new THREE.Group();
    spinGroup.name = `sinara-wheel-spin-${w.id}`;
    steerGroup.add(spinGroup);

    const tireGeo = disposer.track(new THREE.CylinderGeometry(w.radius, w.radius, w.width, 24));
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = disposer.track(
      new THREE.CylinderGeometry(w.radius * 0.56, w.radius * 0.56, w.width + 0.02, 16)
    );
    rimGeo.rotateZ(Math.PI / 2);

    if (w.visualDual) {
      const halfOffset = w.width * 0.55;
      const outerTire = new THREE.Mesh(tireGeo, tireMat);
      outerTire.position.x = w.side === 'left' ? -halfOffset : halfOffset;
      const outerRim = new THREE.Mesh(rimGeo, rimMat);
      outerRim.position.x = outerTire.position.x;
      const innerTire = new THREE.Mesh(tireGeo, tireMat);
      innerTire.position.x = w.side === 'left' ? halfOffset : -halfOffset;
      spinGroup.add(outerTire, outerRim, innerTire);
    } else {
      const outerTire = new THREE.Mesh(tireGeo, tireMat);
      const outerRim = new THREE.Mesh(rimGeo, rimMat);
      spinGroup.add(outerTire, outerRim);
    }
    rootGroup.add(steerGroup);
    wheelNodes.push({
      side: w.side,
      axle: w.axle,
      steerGroup,
      spinGroup
    });
  }

  // Наружные 3D-зеркала заднего вида на передних стойках
  const mirrorArmGeo = disposer.track(new THREE.BoxGeometry(0.24, 0.04, 0.05));
  const mirrorBoxGeo = disposer.track(new THREE.BoxGeometry(0.06, 0.28, 0.14));
  const mirrorGlassGeo = disposer.track(new THREE.PlaneGeometry(0.13, 0.25));
  const mirrorGlassMat = disposer.track(
    new THREE.MeshBasicMaterial({ color: 0x94a3b8 })
  );
  let sinaraMirrorLeft: THREE.Mesh | null = null;
  let sinaraMirrorRight: THREE.Mesh | null = null;
  for (const side of ['left', 'right'] as const) {
    const sign = side === 'left' ? -1 : 1;
    const arm = new THREE.Mesh(mirrorArmGeo, interiorMat);
    arm.name = `sinara-mirror-arm-${side}`;
    arm.position.set(sign * (dim.width * 0.5 + 0.11), roofY - 0.52, zFrontBumper + 0.18);
    const housing = new THREE.Mesh(mirrorBoxGeo, interiorMat);
    housing.name = `sinara-mirror-${side}`;
    housing.position.set(sign * (dim.width * 0.5 + 0.22), roofY - 0.62, zFrontBumper + 0.18);
    const glass = new THREE.Mesh(mirrorGlassGeo, mirrorGlassMat);
    glass.name = `sinara-mirror-glass-${side}`;
    glass.position.set(sign * (dim.width * 0.5 + 0.19), roofY - 0.62, zFrontBumper + 0.23);
    glass.rotation.y = sign * -0.35;
    if (side === 'left') sinaraMirrorLeft = glass;
    else sinaraMirrorRight = glass;
    rootGroup.add(arm, housing, glass);
  }

  const meshNames: string[] = [];
  rootGroup.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      meshNames.push(obj.name || '(unnamed)');
    }
  });

  return {
    group: rootGroup,
    wheels: wheelNodes,
    doors: doorNodes,
    steeringWheel: { pivot: steeringPivot, axis: steeringAxis },
    headlightMeshes,
    headlightPositions: { left: hlLeftPos, right: hlRightPos },
    turnLeftMeshes,
    turnRightMeshes,
    brakeLightMeshes,
    tailLightMeshes: [],
    mirrorMeshes: {
      left: sinaraMirrorLeft,
      right: sinaraMirrorRight
    },
    meshNames,
    spinAxis: 'x',
    spinSign: 1
  };
}
