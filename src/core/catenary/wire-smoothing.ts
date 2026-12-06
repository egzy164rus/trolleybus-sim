/**
 * Сглаживание геометрии контактных проводов ПЕРЕД загрузкой в физику.
 *
 * Зачем: в данных карты провода идут по осям дорог и содержат прямые углы
 * (до 90°+). Физика (`wire-model.intersectSegment`) работает с каждым
 * отрезком как с прямым сегментом, а штанга вычисляет углы через
 * `atan2(-dx, dz)` — резкий излом даёт скачок угла почти на 90° и
 * мгновенный сход `excessive_lateral_angle` ( maxYawDeviationRad = 0.65 ).
 *
 * Решение: скругление углов квадратичной кривой Безье (семейство
 * Chaikin/филлет): точка входа E и точка выхода X лежат ИСХОДНОЙ
 * линии (на расстоянии radiusM от вершины), касание в E/X совпадает
 * с направлением прямых — непрерывность касательной (G1), вершина
 * угла НЕ попадает в выход (иначе излом остался бы), концы цепочки
 * сохраняются ТОЧНО (важно: у физики нет snap-радиуса, зазор = wire_gap).
 *
 * Альтернатива (CatmullRomCurve3 через все вершины) отбрасывается для
 * физики по той причине, что она: (1) тянет в себя все длинные прямые
 * участки (лишние сегменты), (2) может выдавать overshoot на нерегулярной
 * сетке, (3) требует three.js в ядре симуляции. Филлет детерминирован,
 * чист по памяти и не зависит от рендера.
 *
 * Интеграция: результат подаётся в `WireEdge.controlPoints` —
 * `wire-graph-to-catenary.ts` уже превращает каждую пару соседних точек
 * в отдельный сегмент физики с правильным wireSpacingM.
 */

/** 2D-точка в мировых метрах (плоскость XZ). */
export interface WirePoint2 {
  readonly x: number;
  readonly z: number;
}

/** Точка цепочки с высотой провода. */
export interface WirePointY extends WirePoint2 {
  readonly y: number;
}

/** Сырой сегмент из `wire_segments` данных карты. */
export interface RawWireSegment {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly y: number;
  readonly side: string;
  readonly kind?: string;
}

/** Готовый для физики сегмент (та же форма, что выдаёт wire-graph-to-catenary). */
export interface PhysicsWireSegment {
  readonly start: WirePointY;
  readonly end: WirePointY;
  readonly side: string;
}

export interface WireSmoothOptions {
  /** Угол излома (градусы), начиная с которого вершина скругляется. */
  readonly cornerAngleDeg?: number;
  /** Радиус скругления, м (по данным рекомендовано 10–15). */
  readonly radiusM?: number;
  /** Максимальная длина шага вдоль дуги, м (≈1–2 м → 4–8° на сегмент). */
  readonly stepM?: number;
  /** Дедупликация последовательных точек ближе этого значения, м. */
  readonly dedupeEpsM?: number;
  /** Зазор от точки входа/выхода дуги до соседней (неугловой) вершины, м. */
  readonly legEndMarginM?: number;
}

const DEFAULTS = {
  // 10°: в данных есть изломы 10–30° — их тоже сглаживаем, чтобы
  // остаточный скачок yaw на вершине был ≤10° при пороге схода 37°.
  cornerAngleDeg: 10,
  radiusM: 12,
  stepM: 1.5,
  // Дедупликация < 1.0 м (≈ межпроводный зазор 0.96 м): (1) «прыжок» 0.135 м
  // — шум проектирования; (2) кластеры углов на ногах < 1 м (в данных есть
  // связка «15° + 0.84 м + 105°») — обе дуги туда не влезают, схлопываем
  // кластер в одну вершину и строим одну нормальную дугу.
  dedupeEpsM: 1,
  // Зазор до соседней (неугловой) вершины, м: точка выхода дуги не должна
  // совпасть с ней (иначе нулевой сегмент → рывок yaw в физике). Минимум —
  // 0.3 м: каждый дециметр ноги критичен для радиуса крутых поворотов.
  legEndMarginM: 0.3
} as const;

