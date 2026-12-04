import type {
  CityMapConfig,
  CityMapDepot,
  CityMapRoadKind,
  CityMapZoneType
} from '../types/city-map';
import {
  assertFiniteNumber,
  assertFinitePositive,
  assertNonEmptyString,
  ConfigValidationError,
  isRecord
} from './validation-error';

const VALID_ZONE_TYPES = new Set<string>(['lake', 'park'] satisfies CityMapZoneType[]);
const VALID_ROAD_KINDS = new Set<string>(['arterial', 'diagonal', 'ring'] satisfies CityMapRoadKind[]);

export function validateCityMapConfig(raw: unknown): CityMapConfig {
  const issues: string[] = [];
  if (!isRecord(raw)) {
    throw new ConfigValidationError('city-map', ['Корневое значение должно быть объектом']);
  }

  assertNonEmptyString(raw['id'], 'id', issues);
  assertNonEmptyString(raw['version'], 'version', issues);
  assertNonEmptyString(raw['name'], 'name', issues);
  assertFiniteNumber(raw['groundY'], 'groundY', issues);

  if (!isRecord(raw['boundsM'])) {
    issues.push('boundsM должен быть объектом');
  } else {
    assertFinitePositive(raw['boundsM']['width'], 'boundsM.width', issues);
    assertFinitePositive(raw['boundsM']['depth'], 'boundsM.depth', issues);
  }

  if (assertFinitePositive(raw['wireHeightM'], 'wireHeightM', issues)) {
    const h = raw['wireHeightM'] as number;
    if (h < 4.2 || h > 7.0) {
      issues.push('wireHeightM должен быть в диапазоне [4.2, 7.0] м');
    }
  }

  if (assertFinitePositive(raw['wireLaneOffsetM'], 'wireLaneOffsetM', issues)) {
    const offset = raw['wireLaneOffsetM'] as number;
    if (offset > 12.0) {
      issues.push('wireLaneOffsetM не должен превышать 12.0 м');
    }
  }

  // Зоны (озёра и парки)
  const zoneIds = new Set<string>();
  if (!Array.isArray(raw['zones']) || raw['zones'].length === 0) {
    issues.push('zones должен содержать хотя бы 1 зону');
  } else {
    raw['zones'].forEach((z, idx) => {
      if (!isRecord(z)) {
        issues.push(`zones[${idx}] должен быть объектом`);
        return;
      }
      const zId = z['id'];
      const okId = assertNonEmptyString(zId, `zones[${idx}].id`, issues);
      assertNonEmptyString(z['name'], `zones[${idx}].name`, issues);
      const zType = z['type'];
      if (typeof zType !== 'string' || !VALID_ZONE_TYPES.has(zType)) {
        issues.push(`zones[${idx}].type должен быть 'lake' | 'park'`);
      }
      assertFiniteNumber(z['x'], `zones[${idx}].x`, issues);
      assertFiniteNumber(z['z'], `zones[${idx}].z`, issues);
      assertFinitePositive(z['width'], `zones[${idx}].width`, issues);
      assertFinitePositive(z['depth'], `zones[${idx}].depth`, issues);

      if (okId && typeof zId === 'string') {
        if (zoneIds.has(zId)) {
          issues.push(`Дубликат zones.id "${zId}"`);
        } else {
          zoneIds.add(zId);
        }
      }
    });
  }

  // Депо на конечных станциях
  const depotIds = new Set<string>();
  const parsedDepots: CityMapDepot[] = [];
  if (!Array.isArray(raw['depots']) || raw['depots'].length === 0) {
    issues.push('depots должен содержать хотя бы 1 депо');
  } else {
    raw['depots'].forEach((d, idx) => {
      if (!isRecord(d)) {
        issues.push(`depots[${idx}] должен быть объектом`);
        return;
      }
      const dId = d['id'];
      const okId = assertNonEmptyString(dId, `depots[${idx}].id`, issues);
      assertNonEmptyString(d['name'], `depots[${idx}].name`, issues);
      let okPos = false;
      if (!isRecord(d['position'])) {
        issues.push(`depots[${idx}].position должен быть объектом { x, z }`);
      } else {
        const okX = assertFiniteNumber(d['position']['x'], `depots[${idx}].position.x`, issues);
        const okZ = assertFiniteNumber(d['position']['z'], `depots[${idx}].position.z`, issues);
        okPos = okX && okZ;
      }
      const okR = assertFinitePositive(d['radius'], `depots[${idx}].radius`, issues);

      if (okId && typeof dId === 'string') {
        if (depotIds.has(dId)) {
          issues.push(`Дубликат depots.id "${dId}"`);
        } else {
          depotIds.add(dId);
        }
      }
      if (okId && okPos && okR) {
        parsedDepots.push(d as unknown as CityMapDepot);
      }
    });
  }

  // Дороги (магистрали шириной 20-30 м и прочие)
  const roadIds = new Set<string>();
  if (!Array.isArray(raw['roads']) || raw['roads'].length === 0) {
    issues.push('roads должен содержать хотя бы 1 дорогу');
  } else {
    raw['roads'].forEach((r, idx) => {
      if (!isRecord(r)) {
        issues.push(`roads[${idx}] должен быть объектом`);
        return;
      }
      const rId = r['id'];
      const okId = assertNonEmptyString(rId, `roads[${idx}].id`, issues);
      assertNonEmptyString(r['name'], `roads[${idx}].name`, issues);
      const rKind = r['kind'];
      if (typeof rKind !== 'string' || !VALID_ROAD_KINDS.has(rKind)) {
        issues.push(`roads[${idx}].kind должен быть 'arterial' | 'diagonal' | 'ring'`);
      }
      if (assertFinitePositive(r['widthM'], `roads[${idx}].widthM`, issues)) {
        const w = r['widthM'] as number;
        if (w < 12 || w > 40) {
          issues.push(`roads[${idx}].widthM должен быть в диапазоне [12, 40] м`);
        }
      }
      if (typeof r['twoWay'] !== 'boolean') {
        issues.push(`roads[${idx}].twoWay должен быть boolean`);
      }

      const pts = r['points'];
      if (!Array.isArray(pts) || pts.length < 2) {
        issues.push(`roads[${idx}].points должен содержать минимум 2 точки [x, z]`);
      } else {
        let totalLen = 0;
        for (let pIdx = 0; pIdx < pts.length; pIdx++) {
          const pt = pts[pIdx];
          if (
            !Array.isArray(pt) ||
            pt.length !== 2 ||
            typeof pt[0] !== 'number' ||
            !Number.isFinite(pt[0]) ||
            typeof pt[1] !== 'number' ||
            !Number.isFinite(pt[1])
          ) {
            issues.push(`roads[${idx}].points[${pIdx}] должен быть [x, z] из конечных чисел`);
          } else if (pIdx > 0) {
            const prev = pts[pIdx - 1] as [number, number];
            totalLen += Math.hypot(pt[0] - prev[0], pt[1] - prev[1]);
          }
        }
        if (totalLen <= 0.5) {
          issues.push(`roads[${idx}] имеет вырожденную нулевую длину`);
        }
      }

      if (okId && typeof rId === 'string') {
        if (roadIds.has(rId)) {
          issues.push(`Дубликат roads.id "${rId}"`);
        } else {
          roadIds.add(rId);
        }
      }
    });
  }

  // Остановки
  const stopIds = new Set<string>();
  if (!Array.isArray(raw['stops']) || raw['stops'].length === 0) {
    issues.push('stops должен содержать хотя бы 1 остановку');
  } else {
    raw['stops'].forEach((s, idx) => {
      if (!isRecord(s)) {
        issues.push(`stops[${idx}] должен быть объектом`);
        return;
      }
      const sId = s['id'];
      const okId = assertNonEmptyString(sId, `stops[${idx}].id`, issues);
      assertNonEmptyString(s['name'], `stops[${idx}].name`, issues);
      const roadId = s['roadId'];
      if (typeof roadId !== 'string' || !roadIds.has(roadId)) {
        issues.push(`stops[${idx}].roadId ссылается на несуществующую дорогу "${String(roadId)}"`);
      }
      assertFiniteNumber(s['x'], `stops[${idx}].x`, issues);
      assertFiniteNumber(s['z'], `stops[${idx}].z`, issues);

      if (okId && typeof sId === 'string') {
        if (stopIds.has(sId)) {
          issues.push(`Дубликат stops.id "${sId}"`);
        } else {
          stopIds.add(sId);
        }
      }
    });
  }

  // Проверяем, что для каждого депо заданы валидные параметры
  if (parsedDepots.length === 0 && issues.length === 0) {
    issues.push('depots не может быть пустым');
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('city-map', issues);
  }

  return raw as unknown as CityMapConfig;
}
