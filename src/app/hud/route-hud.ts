import { ANNOUNCER_PHRASES } from '../audio/announcer-phrases';
import type { RouteAnnouncerState } from '../route-announcer';

export function formatRouteLedText(state: RouteAnnouncerState, doorsOpen: boolean): string {
  const stopForArrival = state.arrivedStop ?? (doorsOpen ? state.nextStop : null);
  if (stopForArrival && (state.arrivedStop !== null || doorsOpen)) {
    return `${stopForArrival.name} | ${ANNOUNCER_PHRASES.doorsOpenLedLabel}`;
  }
  const nextName = state.nextStop ? state.nextStop.name : '—';
  return `${ANNOUNCER_PHRASES.routePrefix} ${ANNOUNCER_PHRASES.nextLabel} ${nextName}`;
}

/**
 * Внутрисалонное LED-табло автоинформатора:
 * чёрная панель с жёлтым моноширинным шрифтом и лёгким свечением.
 */
export class RouteLedHud {
  private readonly root: HTMLDivElement | null = null;
  private readonly textEl: HTMLSpanElement | null = null;
  private lastText = '';

  public constructor() {
    if (typeof document === 'undefined' || !document.body) {
      return;
    }

    const root = document.createElement('div');
    root.id = 'route-led-hud';
    root.style.position = 'fixed';
    root.style.top = '54px';
    root.style.left = '50%';
    root.style.transform = 'translateX(-50%)';
    root.style.zIndex = '19';
    root.style.padding = '5px 14px';
    root.style.borderRadius = '10px';
    root.style.background = 'rgba(8, 12, 22, 0.56)';
    root.style.backdropFilter = 'blur(10px)';
    root.style.setProperty('-webkit-backdrop-filter', 'blur(10px)');
    root.style.border = '1px solid rgba(255, 255, 255, 0.14)';
    root.style.boxShadow = '0 6px 20px rgba(0, 0, 0, 0.35)';
    root.style.pointerEvents = 'none';
    root.style.maxWidth = 'min(92vw, 540px)';
    root.style.whiteSpace = 'nowrap';
    root.style.overflow = 'hidden';
    root.style.textOverflow = 'ellipsis';

    const span = document.createElement('span');
    span.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    span.style.fontSize = '13px';
    span.style.fontWeight = '700';
    span.style.letterSpacing = '0.04em';
    span.style.color = '#fbbf24';
    span.style.textShadow = '0 0 8px rgba(251, 191, 36, 0.55)';
    span.textContent = `${ANNOUNCER_PHRASES.routePrefix} ${ANNOUNCER_PHRASES.nextLabel} —`;

    root.appendChild(span);
    document.body.appendChild(root);

    this.root = root;
    this.textEl = span;
    this.lastText = span.textContent;
  }

  public update(state: RouteAnnouncerState, doorsOpen: boolean): string {
    const formatted = formatRouteLedText(state, doorsOpen);
    if (this.textEl && formatted !== this.lastText) {
      this.textEl.textContent = formatted;
      this.lastText = formatted;
    }
    return formatted;
  }

  public reset(): void {
    const initial = `${ANNOUNCER_PHRASES.routePrefix} ${ANNOUNCER_PHRASES.nextLabel} —`;
    if (this.textEl) {
      this.textEl.textContent = initial;
    }
    this.lastText = initial;
  }

  public getText(): string {
    return this.lastText;
  }

  public dispose(): void {
    this.root?.remove();
  }
}
