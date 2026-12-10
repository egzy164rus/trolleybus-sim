import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DebugHud, isDebugHudQueryEnabled } from '../../src/app/hud/debug-hud';
import { TouchControls } from '../../src/app/input/touch-controls';
import { validateSimSettingsConfig, validateTrolleybusConfig } from '../../src/config';
import { type SimControlCommand, SimulationCore } from '../../src/core';

const root = process.cwd();
const ziu9 = validateTrolleybusConfig(
  JSON.parse(readFileSync(join(root, 'configs/vehicles/ziu9.example.json'), 'utf8'))
);
const simSettings = validateSimSettingsConfig(
  JSON.parse(readFileSync(join(root, 'configs/sim-settings.json'), 'utf8'))
);

const IDLE_CMD: SimControlCommand = {
  steerNorm: 0,
  throttle: 0,
  brake: 0,
  reverseGear: false,
  handbrake: false,
  doorCommand: 'none',
  reattachPoles: false,
  lowerPoles: false
};

interface MockEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  title: string;
  type: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };
  children: MockEl[];
  parentElement: MockEl | null;
  listeners: Map<string, Array<(e: unknown) => void>>;
  appendChild: (c: MockEl) => MockEl;
  append: (...cs: MockEl[]) => void;
  remove: () => void;
  setAttribute: () => void;
  getAttribute: () => null;
  addEventListener: (t: string, fn: (e: unknown) => void) => void;
  removeEventListener: () => void;
  dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => void;
  querySelector: (sel: string) => MockEl | null;
}

function makeMinimalDom() {
  const created: MockEl[] = [];

  const makeEl = (tag: string): MockEl => {
    const classes = new Set<string>();
    const el: MockEl = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      title: '',
      type: '',
      style: {},
      dataset: {},
      classList: {
        add: (...cls) => cls.forEach((c) => classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        toggle: (cls, force) => {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) classes.add(cls);
          else classes.delete(cls);
          return force;
        },
        contains: (cls) => classes.has(cls)
      },
      children: [],
      parentElement: null,
      listeners: new Map<string, Array<(e: unknown) => void>>(),
      appendChild: (c: MockEl) => {
        c.parentElement = el;
        el.children.push(c);
        return c;
      },
      append: (...cs: MockEl[]) => {
        for (const c of cs) el.appendChild(c);
      },
      remove: () => {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((c) => c !== el);
          el.parentElement = null;
        }
      },
      setAttribute: () => {},
      getAttribute: () => null,
      addEventListener: (t: string, fn: (e: unknown) => void) => {
        const list = el.listeners.get(t) ?? [];
        list.push(fn);
        el.listeners.set(t, list);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev: { type: string; stopPropagation?: () => void }) => {
        for (const fn of el.listeners.get(ev.type) ?? []) fn(ev);
      },
      querySelector: (sel: string) => {
        const low = sel.toLowerCase();
        for (const c of el.children) {
          if (c.tagName.toLowerCase() === low) return c;
          const nested = c.querySelector(sel);
          if (nested) return nested;
        }
        return null;
      }
    };
    created.push(el);
    return el;
  };

  const body = makeEl('body');
  const head = makeEl('head');
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    body,
    head,
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => created.find((e) => e.id === id) ?? null
  };
  return {
    created,
    restore: () => {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  };
}

describe('Phase 16.3: radical HUD & touch-controls minimization', () => {
  it('collapses ?debug=1 panel behind a single "Настройки" gear button by default', () => {
    const dom = makeMinimalDom();
    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {}
      },
      { debugHudEnabled: isDebugHudQueryEnabled('?debug=1') }
    );

    try {
      const settingsBtn = dom.created.find((e) => e.dataset.hudControl === 'debug-settings');
      const settingsMenu = dom.created.find((e) => e.dataset.hudMenu === 'debug-settings');

      expect(settingsBtn).toBeDefined();
      expect(settingsMenu).toBeDefined();
      expect(settingsBtn!.querySelector('span')?.textContent).toBe('Настройки');
      expect(settingsMenu!.style.display).toBe('none');

      settingsBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(settingsMenu!.style.display).toBe('flex');

      settingsBtn!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      expect(settingsMenu!.style.display).toBe('none');
    } finally {
      hud.dispose();
      dom.restore();
    }
  });

  it('keeps the default HUD minimal and gives mobile controls comfortable tap targets', () => {
    const core = new SimulationCore(ziu9, simSettings);
    core.step(IDLE_CMD);
    const { curr } = core.getSnapshots();
    core.dispose();

    const dom = makeMinimalDom();
    const hud = new DebugHud(
      {
        onCycleCamera: () => {},
        onToggleDoors: () => {},
        onReattachPoles: () => {},
        onResetVehicle: () => {}
      },
      { debugHudEnabled: false }
    );
    const touch = new TouchControls({
      onToggleTurnSignalLeft: () => {},
      onToggleTurnSignalRight: () => {},
      onHorn: () => {}
    });

    try {
      hud.update(curr, 'chase');
      expect(hud.isDebugPanelCreated()).toBe(false);
      expect(dom.created.find((e) => e.dataset.hudControl === 'debug-settings')).toBeUndefined();

      const styleEl = dom.created.find((e) => e.id === 'trolley-hud-glass-styles');
      expect(styleEl?.textContent).toContain('rgba(0, 0, 0, 0.2)');
      expect(styleEl?.textContent).toContain('height: 24px');

      const allText = dom.created
        .filter((e) => e.tagName !== 'STYLE')
        .map((e) => e.textContent)
        .join(' ');
      expect(allText).not.toContain('FPS:');
      expect(allText).not.toContain('Calls:');
      expect(allText).not.toContain('pos:');

      // Поворотники перешли к педалям; нижних копий дверей, ручника,
      // реверса и штанг больше нет. Все кнопки сигналов имеют удобную зону тапа.
      const wheelEl = dom.created.find((e) => e.dataset.touchControl === 'wheel');
      const brakeEl = dom.created.find((e) => e.dataset.touchControl === 'brake');
      const throttleEl = dom.created.find((e) => e.dataset.touchControl === 'throttle');
      const turnSignalBtns = dom.created.filter(
        (e) => e.dataset.touchControl === 'turn-left' || e.dataset.touchControl === 'turn-right'
      );
      const auxBtns = dom.created.filter((e) => e.dataset.touchAux === 'true');

      expect(wheelEl?.style.cssText).toContain('width: 104px');
      expect(brakeEl?.style.cssText).toContain('width: 44px');
      expect(brakeEl?.style.cssText).toContain('height: 54px');
      expect(throttleEl?.style.cssText).toContain('width: 44px');
      expect(throttleEl?.style.cssText).toContain('height: 66px');
      expect(turnSignalBtns).toHaveLength(2);
      for (const button of turnSignalBtns) {
        expect(button.style.cssText).toContain('width: 48px');
        expect(button.style.cssText).toContain('height: 48px');
        expect(button.textContent).toBe('');
      }
      expect(auxBtns).toHaveLength(0);
      expect(styleEl?.textContent).toContain('min-height: 48px');
      expect(styleEl?.textContent).toContain('@media (pointer: coarse)');
      expect(styleEl?.textContent).toContain('touch-action: none');
      expect(styleEl?.textContent).toContain('touch-action: pan-y');
    } finally {
      touch.dispose();
      hud.dispose();
      dom.restore();
    }
  });
});