function dist(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

/** Зазор между двумя дугами на общем отрезке, м (не даёт им пересечься). */
const ARC_GAP = 0.3;

/** Угол излома в вершине prev→v→next, градусы (0 = прямая, 90 = угол). */
export function cornerTurnDeg(
  prev: WirePoint2,
  v: WirePoint2,
  next: WirePoint2
): number {
  const v1x = prev.x - v.x;
  const v1z = prev.z - v.z;
  const v2x = next.x - v.x;
  const v2z = next.z - v.z;
  const n1 = Math.hypot(v1x, v1z);
  const n2 = Math.hypot(v2x, v2z);
  if (n1 < 1e-9 || n2 < 1e-9) return 0;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (n1 * n2)));
  // acos даёт угол МЕЖДУ векторами "от вершины наружу": прямая = 180°,
  // излом 90° = 90°. Нам нужен излом: 180 − acos (0 = прямая).
  return 180 - (Math.acos(cos) * 180) / Math.PI;
}

/**
 * Скругляет углы цепочки точек. Концы (первая/последняя) сохраняются
 * бит-в-бит; высота y интерполируется линейно вдоль дуги.
 *
 * @param points упорядоченные точки цепочки (от fromNode к toNode)
 * @returns новые точки: прямые участки без изменений, углы — дугой
 */
export function smoothWirePolyline(
  points: readonly WirePointY[],
  options: WireSmoothOptions = {}
): WirePointY[] {
  const cornerAngleDeg = options.cornerAngleDeg ?? DEFAULTS.cornerAngleDeg;
  const radiusM = options.radiusM ?? DEFAULTS.radiusM;
  const stepM = options.stepM ?? DEFAULTS.stepM;
  const dedupeEpsM = options.dedupeEpsM ?? DEFAULTS.dedupeEpsM;
  const legEndMarginM = options.legEndMarginM ?? DEFAULTS.legEndMarginM;

  // 1. Дедупликация
  const pts: WirePointY[] = [];
  for (const p of points) {
    const last = pts[pts.length - 1];
    if (last && dist(last.x, last.z, p.x, p.z) < dedupeEpsM) continue;
    pts.push(p);
  }
  if (pts.length < 3) return pts.slice();

  // 2. Помечаем вершины-углы
  const isCorner: boolean[] = new Array(pts.length).fill(false);
  for (let i = 1; i < pts.length - 1; i++) {
    if (cornerTurnDeg(pts[i - 1]!, pts[i]!, pts[i + 1]!) >= cornerAngleDeg) {
      isCorner[i] = true;
    }
  }
  if (!isCorner.some(Boolean)) return pts.slice();

  // 3. Сборка результата.
  // Радиус каждого угла — максимально возможный (до radiusM): штанга держится
  // на вылет poleLength и «отстаёт» на старой прямой, поэтому радиус меньше
  // ~9–10 м даёт крен > порога схода. Соседние углы на общем отрезке не
  // пересекаются: следующий угол вычитывает занятое из длины отрезка.
  const out: WirePointY[] = [pts[0]!];
  let pendingInR = 0; // r предыдущего угла, занявшего начало этого отрезка
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1]!;
    const v = pts[i]!;
    const next = pts[i + 1]!;

    if (!isCorner[i]) {
      out.push(v);
      pendingInR = 0;
      continue;
    }

    const legPrev = dist(prev.x, prev.z, v.x, v.z);
    const legNext = dist(v.x, v.z, next.x, next.z);
    const turnDeg = cornerTurnDeg(prev, v, next);
    // Зазоры адаптивные: на длинных ногах — legEndMarginM, на коротких
    // (после дедупликации бывают ~1 м) — четверть ноги, чтобы угол
    // всё равно получил дугу, а не остался резким.
    const mIn = Math.min(legEndMarginM, legPrev * 0.25);
    const mOut = Math.min(legEndMarginM, legNext * 0.25);
    const availIn = pendingInR > 0 ? legPrev - pendingInR - ARC_GAP : legPrev - mIn;
    let availOut: number;
    if (i + 1 < pts.length - 1 && isCorner[i + 1]) {
      // Следующая вершина тоже угол: делим общий отрезок пропорционально
      // углам — крутой угол получает больше места, а мягкий не съедает ногу.
      const turnNext = cornerTurnDeg(v, pts[i + 1]!, pts[i + 2]!);
      const share = turnDeg / Math.max(1e-6, turnDeg + turnNext);
      availOut = (legNext - ARC_GAP) * share;
    } else {
      availOut = legNext - mOut;
    }
    const r = Math.min(radiusM, availIn, availOut);
    if (r < 0.3) {
      // Вырожденный угол — оставляем вершину как есть, ничего не заняли
      out.push(v);
      pendingInR = 0;
      continue;
    }
    pendingInR = r;

    // Точки входа/выхода ЛЕЖАТ на исходных отрезках (точное касание прямых)
    const u1x = (v.x - prev.x) / legPrev;
    const u1z = (v.z - prev.z) / legPrev;
    const u2x = (next.x - v.x) / legNext;
    const u2z = (next.z - v.z) / legNext;
    const ex = v.x - u1x * r;
    const ez = v.z - u1z * r;
    const xx = v.x + u2x * r;
    const xz = v.z + u2z * r;
    const ey = v.y - (v.y - prev.y) * (r / legPrev);
    const xy = v.y + (next.y - v.y) * (r / legNext);

    // Квадратичный Безье B(t) = (1-t)²·E + 2t(1-t)·V + t²·X.
    // Число шагов: (1) по длине контрольного многоугольника (консервативно),
    // (2) по углу — не более ~6° поворота касательной на один сегмент,
    // чтобы физика видела плавный набор yaw, а не скачок.
    const n = Math.max(2, Math.ceil((r + r) / stepM), Math.ceil(turnDeg / 6));

    // E заменяет вершину (вершина v в выход НЕ попадает — иначе излом останется)
    for (let s = 0; s <= n; s++) {
      const t = s / n;
      const w0 = (1 - t) * (1 - t);
      const w1 = 2 * t * (1 - t);
      const w2 = t * t;
      out.push({
        x: w0 * ex + w1 * v.x + w2 * xx,
        z: w0 * ez + w1 * v.z + w2 * xz,
        y: w0 * ey + w1 * v.y + w2 * xy
      });
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/** Разворачивает цепочку точек в список прямых сегментов для физики. */
export function polylineToSegments(
  points: readonly WirePointY[],
  side: string
): PhysicsWireSegment[] {
  const segs: PhysicsWireSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (dist(a.x, a.z, b.x, b.z) < 1e-6) continue;
    segs.push({ start: a, end: b, side });
  }
  return segs;
}

