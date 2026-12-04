import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Polyfills for GLTFLoader texture decoding inside Node.js
globalThis.self ??= globalThis;
globalThis.createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const root = resolve(import.meta.dirname, '..');
const modelsDir = process.argv[2] ? resolve(process.argv[2]) : join(root, 'public', 'models');

function fmtVec(v) {
  return `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;
}

function countTriangles(rootObj) {
  let tris = 0;
  rootObj.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      const geo = obj.geometry;
      if (geo.index) {
        tris += geo.index.count / 3;
      } else if (geo.attributes?.position) {
        tris += geo.attributes.position.count / 3;
      }
    }
  });
  return Math.round(tris);
}

function detectFrontDirection(rootObj, size) {
  let frontHint = null;
  let rearHint = null;
  const wp = new THREE.Vector3();

  rootObj.traverse((obj) => {
    const name = obj.name.toLowerCase();
    if (!(obj instanceof THREE.Mesh) && obj.children.length === 0) return;

    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    box.getCenter(wp);

    if (
      name.includes('headlight') ||
      name.includes('windscreen') ||
      name.includes('windshield') ||
      name.includes('front_glass') ||
      name.includes('cabin')
    ) {
      frontHint = wp.clone();
    }
    if (name.includes('taillight') || name.includes('rear_light') || name.includes('back_light')) {
      rearHint = wp.clone();
    }
  });

  if (size.x > size.z * 1.3) {
    if (frontHint) {
      return frontHint.x >= 0 ? '+X (нужен поворот +90° вокруг Y -> -Z)' : '-X (нужен поворот -90° вокруг Y -> -Z)';
    }
    if (rearHint) {
      return rearHint.x < 0 ? '+X (по задним фонарям; нужен поворот +90° вокруг Y)' : '-X (по задним фонарям; нужен поворот -90° вокруг Y)';
    }
    return 'Вытянута вдоль оси X (+X или -X — требуется визуальная/именная проверка)';
  }

  if (size.z > size.x * 1.3) {
    if (frontHint) {
      return frontHint.z < 0 ? '-Z (идеально совпадает с симулятором!)' : '+Z (стандарт glTF; нужен поворот 180° вокруг Y -> -Z)';
    }
    if (rearHint) {
      return rearHint.z > 0 ? '-Z (по задним фонарям; идеально!)' : '+Z (по задним фонарям; нужен поворот 180° вокруг Y)';
    }
    return 'Вытянута вдоль оси Z (+Z или -Z)';
  }

  return 'Неочевидно (габариты X и Z почти равны)';
}

async function inspectFile(fileName) {
  const fullPath = join(modelsDir, fileName);
  const buf = readFileSync(fullPath);
  const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();

  const gltf = await new Promise((res, rej) => {
    loader.parse(arrayBuf, '', res, rej);
  });

  const scene = gltf.scene;
  scene.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(scene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const nodes = [];
  const wheelCandidates = [];
  const poleCandidates = [];

  scene.traverse((obj) => {
    if (obj === scene) return;
    const lower = obj.name.toLowerCase();
    const pos = fmtVec(obj.position);
    nodes.push(`  - [${obj.type}] "${obj.name || '(unnamed)'}" pos=${pos}`);

    if (
      lower.includes('wheel') ||
      lower.includes('tyre') ||
      lower.includes('tire') ||
      lower === 'rim' ||
      lower.startsWith('rim_') ||
      /^rim\d+$/.test(lower) ||
      lower.includes('колес')
    ) {
      wheelCandidates.push(`"${obj.name}" pos=${pos}`);
    }
    if (
      lower.includes('pole') ||
      lower.includes('panto') ||
      lower.includes('boom') ||
      lower.includes('shoe') ||
      lower.includes('штан') ||
      lower.includes('рог')
    ) {
      poleCandidates.push(`"${obj.name}" pos=${pos}`);
    }
  });

  const tris = countTriangles(scene);
  const frontDir = detectFrontDirection(scene, size);

  console.log(`\n============================================================`);
  console.log(`Файл: ${fileName} (${(buf.length / 1024).toFixed(1)} KB, ~${tris} треугольников)`);
  console.log(`Box3 min: ${fmtVec(box.min)} | max: ${fmtVec(box.max)}`);
  console.log(`Габариты (X × Y × Z): ${size.x.toFixed(3)} × ${size.y.toFixed(3)} × ${size.z.toFixed(3)} м`);
  console.log(`Центр: ${fmtVec(center)}`);
  console.log(`Оценка передом модели: ${frontDir}`);
  console.log(`Найдены узлы колёс (${wheelCandidates.length}): ${wheelCandidates.join(', ') || 'НЕТ (единый меш)'}`);
  console.log(`Найдены узлы штанг (${poleCandidates.length}): ${poleCandidates.join(', ') || 'НЕТ (используются процедурные штанги)'}`);
  console.log(`Всего узлов: ${nodes.length}`);
  for (const line of nodes.slice(0, 60)) {
    console.log(line);
  }
  if (nodes.length > 60) {
    console.log(`  ... и ещё ${nodes.length - 60} узлов`);
  }
}

async function main() {
  const files = readdirSync(modelsDir).filter(
    (f) => f.toLowerCase().endsWith('.glb') || f.toLowerCase().endsWith('.gltf')
  );
  if (files.length === 0) {
    console.log('В public/models/ нет .glb/.gltf файлов.');
    return;
  }
  for (const f of files) {
    try {
      await inspectFile(f);
    } catch (err) {
      console.error(`Ошибка разбора ${f}:`, err);
    }
  }
}

main();
