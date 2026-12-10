/**
 * Процедурные текстуры: 2D Canvas → THREE.CanvasTexture.
 *
 * Правило (iPhone): НИКАКИХ внешних .jpg/.png — всё рисуется в рантайме,
 *0 МБ веса ассетов, один Canvas на текстуру, mipmaps + RepeatWrapping.
 * Тайлы переиспользуют общие текстуры (учитываются в RenderDisposer
 * менеджера тайлов) — при выгрузке тайлов текстуры НЕ освобождаются,
 * освобождаются вместе с менеджером.
 *
 * Масштаб (метры на тайл текстуры) задаётся UV геометрии — см. geo-helpers:
 *   ROAD_UV_TILE_M = 8  → асфальт, тротуары, пути (canvas 512 = 8 м);
 *   GRASS_TILE_M    = 4  → газоны (green_areas);
 *   FACADE_TILE_M   = 6  → фасады: оконная ячейка 3×3 м, 2×2 на холсте;
 *   ROOF_TILE_M     = 2  → рубероид крыш.
 *
 * Бесшовность: все «крапинки/кляксы» продублированы через границы холста
 * (wrapped*), сетки (плиты, окна) кратны размеру холста.
 */
import * as THREE from 'three';
import type { RenderDisposer } from '../memory/disposer';

/** Детерминированный ГПСЧ — текстуры одинаковы на каждом запуске. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { canvas, ctx };
}

/** Общая обёртка: RepeatWrapping + sRGB (цвет) + лёгкая анизотропия. */
function finishTexture(
  disposer: RenderDisposer,
  canvas: HTMLCanvasElement,
  srgb = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // Мобильные GPU:4x достаточно для асфальта под острым углом chase-камеры.
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return disposer.track(tex);
}

/**
 * Рисует элемент с копиями через границы холста (бесшовность):
 * клякса у края продолжается с противоположного края.
 */
function wrapped(
  size: number,
  x: number,
  y: number,
  r: number,
  draw: (x: number, y: number) => void
): void {
  draw(x, y);
  if (x < r) draw(x + size, y);
  if (x > size - r) draw(x - size, y);
  if (y < r) draw(x, y + size);
  if (y > size - r) draw(x, y - size);
  if (x < r && y < r) draw(x + size, y + size);
  if (x > size - r && y < r) draw(x - size, y + size);
  if (x < r && y > size - r) draw(x + size, y - size);
  if (x > size - r && y > size - r) draw(x - size, y - size);
}

/**
 * Блок2: normal-map из яркости исходного холста (Sobel + wrap по краям —
 * бесшовность тайлинга сохраняется). Тёмное = впадина, светлое = выступ:
 * асфальт/плиты/трава/крыша/кора получают рельеф без новых ассетов.
 * Один проход box-blur перед Sobel сглаживает зерно, чтобы нормали не шумели.
 * В Node/тестах (нет document) возвращает null.
 */
export function deriveNormalMap(
  disposer: RenderDisposer,
  srcTex: THREE.CanvasTexture,
  strength = 1.2,
  maxSize = 256
): THREE.CanvasTexture | null {
  // Работает и с null-текстурой (Node/тесты) и с null image.
  const src = (srcTex?.image ?? undefined) as HTMLCanvasElement | undefined;
  if (!src || typeof src.getContext !== 'function') return null;
  const srcSize = src.width;
  if (srcSize <= 0 || src.height !== srcSize) return null;
  // Даунскейл (drawImage — быстрый C-путь): для дороги/тротуара/травы/крыши
  // 256² хватает (3 см/тексель), а CPU-проход Sobel дешевле в 4 раза —
  // старт сцены на iPhone не «замирает». Фасад просим в полном разрешении.
  let readCanvas = src;
  let size = srcSize;
  if (srcSize > maxSize) {
    const small = makeCanvas(maxSize);
    if (!small) return null;
    small.ctx.drawImage(src, 0, 0, maxSize, maxSize);
    readCanvas = small.canvas;
    size = maxSize;
  }
  const sctx = readCanvas.getContext('2d');
  if (!sctx) return null;
  const img = sctx.getImageData(0, 0, size, size);
  const d = img.data;
  const h = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const o = i * 4;
    h[i] = (d[o]! * 0.299 + d[o + 1]! * 0.587 + d[o + 2]! * 0.114) / 255;
  }
  // Box-blur 3×3 с wrap.
  const blur = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1 + size) % size) * size;
    const y0 = y * size;
    const yp = ((y + 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      blur[y0 + x] =
        (h[ym + xm]! + h[ym + x]! + h[ym + xp]! +
          h[y0 + xm]! + h[y0 + x]! + h[y0 + xp]! +
          h[yp + xm]! + h[yp + x]! + h[yp + xp]!) / 9;
    }
  }
  const out = makeCanvas(size);
  if (!out) return null;
  const octx = out.ctx;
  const oimg = octx.createImageData(size, size);
  const od = oimg.data;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1 + size) % size) * size;
    const yp = ((y + 1) % size) * size;
    const y0 = y * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dx = (blur[y0 + xp]! - blur[y0 + xm]!) * strength;
      const dy = (blur[yp + x]! - blur[ym + x]!) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const o = (y0 + x) * 4;
      od[o] = (-dx * inv * 0.5 + 0.5) * 255;
      od[o + 1] = (dy * inv * 0.5 + 0.5) * 255;
      od[o + 2] = (inv * 0.5 + 0.5) * 255;
      od[o + 3] = 255;
    }
  }
  octx.putImageData(oimg, 0, 0);
  return finishTexture(disposer, out.canvas, false);
}

