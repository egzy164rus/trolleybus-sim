#!/usr/bin/env node
/**
 * Запускалка автопилота: прогоняет scripts/autopilot.ts через vite-node
 * (даёт алиасы @core/@config из vite.config.ts и транспиляцию TS).
 *
 * Использование:
 *   node scripts/autopilot-run.mjs
 *   AP_SPEED=12 AP_TILE=tile_6_6 node scripts/autopilot-run.mjs
 *   AP_NO_SMOOTH=1 node scripts/autopilot-run.mjs   # контрольный прогон без сглаживания
 *
 * Exit code: 0 — ноль сходов; 1 — были сходы/зависание; 2 — ошибка запуска.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'node_modules', '.bin', 'vite-node');
const entry = join(root, 'scripts', 'autopilot.ts');

if (!existsSync(bin)) {
  console.error('[autopilot-run] vite-node не найден — выполните npm install');
  process.exit(2);
}
if (!existsSync(entry)) {
  console.error(`[autopilot-run] нет файла ${entry}`);
  process.exit(2);
}

const res = spawnSync(bin, [entry], {
  cwd: root,
  stdio: 'inherit',
  env: process.env
});
process.exit(res.status ?? 1);
