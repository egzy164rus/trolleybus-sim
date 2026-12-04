import {
  formatRoadsideMeasurementSummary,
  ROADSIDE_MEASURE_DURATION_MS,
  ROADSIDE_MEASURE_SAMPLE_INTERVAL_MS,
  RoadsideMeasurementTracker
} from '../../src/app/hud/debug-hud';
import { describe, expect, it } from 'vitest';

describe('app/hud/RoadsideMeasurementTracker (60s iPhone roadside measurement)', () => {
  it('computes rolling 60s FPS window and completes 60s measurement with 100ms sampling', () => {
    const tracker = new RoadsideMeasurementTracker();
    const perf = {
      shadowsEnabled: true,
      geometries: 24,
      textures: 5,
      calls: 14,
      triangles: 4200,
      programs: 4,
      roadsideInstances: 244
    };

    // Прогреваем rolling window (окно 500 мс: с t=1000 до t=1500, 30 кадров = 60 FPS)
    let nowMs = 1000;
    tracker.recordFrame(nowMs, perf);
    for (let i = 1; i <= 30; i++) {
      nowMs = 1000 + (500 * i) / 30;
      tracker.recordFrame(nowMs, perf);
    }

    const rolling1 = tracker.getRollingFps();
    expect(rolling1.avg).toBeGreaterThan(50);

    // Запускаем замер 60 сек
    tracker.startMeasurement(nowMs);
    expect(tracker.getState()).toBe('running');

    // Имитируем 600 интервалов по 100 мс (60 000 мс), по 3 кадра за 100 мс (30 FPS)
    const steps = ROADSIDE_MEASURE_DURATION_MS / ROADSIDE_MEASURE_SAMPLE_INTERVAL_MS;
    for (let s = 1; s <= steps; s++) {
      const base = nowMs + (s - 1) * ROADSIDE_MEASURE_SAMPLE_INTERVAL_MS;
      tracker.recordFrame(base + 33, { ...perf, calls: 12, triangles: 4000 });
      tracker.recordFrame(base + 66, { ...perf, calls: 13, triangles: 4100 });
      tracker.recordFrame(base + 100, {
        ...perf,
        calls: s === 10 ? 18 : 14,
        triangles: s === 10 ? 4800 : 4200
      });
    }

    expect(tracker.getState()).toBe('completed');
    const summary = tracker.getSummary();
    expect(summary).not.toBeNull();
    expect(summary!.maxDrawCalls).toBe(18);
    expect(summary!.maxTriangles).toBe(4800);
    expect(summary!.avgFps).toBeCloseTo(30, 0);
    expect(summary!.minFps).toBeCloseTo(30, 0);
    expect(summary!.geometries).toBe(24);
    expect(summary!.textures).toBe(5);
    expect(summary!.programs).toBe(4);
    expect(summary!.roadsideInstances).toBe(244);

    const formatted = formatRoadsideMeasurementSummary(summary!);
    expect(formatted).toContain('=== ROADSIDE MEASUREMENT (60s) ===');
    expect(formatted).toContain('draw calls: avg 14 / max 18');
    expect(formatted).toContain('FPS:       avg 30 / min 30');
    expect(formatted).toContain('triangles: max 4800');
    expect(formatted).toContain('geometries: 24   textures: 5   programs: 4');
    expect(formatted).toContain('roadside instances: 244');

    tracker.resetMeasurement();
    expect(tracker.getState()).toBe('idle');
    expect(tracker.getSummary()).toBeNull();
  });
});