/** Мелкая крапинка (fillRect) с бесшовным дублированием. */
function speck(
  ctx: CanvasRenderingContext2D,
  size: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
): void {
  ctx.fillStyle = color;
  wrapped(size, x, y, Math.max(w, h), (px, py) => ctx.fillRect(px, py, w, h));
}

// ---------------------------------------------------------------------------
// Асфальт
// ---------------------------------------------------------------------------

/**
 * Тёмно-серый асфальт: макропятна (заплаты), мелкие крапинки-крупинки,
 * светлые камушки. Используется как map + roughnessMap + bumpMap.
 * Холст512 =8 м (ROAD_UV_TILE_M).
 */
export function createAsphaltTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(512);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0xa5f1a17);

  ctx.fillStyle = '#464b53';
  ctx.fillRect(0, 0, 512, 512);

  // Крупные мягкие пятна — «заплаты» и разная истираемость.
  if (typeof ctx.createRadialGradient === 'function') {
    for (let i = 0; i < 14; i++) {
      const x = rnd() * 512;
      const y = rnd() * 512;
      const rad = 40 + rnd() * 90;
      const dark = rnd() > 0.5;
      wrapped(512, x, y, rad, (px, py) => {
        const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
        if (dark) {
          g.addColorStop(0, 'rgba(30,33,38,0.22)');
          g.addColorStop(1, 'rgba(30,33,38,0)');
        } else {
          g.addColorStop(0, 'rgba(96,102,112,0.16)');
          g.addColorStop(1, 'rgba(96,102,112,0)');
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  // Мелкие крапинки-крупинки (основная «зернистость»).
  for (let i = 0; i < 7000; i++) {
    const v = rnd();
    const g = Math.floor(58 + v * 52);
    speck(ctx, 512, rnd() * 512, rnd() * 512, v > 0.85 ? 2 : 1, 1, `rgb(${g},${g + 3},${g + 7})`);
  }
  // Светлые камушки-отражения.
  for (let i = 0; i < 500; i++) {
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, 'rgba(148,154,164,0.55)');
  }
  // Тёмные поры.
  for (let i = 0; i < 900; i++) {
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, 'rgba(24,26,30,0.6)');
  }

  // Редкие трещинки — только целиком внутри холста (не рвём бесшовность).
  ctx.strokeStyle = 'rgba(22,24,28,0.35)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 7; i++) {
    let x = 40 + rnd() * 432;
    let y = 40 + rnd() * 432;
    ctx.beginPath();
    ctx.moveTo(x, y);
    let ok = true;
    for (let s = 0; s < 5; s++) {
      x += (rnd() - 0.5) * 46;
      y += (rnd() - 0.5) * 46;
      if (x < 8 || x > 504 || y < 8 || y > 504) {
        ok = false;
        break;
      }
      ctx.lineTo(x, y);
    }
    if (ok) ctx.stroke();
  }

  return finishTexture(disposer, c.canvas);
}

// ---------------------------------------------------------------------------
// Тротуар (бетонные плиты)
// ---------------------------------------------------------------------------

/**
 * Светло-серые бетонные плиты 2×2 м с тонкими тёмными швами и фаской.
 * Холст512 =8 м (ROAD_UV_TILE_M) →4×4 плиты.
 */
export function createPavingTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(512);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0x9a1e771);

  ctx.fillStyle = '#b6b6b0';
  ctx.fillRect(0, 0, 512, 512);

  const cell = 128; //2 м
  // Лёгкий тон каждой плиты — бетон не однороден.
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      const v = Math.floor(rnd() * 14) - 7;
      ctx.fillStyle = `rgba(${128 + v},${128 + v},${122 + v},0.16)`;
      ctx.fillRect(gx * cell, gy * cell, cell, cell);
    }
  }

  // Швы: тёмная линия + светлая фаска со стороны плиты.
  ctx.strokeStyle = '#8d8d87';
  ctx.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    const p = i * cell;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(214,214,208,0.7)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const p = i * cell + 2;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }

  // Зерно бетона.
  for (let i = 0; i < 4500; i++) {
    const v = rnd();
    const g = Math.floor(150 + v * 60);
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, `rgba(${g},${g},${g - 6},0.5)`);
  }
  for (let i = 0; i < 500; i++) {
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, 'rgba(94,94,88,0.45)');
  }

  return finishTexture(disposer, c.canvas);
}

