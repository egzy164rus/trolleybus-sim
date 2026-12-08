import { describe, expect, it } from 'vitest';
import {
  buildCoreRouteBundle,
  type CoreMapData
} from '../../../src/core/city/core-map-loader';

/** Минимальный CoreMapData для проверки фильтрации остановок по маршруту. */
function fixtureCoreMap(): CoreMapData {
  return {
    metadata: {},
    nodes: [
      { id: 'stop_osm_1', x: 0, z: -100, type: 'stop', name: 'Первая', routes: ['7_forward'] },
      { id: 'stop_osm_2', x: 0, z: -200, type: 'stop', name: 'Вторая', routes: ['7_forward'] },
      { id: 'stop_osm_3', x: 0, z: -300, type: 'terminal', name: 'Конечная', routes: ['7_forward'] },
      // Чужая остановка другого маршрута — не должна попасть в выборку.
      { id: 'stop_osm_9', x: 50, z: 50, type: 'stop', name: 'Чужая', routes: ['12_forward'] },
      // Перекрёстки и прочие узлы игнорируются.
      { id: 'point_1', x: 1, z: 1, type: 'intersection' }
    ],
    road_corridors: [],
    wire_segments: [],
    poles: [],
    contact_polylines: [],
    routes: {
      '7_forward': {
        name: 'АМЗ → ЧМК',
        stops: ['stop_osm_1', 'stop_osm_2', 'stop_osm_3', 'stop_osm_missing']
      },
      '12_forward': { name: 'АМЗ → Молдавская', stops: ['stop_osm_9'] }
    },
    vehicle_paths: {},
    design_validation: {}
  };
}

describe('core/buildCoreRouteBundle (фильтрация остановок под маршрут)', () => {
  it('оставляет только остановки маршрута, в порядке расписания', () => {
    const bundle = buildCoreRouteBundle(fixtureCoreMap(), '7_forward');
    expect(bundle).not.toBeNull();
    const stops = bundle!.stops.stops;
    expect(stops.map((s) => s.id)).toEqual(['stop_osm_1', 'stop_osm_2', 'stop_osm_3']);
    expect(stops.map((s) => s.name)).toEqual(['Первая', 'Вторая', 'Конечная']);
    // Чужая остановка (12_forward) отфильтрована.
    expect(stops.some((s) => s.id === 'stop_osm_9')).toBe(false);
    // Отсутствующий в nodes id расписания пропускается без падения.
    expect(stops.some((s) => s.id === 'stop_osm_missing')).toBe(false);
  });

  it('строит расписание RouteConfig: terminal — последний, интервалы 90 с', () => {
    const bundle = buildCoreRouteBundle(fixtureCoreMap(), '7_forward');
    expect(bundle!.route.id).toBe('7_forward');
    expect(bundle!.route.name).toBe('АМЗ → ЧМК');
    expect(bundle!.route.terminalStopId).toBe('stop_osm_3');
    expect(bundle!.route.stops.map((s) => s.stopId)).toEqual([
      'stop_osm_1',
      'stop_osm_2',
      'stop_osm_3'
    ]);
    expect(bundle!.route.stops.map((s) => s.scheduledTimeSec)).toEqual([90, 180, 270]);
    expect(bundle!.route.stops.every((s) => s.toleranceSec === 45)).toBe(true);
  });

  it('возвращает null, если в маршруте меньше двух остановок с позицией', () => {
    // 12_forward: единственная остановка не проходит порог.
    expect(buildCoreRouteBundle(fixtureCoreMap(), '12_forward')).toBeNull();
    expect(buildCoreRouteBundle(fixtureCoreMap(), '99_forward')).toBeNull();
  });
});
