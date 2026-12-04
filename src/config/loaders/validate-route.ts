import type { RouteConfig, RouteStopScheduleConfig } from '../types/route';
import type { StopsConfig } from '../types/stops';
import {
  assertFiniteNumber,
  assertFinitePositive,
  ConfigValidationError,
  isRecord
} from './validation-error';

export function validateRouteConfig(raw: unknown, stopsCfg?: StopsConfig): RouteConfig {
  const issues: string[] = [];

  if (!isRecord(raw)) {
    throw new ConfigValidationError('route', ['Корень конфига должен быть объектом']);
  }

  const id = raw['id'];
  if (typeof id !== 'string' || id.length === 0) {
    issues.push('id должен быть непустой строкой');
  }

  const name = raw['name'];
  if (typeof name !== 'string' || name.length === 0) {
    issues.push('name должен быть непустой строкой');
  }

  const terminalStopId = raw['terminalStopId'];
  if (typeof terminalStopId !== 'string' || terminalStopId.length === 0) {
    issues.push('terminalStopId должен быть непустой строкой');
  }

  const rawStops = raw['stops'];
  const stops: RouteStopScheduleConfig[] = [];
  const seenIds = new Set<string>();
  let prevTime = -1;

  if (!Array.isArray(rawStops) || rawStops.length === 0) {
    issues.push('stops должен содержать хотя бы 1 остановку');
  } else {
    for (let i = 0; i < rawStops.length; i++) {
      const s = rawStops[i];
      if (!isRecord(s)) {
        issues.push(`stops[${i}] должен быть объектом`);
        continue;
      }

      const stopId = s['stopId'];
      if (typeof stopId !== 'string' || stopId.length === 0) {
        issues.push(`stops[${i}].stopId обязателен`);
      } else {
        if (seenIds.has(stopId)) {
          issues.push(`stops[${i}].stopId "${stopId}" дублируется`);
        }
        seenIds.add(stopId);
        if (stopsCfg && !stopsCfg.stops.some((st) => st.id === stopId)) {
          issues.push(`stops[${i}].stopId "${stopId}" отсутствует в StopsConfig`);
        }
      }

      const scheduledTimeSec = s['scheduledTimeSec'];
      if (assertFiniteNumber(scheduledTimeSec, `stops[${i}].scheduledTimeSec`, issues)) {
        if (scheduledTimeSec < 0) {
          issues.push(`stops[${i}].scheduledTimeSec должен быть >= 0`);
        } else if (scheduledTimeSec < prevTime) {
          issues.push(`stops[${i}].scheduledTimeSec должен идти неубывающе`);
        }
        prevTime = scheduledTimeSec;
      }

      assertFinitePositive(s['toleranceSec'], `stops[${i}].toleranceSec`, issues);

      if (typeof stopId === 'string' && typeof scheduledTimeSec === 'number') {
        stops.push({
          stopId,
          scheduledTimeSec,
          toleranceSec: typeof s['toleranceSec'] === 'number' ? s['toleranceSec'] : 1
        });
      }
    }

    const lastStop = stops[stops.length - 1];
    if (typeof terminalStopId === 'string' && (!lastStop || lastStop.stopId !== terminalStopId)) {
      issues.push(
        `terminalStopId "${terminalStopId}" должен совпадать с последней остановкой маршрута`
      );
    }
  }

  if (issues.length > 0) {
    throw new ConfigValidationError('route', issues);
  }

  return raw as unknown as RouteConfig;
}