// ---------------------------------------------------------------------------
// Трава (газоны)
// ---------------------------------------------------------------------------

/**
 * Газон: смесь зелёных оттенков, травинки-мазки, сухие пятна и тени.
 * Холст512 =4 м (GRASS_TILE_M).
 */
export function createGrassTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(512);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0x6a551209);

  ctx.fillStyle = '#5f7d3f';
  ctx.fillRect(0, 0, 512, 512);

  // Мягкие пятна разной густоты.
  if (typeof ctx.createRadialGradient === 'function') {
    for (let i = 0; i < 46; i++) {
      const x = rnd() * 512;
      const y = rnd() * 512;
      const rad = 26 + rnd() * 70;
      const dark = rnd() > 0.45;
      wrapped(512, x, y, rad, (px, py) => {
        const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
        if (dark) {
          g.addColorStop(0, 'rgba(52,74,34,0.30)');
          g.addColorStop(1, 'rgba(52,74,34,0)');
        } else {
          g.addColorStop(0, 'rgba(126,154,84,0.28)');
          g.addColorStop(1, 'rgba(126,154,84,0)');
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  // Травинки: короткие мазки в4 зелёных оттенках.
  const blades = ['#4e6e33', '#6d8f47', '#7fa054', '#87a45c'];
  for (let i = 0; i < 5200; i++) {
    const x = rnd() * 512;
    const y = rnd() * 512;
    const len = 2 + rnd() * 4;
    const col = blades[Math.floor(rnd() * blades.length)]!;
    wrapped(512, x, y, len + 2, (px, py) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (rnd() - 0.5) * 2, py - len);
      ctx.stroke();
    });
  }

  // Сухие пятна-выгорания.
  for (let i = 0; i < 26; i++) {
    const x = rnd() * 512;
    const y = rnd() * 512;
    const rad = 8 + rnd() * 22;
    wrapped(512, x, y, rad, (px, py) => {
      ctx.fillStyle = 'rgba(154,148,86,0.20)';
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // Тени между кустами.
  for (let i = 0; i < 1100; i++) {
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, 'rgba(38,54,28,0.5)');
  }

  return finishTexture(disposer, c.canvas);
}

// ---------------------------------------------------------------------------
// Фасад (панельный дом)
// ---------------------------------------------------------------------------

/** Набор карт фасада (Блок2): цвет + рельеф + металл/шероховатость/ночной emissive окон. */
export interface FacadeTextures {
  readonly map: THREE.CanvasTexture;
  readonly normalMap: THREE.CanvasTexture | null;
  readonly metalnessMap: THREE.CanvasTexture;
  readonly roughnessMap: THREE.CanvasTexture;
  readonly emissiveMap: THREE.CanvasTexture;
}

/**
 * Панельный дом: бетон с швами панелей, окна3×3 м с рамами/стёклами,
 * подоконники и балконы. Холст512 =6 м (FACADE_TILE_M), оконная ячейка
 * 256 px =3 м → текстура не растягивается на больших стенах (UV в метрах).
 *
 * Блок2: параллельно рисуются маски окон —
 *  metalnessMap: стёкла белые (металл → отражения env), бетон чёрный;
 *  roughnessMap: бетон светлый (~0.9), стёкла тёмные (~0.15, гладкие);
 *  emissiveMap: ~45% окон тёплым светом (ночью светятся через emissiveIntensity);
 *  normalMap: Sobel из яркости (окна вдавлены, рамы выступают).
 */
export function createFacadeTexture(disposer: RenderDisposer): FacadeTextures | null {
  const c = makeCanvas(512);
  if (!c) return null;
  const { ctx } = c;
  const metalC = makeCanvas(512);
  const roughC = makeCanvas(512);
  const emissiveC = makeCanvas(512);
  if (!metalC || !roughC || !emissiveC) return null;
  const mctx = metalC.ctx;
  const rctx = roughC.ctx;
  const ectx = emissiveC.ctx;
  mctx.fillStyle = '#000000';
  mctx.fillRect(0, 0, 512, 512);
  rctx.fillStyle = '#e6e6e6';
  rctx.fillRect(0, 0, 512, 512);
  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, 512, 512);
  const rnd = mulberry32(0xface11ade);
  const rndE = mulberry32(0x1a2b3c4d);

  // Бетонная база.
  ctx.fillStyle = '#c4baa9';
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 5200; i++) {
    const v = rnd();
    const g = Math.floor(176 + v * 44);
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, `rgba(${g},${g - 6},${g - 20},0.4)`);
  }
  for (let i = 0; i < 700; i++) {
    speck(ctx, 512, rnd() * 512, rnd() * 512, 1, 1, 'rgba(140,130,114,0.4)');
  }

  // Швы панелей: сетка3 м (256 px) + тонкие горизонтальные стыки плит.
  ctx.strokeStyle = 'rgba(150,140,124,0.85)';
  ctx.lineWidth = 3;
  for (const p of [0, 256, 512]) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(166,156,140,0.5)';
  ctx.lineWidth = 1;
  for (let p = 128; p < 512; p += 128) {
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }

  //2×2 оконные ячейки: окно1.6×1.5 м по центру ячейки, якорь — верх ячейки.
  const winW = 136; //1.6 м
  const winH = 128; //1.5 м
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 2; col++) {
      const cellX = col * 256;
      const cellY = row * 256;
      const wx = cellX + (256 - winW) / 2;
      const wy = cellY + 51; // окно в нижней части ячейки (потолок комнаты сверху)

      // Подоконник.
      ctx.fillStyle = '#ddd7cb';
      ctx.fillRect(wx - 6, wy + winH, winW + 12, 7);

      // Рама.
      ctx.fillStyle = '#eae6dc';
      ctx.fillRect(wx - 5, wy - 5, winW + 10, winH + 10);

      // Стекло: вертикальный градиент + отражение неба.
      if (typeof ctx.createLinearGradient === 'function') {
        const g = ctx.createLinearGradient(wx, wy, wx, wy + winH);
        g.addColorStop(0, '#46586e');
        g.addColorStop(0.5, '#33404f');
        g.addColorStop(1, '#2c3744');
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = '#33404f';
      }
      ctx.fillRect(wx, wy, winW, winH);

      // Блок2 — маски стекла: металл (отражение env), гладкая шероховатость.
      mctx.fillStyle = '#f2f2f2';
      mctx.fillRect(wx, wy, winW, winH);
      rctx.fillStyle = '#262626';
      rctx.fillRect(wx, wy, winW, winH);
      // Ночной emissive: ~45% окон тёплые (отдельный ГПСЧ — не ломает
      // детерминизм основного холста). Рамы/переплёт остаются тёмными.
      if (rndE() > 0.55) {
        const warm = rndE() > 0.3 ? '255,214,150' : '255,236,196';
        ectx.fillStyle = `rgb(${warm})`;
        ectx.fillRect(wx + 2, wy + 2, winW - 4, winH - 4);
      }

      // Блик отражения (диагональ).
      ctx.fillStyle = 'rgba(214,230,244,0.16)';
      ctx.beginPath();
      ctx.moveTo(wx, wy);
      ctx.lineTo(wx + winW * 0.55, wy);
      ctx.lineTo(wx, wy + winH * 0.7);
      ctx.closePath();
      ctx.fill();

      // Переплёт (на масках — неметаллическая крашеная рама).
      ctx.fillStyle = '#eae6dc';
      ctx.fillRect(wx + winW / 2 - 2, wy, 4, winH);
      ctx.fillRect(wx, wy + winH / 2 - 2, winW, 4);
      mctx.fillStyle = '#000000';
      mctx.fillRect(wx + winW / 2 - 2, wy, 4, winH);
      mctx.fillRect(wx, wy + winH / 2 - 2, winW, 4);
      rctx.fillStyle = '#d0d0d0';
      rctx.fillRect(wx + winW / 2 - 2, wy, 4, winH);
      rctx.fillRect(wx, wy + winH / 2 - 2, winW, 4);
      ectx.fillStyle = '#000000';
      ectx.fillRect(wx + winW / 2 - 2, wy, 4, winH);
      ectx.fillRect(wx, wy + winH / 2 - 2, winW, 4);

      // Балкон (~35% ячеек): лента с ограждением под окном.
      if (rnd() > 0.65) {
        const by = wy + winH + 7;
        ctx.fillStyle = '#b3a996';
        ctx.fillRect(cellX + 18, by, 220, 44);
        ctx.strokeStyle = 'rgba(88,82,72,0.75)';
        ctx.lineWidth = 2;
        for (let rx = cellX + 26; rx < cellX + 232; rx += 14) {
          ctx.beginPath();
          ctx.moveTo(rx, by + 4);
          ctx.lineTo(rx, by + 40);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(cellX + 18, by + 4);
        ctx.lineTo(cellX + 238, by + 4);
        ctx.stroke();
      }
    }
  }

  const map = finishTexture(disposer, c.canvas);
  const metalnessMap = finishTexture(disposer, metalC.canvas, false);
  const roughnessMap = finishTexture(disposer, roughC.canvas, false);
  const emissiveMap = finishTexture(disposer, emissiveC.canvas);
  const normalMap = deriveNormalMap(disposer, map, 1.6, 512);
  return { map, normalMap, metalnessMap, roughnessMap, emissiveMap };
}