/**
 * Сцепляет сырые `wire_segments` в цепочки по общим концам (степень 2)
 * и сглаживает каждую. Узлы со степенью ≥3 (перекрёстки-развилки)
 * разрывают цепочку — там связность маршрута знает только
 * `contact_polylines` (см. smoothWirePolyline для них).
 */
export function smoothWireSegments(
  segments: readonly RawWireSegment[],
  options: WireSmoothOptions = {}
): PhysicsWireSegment[] {
  // Сетка группировки цепочек — фиксированная (0.3 м), не зависит от
  // dedupeEpsM: ячейки мельче шага дуги, но крупнее шума координат.
  const key = (x: number, z: number): string => `${Math.round(x / 0.3)},${Math.round(z / 0.3)}`;

  // Индекс: точка → сегменты (по номеру конца)
  const at = new Map<string, Array<{ seg: RawWireSegment; end: 1 | 2 }>>();
  for (const seg of segments) {
    for (const [k, end] of [
      [key(seg.x1, seg.z1), 1],
      [key(seg.x2, seg.z2), 2]
    ] as const) {
      let list = at.get(k);
      if (!list) {
        list = [];
        at.set(k, list);
      }
      list.push({ seg, end });
    }
  }

  const used = new Set<RawWireSegment>();
  const result: PhysicsWireSegment[] = [];

  const endpointOf = (s: RawWireSegment, end: 1 | 2): WirePointY =>
    end === 1
      ? { x: s.x1, z: s.z1, y: s.y }
      : { x: s.x2, z: s.z2, y: s.y };

  for (const start of segments) {
    if (used.has(start)) continue;
    used.add(start);

    // Двигаемся вперёд от второго конца
    const chain: WirePointY[] = [
      endpointOf(start, 1),
      endpointOf(start, 2)
    ];
    const side = start.side;
    let grew = true;
    while (grew) {
      grew = false;
      const tail = chain[chain.length - 1]!;
      const candidates = at.get(key(tail.x, tail.z)) ?? [];
      if (candidates.length !== 2) break; // degree≠2 — узел, цепочка заканчивается
      for (const c of candidates) {
        if (used.has(c.seg) || c.seg.side !== side) continue;
        used.add(c.seg);
        chain.push(endpointOf(c.seg, c.end === 1 ? 2 : 1));
        grew = true;
        break;
      }
    }

    // Назад от первого конца
    grew = true;
    while (grew) {
      grew = false;
      const head = chain[0]!;
      const candidates = at.get(key(head.x, head.z)) ?? [];
      if (candidates.length !== 2) break;
      for (const c of candidates) {
        if (used.has(c.seg) || c.seg.side !== side) continue;
        used.add(c.seg);
        chain.unshift(endpointOf(c.seg, c.end === 1 ? 2 : 1));
        grew = true;
        break;
      }
    }

    result.push(...polylineToSegments(smoothWirePolyline(chain, options), side));
  }
  return result;
}
