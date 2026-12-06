/**
 * Главное меню (базовая вёрстка, тема 2026: тёмная, неон, анимации).
 * Разметка лежит в index.html (#main-menu), здесь — логика выбора.
 * Показывается между загрузкой core/манифеста и стартом симуляции
 * только в режиме ?map=new.
 */
export type MainMenuMode = 'career' | 'free';

export interface MainMenuChoice {
  readonly mode: MainMenuMode;
  /** Полный id маршрута из core.json, напр. '7_forward'. */
  readonly routeId: string;
  readonly busId: string;
}

export interface MainMenuHandle {
  /** Резолвится выбором игрока (нажатие «Поехали»); меню скрывается. */
  readonly choice: Promise<MainMenuChoice>;
  /** Обновляет строку фоновой офлайн-загрузки города (X/2101). */
  setOfflineProgress(processed: number, total: number, failed?: number): void;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`main-menu: нет элемента #${id}`);
  return node as T;
}

/** '7_forward' → '7', уникальные, по возрастанию. */
export function routeChipLabels(routeIds: readonly string[]): string[] {
  const nums = new Set<string>();
  for (const id of routeIds) {
    const n = id.split('_')[0];
    if (n) nums.add(n);
  }
  return [...nums].sort((a, b) => Number(a) - Number(b));
}

export function showMainMenu(
  routeIds: readonly string[],
  defaultRouteId?: string
): MainMenuHandle {
  const root = el<HTMLDivElement>('main-menu');
  const routesBox = el<HTMLElement>('menu-routes');
  const offlineEl = el<HTMLElement>('menu-offline-status');
  const startBtn = el<HTMLButtonElement>('menu-start');

  // Чипы маршрутов: «7 12 14 17»
  const labels = routeChipLabels(routeIds);
  const fullByLabel = new Map<string, string>();
  for (const id of routeIds) {
    const label = id.split('_')[0]!;
    if (!fullByLabel.has(label)) fullByLabel.set(label, id);
  }
  const preferredLabel = defaultRouteId ? defaultRouteId.split('_')[0] : undefined;
  routesBox.innerHTML = '';
  let selectedLabel = labels.includes(preferredLabel ?? '')
    ? preferredLabel!
    : (labels[0] ?? '');
  for (const label of labels) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'menu-chip';
    chip.dataset.route = label;
    chip.textContent = label;
    if (label === selectedLabel) chip.classList.add('active');
    chip.addEventListener('click', () => {
      selectedLabel = label;
      for (const c of Array.from(routesBox.querySelectorAll('.menu-chip'))) {
        c.classList.toggle('active', c === chip);
      }
    });
    routesBox.appendChild(chip);
  }

  // Карты режимов
  let mode: MainMenuMode = 'career';
  for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>('[data-mode]'))) {
    btn.addEventListener('click', () => {
      mode = (btn.dataset.mode as MainMenuMode) ?? 'career';
      for (const b of Array.from(root.querySelectorAll('[data-mode]'))) {
        b.classList.toggle('active', b === btn);
      }
    });
  }
  // Автовыбор режима из query (?inspect=1 → «Свободный полёт»)
  if (new URLSearchParams(location.search).get('inspect') === '1') {
    mode = 'free';
    for (const b of Array.from(root.querySelectorAll('[data-mode]'))) {
      b.classList.toggle('active', b.getAttribute('data-mode') === 'free');
    }
  }

  let busId = 'ziu9';
  for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>('[data-bus]'))) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      busId = btn.dataset.bus ?? 'ziu9';
      for (const b of Array.from(root.querySelectorAll('[data-bus]'))) {
        b.classList.toggle('active', b === btn);
      }
    });
  }

  offlineEl.textContent = 'Офлайн-загрузка города: 0/2101';

  let resolveChoice: ((choice: MainMenuChoice) => void) | null = null;
  const choice = new Promise<MainMenuChoice>((resolve) => {
    resolveChoice = resolve;
  });

  const onStart = (): void => {
    startBtn.removeEventListener('click', onStart);
    root.classList.add('hidden');
    root.setAttribute('aria-hidden', 'true');
    resolveChoice?.({
      mode,
      routeId: fullByLabel.get(selectedLabel) ?? routeIds[0] ?? '7_forward',
      busId
    });
  };
  startBtn.addEventListener('click', onStart);

  root.classList.remove('hidden');
  root.setAttribute('aria-hidden', 'false');
  // Перезапуск CSS-анимации появления панели при каждом показе
  const panel = root.querySelector('.menu-panel') as HTMLElement | null;
  if (panel) {
    panel.style.animation = 'none';
    void panel.offsetWidth;
    panel.style.animation = '';
  }

  return {
    choice,
    setOfflineProgress(processed, total, failed = 0) {
      const done = Math.max(0, total - failed);
      offlineEl.textContent =
        processed >= total
          ? `Город сохранён офлайн: ${done}/${total} ✓`
          : `Офлайн-загрузка города: ${processed}/${total}${failed > 0 ? ` (ошибок: ${failed})` : ''}`;
    }
  };
}