// ---------------------------------------------------------------------------
// Крыша (рубероид)
// ---------------------------------------------------------------------------

/** Тёмный рубероид: крошка-гравий и полосы рулонов. Холст512 =2 м (ROOF_TILE_M). */
export function createRoofTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(512);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0x400b3d51);

  ctx.fillStyle = '#4b463f';
  ctx.fillRect(0, 0, 512, 512);

  // Полосы рулонов (шаг1 м =256 px): стык + светлая кромка.
  ctx.fillStyle = 'rgba(30,28,25,0.35)';
  ctx.fillRect(0, 254, 512, 4);
  ctx.fillStyle = 'rgba(104,98,88,0.30)';
  ctx.fillRect(0, 258, 512, 2);
  ctx.fillRect(0, 0, 512, 2);
  ctx.fillRect(0, 510, 512, 2);

  // Крошка.
  for (let i = 0; i < 9500; i++) {
    const v = rnd();
    let col: string;
    if (v > 0.66) col = 'rgba(96,90,80,0.7)';
    else if (v > 0.33) col = 'rgba(58,54,48,0.75)';
    else col = 'rgba(120,112,98,0.5)';
    speck(ctx, 512, rnd() * 512, rnd() * 512, v > 0.9 ? 2 : 1, v > 0.9 ? 2 : 1, col);
  }
  // Мягкие протечки-пятна.
  if (typeof ctx.createRadialGradient === 'function') {
    for (let i = 0; i < 10; i++) {
      const x = rnd() * 512;
      const y = rnd() * 512;
      const rad = 30 + rnd() * 60;
      wrapped(512, x, y, rad, (px, py) => {
        const g = ctx.createRadialGradient(px, py, 0, px, py, rad);
        g.addColorStop(0, 'rgba(34,32,28,0.30)');
        g.addColorStop(1, 'rgba(34,32,28,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  return finishTexture(disposer, c.canvas);
}

// ---------------------------------------------------------------------------
// Кора и листва (деревья)
// ---------------------------------------------------------------------------

/** Кора ствола: вертикальные потёки-волокна коричневых оттенков. Холст256. */
export function createBarkTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(256);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0xba4c0ff);

  ctx.fillStyle = '#6b5140';
  ctx.fillRect(0, 0, 256, 256);

  // Вертикальные волокна на всю высоту — бесшовно по Y автоматически.
  for (let i = 0; i < 260; i++) {
    const x = rnd() * 256;
    const w = 1 + rnd() * 2;
    const v = rnd();
    const col =
      v > 0.5 ? `rgba(88,64,48,${0.35 + rnd() * 0.4})` : `rgba(126,100,76,${0.3 + rnd() * 0.35})`;
    ctx.fillStyle = col;
    ctx.fillRect(x, 0, w, 256);
    // Разрывы волокон.
    for (let k = 0; k < 4; k++) {
      ctx.fillStyle = 'rgba(70,52,40,0.5)';
      ctx.fillRect(x, rnd() * 256, w, 3 + rnd() * 8);
    }
  }
  // Тёмные трещинки и точки.
  for (let i = 0; i < 900; i++) {
    speck(ctx, 256, rnd() * 256, rnd() * 256, 1, 1 + Math.floor(rnd() * 3), 'rgba(48,36,28,0.55)');
  }

  return finishTexture(disposer, c.canvas);
}

/**
 * Листва для Cross-Billboard (Блок3): силуэт кроны на ПРОЗРАЧНОМ фоне —
 * материал рендерится с alphaTest, свет и тени проходят сквозь просветы.
 * Холст256 = вся плоскость кроны (UV плоскости 0..1, без тайлинга).
 */
export function createLeafTexture(disposer: RenderDisposer): THREE.CanvasTexture | null {
  const c = makeCanvas(256);
  if (!c) return null;
  const { ctx } = c;
  const rnd = mulberry32(0x1eaf011);
  const greens = ['#4c873b', '#5b9847', '#6aa653', '#3d7135', '#77ae5b'];

  // Один цельный, слегка неровный силуэт вместо множества крупных «горошин».
  const phase = rnd() * Math.PI * 2;
  ctx.beginPath();
  for (let i = 0; i < 64; i++) {
    const angle = (i / 64) * Math.PI * 2;
    const radius = 108 + Math.sin(angle * 5 + phase) * 7 + Math.sin(angle * 9 - phase) * 3;
    const x = 128 + Math.cos(angle) * radius;
    const y = 128 + Math.sin(angle) * radius * 0.94;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.save();
  ctx.clip();

  const base = ctx.createRadialGradient(92, 70, 8, 132, 132, 150);
  base.addColorStop(0, '#78b45b');
  base.addColorStop(0.48, '#568e43');
  base.addColorStop(1, '#315e30');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);

  // Мягкие перекрывающиеся группы листвы добавляют объём без резких пятен.
  for (let i = 0; i < 34; i++) {
    const angle = rnd() * Math.PI * 2;
    const distance = Math.sqrt(rnd()) * 80;
    const x = 128 + Math.cos(angle) * distance;
    const y = 128 + Math.sin(angle) * distance * 0.88;
    const rx = 18 + rnd() * 20;
    const ry = rx * (0.55 + rnd() * 0.4);
    ctx.globalAlpha = 0.14 + rnd() * 0.12;
    ctx.fillStyle = greens[Math.floor(rnd() * greens.length)]!;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, angle * 0.25, 0, Math.PI * 2);
    ctx.fill();
  }

  // Мелкие вытянутые листочки — неброская фактура, не чёрные круглые отверстия.
  for (let i = 0; i < 190; i++) {
    const angle = rnd() * Math.PI * 2;
    const distance = Math.sqrt(rnd()) * 99;
    const x = 128 + Math.cos(angle) * distance;
    const y = 128 + Math.sin(angle) * distance;
    const rx = 2 + rnd() * 3.2;
    ctx.globalAlpha = 0.22 + rnd() * 0.22;
    ctx.fillStyle = greens[Math.floor(rnd() * greens.length)]!;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, rx * (0.42 + rnd() * 0.2), rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  // Несколько маленьких просветов, чтобы листва не выглядела пластиковой.
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = 0.78;
  for (let i = 0; i < 18; i++) {
    const angle = rnd() * Math.PI * 2;
    const distance = Math.sqrt(rnd()) * 88;
    const x = 128 + Math.cos(angle) * distance;
    const y = 128 + Math.sin(angle) * distance;
    const r = 1.5 + rnd() * 1.8;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  return finishTexture(disposer, c.canvas);
}
