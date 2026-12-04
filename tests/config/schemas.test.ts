import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');

function readJson(relPath: string): unknown {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8'));
}

describe('JSON Schema validation of configs', () => {
  const ajv = new Ajv({ allErrors: true, strict: true });

  it('validates all vehicle configs against trolleybus.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/trolleybus.schema.json') as object);
    const files = readdirSync(join(root, 'configs/vehicles')).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const data = readJson(`configs/vehicles/${file}`);
      const ok = validate(data);
      expect(ok, JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('validates all catenary configs against catenary.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/catenary.schema.json') as object);
    const files = readdirSync(join(root, 'configs/catenary')).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const data = readJson(`configs/catenary/${file}`);
      const ok = validate(data);
      expect(ok, JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('validates sim-settings.json against sim-settings.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/sim-settings.schema.json') as object);
    const data = readJson('configs/sim-settings.json');
    const ok = validate(data);
    expect(ok, JSON.stringify(validate.errors)).toBe(true);

    const debugRoadsideData = readJson('configs/sim-settings.debug-roadside.json');
    const okDebug = validate(debugRoadsideData);
    expect(okDebug, JSON.stringify(validate.errors)).toBe(true);

    const debugCityData = readJson('configs/sim-settings.debug-city.json');
    const okDebugCity = validate(debugCityData);
    expect(okDebugCity, JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates stops.json against stops.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/stops.schema.json') as object);
    const data = readJson('configs/stops.json');
    const ok = validate(data);
    expect(ok, JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates route-1.json against route.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/route.schema.json') as object);
    const data = readJson('configs/routes/route-1.json');
    const ok = validate(data);
    expect(ok, JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates wire-graph configs against wire-graph.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/wire-graph.schema.json') as object);
    const files = readdirSync(join(root, 'configs/wire-graphs')).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const data = readJson(`configs/wire-graphs/${file}`);
      const ok = validate(data);
      expect(ok, JSON.stringify(validate.errors)).toBe(true);
    }
  });

  it('validates roadside.json against roadside.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/roadside.schema.json') as object);
    const data = readJson('configs/roadside.json');
    const ok = validate(data);
    expect(ok, JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates city-map.json against city-map.schema.json', () => {
    const validate = ajv.compile(readJson('configs/schemas/city-map.schema.json') as object);
    const data = readJson('configs/city-map.json');
    const ok = validate(data);
    expect(ok, JSON.stringify(validate.errors)).toBe(true);
  });
});
