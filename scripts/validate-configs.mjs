import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv from 'ajv';

const root = resolve(import.meta.dirname, '..');
const ajv = new Ajv({ allErrors: true, strict: true });

function loadJson(relPath) {
  return JSON.parse(readFileSync(join(root, relPath), 'utf8'));
}

const validators = {
  trolleybus: ajv.compile(loadJson('configs/schemas/trolleybus.schema.json')),
  catenary: ajv.compile(loadJson('configs/schemas/catenary.schema.json')),
  wireGraph: ajv.compile(loadJson('configs/schemas/wire-graph.schema.json')),
  simSettings: ajv.compile(loadJson('configs/schemas/sim-settings.schema.json')),
  stops: ajv.compile(loadJson('configs/schemas/stops.schema.json')),
  route: ajv.compile(loadJson('configs/schemas/route.schema.json')),
  roadside: ajv.compile(loadJson('configs/schemas/roadside.schema.json')),
  cityMap: ajv.compile(loadJson('configs/schemas/city-map.schema.json'))
};

let failed = false;

function checkFile(relPath, validator) {
  const data = loadJson(relPath);
  const ok = validator(data);
  if (!ok) {
    failed = true;
    console.error(`❌ ${relPath}:`, validator.errors);
  } else {
    console.log(`✅ ${relPath}`);
  }
}

for (const file of readdirSync(join(root, 'configs/vehicles')).filter((f) => f.endsWith('.json'))) {
  checkFile(`configs/vehicles/${file}`, validators.trolleybus);
}

for (const file of readdirSync(join(root, 'configs/catenary')).filter((f) => f.endsWith('.json'))) {
  checkFile(`configs/catenary/${file}`, validators.catenary);
}

checkFile('configs/sim-settings.json', validators.simSettings);
checkFile('configs/sim-settings.debug-roadside.json', validators.simSettings);
checkFile('configs/sim-settings.debug-city.json', validators.simSettings);
checkFile('configs/stops.json', validators.stops);
checkFile('configs/roadside.json', validators.roadside);
checkFile('configs/city-map.json', validators.cityMap);

for (const file of readdirSync(join(root, 'configs/routes')).filter((f) => f.endsWith('.json'))) {
  checkFile(`configs/routes/${file}`, validators.route);
}

for (const file of readdirSync(join(root, 'configs/wire-graphs')).filter((f) => f.endsWith('.json'))) {
  checkFile(`configs/wire-graphs/${file}`, validators.wireGraph);
}

if (failed) {
  process.exit(1);
}
