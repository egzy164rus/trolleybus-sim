# Коммит `1b64711` — составной

- **Дата:** `2026-12-04 10:25:29 +0000`
- **Хэш:** `1b647119155fd33c976abfde8d57fb17d2b484fe`
- **Что попало:** `15.2.1` + `15.3` + `15.4`

## Разбивка файлов по подшагам

- **15.2.1:** `configs/sim-settings.json` (`debugWireGraph`), `configs/schemas/sim-settings.schema.json` (`debugWireGraph`), `src/config/types/sim-settings.ts` (`debugWireGraph`), `src/config/loaders/validate-sim-settings.ts` (`debugWireGraph`), `src/config/index.ts`, `src/config/types/wire-graph.ts`, `src/config/loaders/validate-wire-graph.ts`, `src/render/memory/disposer.ts`, `src/render/world/wire-graph-debug-mesh.ts`, `src/render/trolleybus-renderer.ts`, `tests/config/wire-graph.test.ts`, `tests/render/trolleybus-render.test.ts`
- **15.3:** `configs/sim-settings.json` (`switchTraversal`), `configs/schemas/sim-settings.schema.json` (`switchTraversal`), `src/config/types/sim-settings.ts` (`SwitchTraversalConfig`), `src/config/loaders/validate-sim-settings.ts` (`switchTraversal`), `src/shared/types/sim-snapshot.ts` (`SwitchTraversalReason`, `SwitchTraversalStatus`, `SwitchTraversalDiagnostics`, `SwitchTraversalResult`, `pantograph_derail`, `PantographDerailEvent`), `src/shared/index.ts`, `src/core/catenary/switch-traversal.ts`, `src/core/index.ts`, `tests/config/runtime-validators.test.ts`, `tests/core/switch-traversal.test.ts`
- **15.4:** `configs/sim-settings.json` (`sound`), `configs/schemas/sim-settings.schema.json` (`sound`), `src/config/types/sim-settings.ts` (`SoundConfig`), `src/config/loaders/validate-sim-settings.ts` (`sound`), `src/shared/types/sim-snapshot.ts` (`pantographWorldPos`, `switchTraversal`, `lastDerailReason`, `lastDerailAtS`), `src/core/poles/pole-physics.ts`, `src/core/vehicle/drivetrain.ts`, `src/core/simulation/snapshot-buffer.ts`, `src/core/simulation/step.ts`, `src/app/switch-traversal-system.ts`, `src/app/derail-bridge.ts`, `src/app/hud/debug-hud.ts`, `src/app/bootstrap.ts`, `src/render/audio/derail-sound.ts`, `src/render/hud/derail-toast.ts`, `src/render/trolleybus/pole-visual.ts`, `src/render/vehicle/trolleybus-mesh.ts`, `src/render/index.ts`, `tests/app/switch-traversal-system.test.ts`, `tests/core/pantograph-derail.test.ts`, `tests/app/derail-bridge.test.ts`, `tests/render/derail-toast.test.ts`, `tests/render/derail-sound.test.ts`, `tests/render/pole-visual.test.ts`
- **Прочее:** `AGENTS.md`

Разбивка на отдельные коммиты не выполнялась, потому что `origin/main` публичный и подключён к GitHub Pages/Actions; переписывание истории рискованно.
