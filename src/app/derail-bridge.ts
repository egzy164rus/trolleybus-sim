import type { SimulationCore } from '@core/index';
import type { SwitchTraversalSystem } from './switch-traversal-system';

/**
 * Единственное место применения pantograph_derail к core.
 * Вызывать после system.step() в onStep.
 */
export function bridgeDerailEvents(
  system: SwitchTraversalSystem,
  core: SimulationCore
): number {
  const events = system.drainPendingDerailEvents();
  for (const ev of events) {
    core.applyPantographDerail(ev);
  }
  return events.length;
}
