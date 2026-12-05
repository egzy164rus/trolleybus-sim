/**
 * Прозрачные UI-рамки боковых зеркал заднего вида (Фаза 17.3).
 * Позиционируются точно поверх WebGL-вьюпортов leftMirrorCamera / rightMirrorCamera.
 */
export class MirrorsOverlay {
  private readonly leftFrame: HTMLDivElement;
  private readonly rightFrame: HTMLDivElement;
  private readonly rightBadge: HTMLSpanElement;
  private visible = false;

  public constructor(mountToDom = true) {
    const makeFrame = (side: 'left' | 'right', caption: string): HTMLDivElement => {
      const el = document.createElement('div');
      el.setAttribute('data-mirror-frame', side);
      Object.assign(el.style, {
        position: 'fixed',
        zIndex: '22',
        borderRadius: '7px',
        border: '2px solid rgba(15, 23, 42, 0.9)',
        boxShadow:
          '0 4px 14px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(148, 163, 184, 0.35)',
        background: 'transparent',
        pointerEvents: 'none',
        display: 'none',
        boxSizing: 'border-box',
        overflow: 'hidden'
      });

      const label = document.createElement('span');
      label.textContent = caption;
      Object.assign(label.style, {
        position: 'absolute',
        left: '4px',
        bottom: '2px',
        fontSize: '8px',
        fontWeight: '700',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        color: 'rgba(248, 250, 252, 0.85)',
        textShadow: '0 1px 2px rgba(0, 0, 0, 0.95)',
        letterSpacing: '0.03em'
      });
      el.appendChild(label);
      return el;
    };

    this.leftFrame = makeFrame('left', 'Л. ЗЕРКАЛО');
    this.rightFrame = makeFrame('right', 'П. ЗЕРКАЛО');

    this.rightBadge = document.createElement('span');
    this.rightBadge.setAttribute('data-mirror-doors-badge', 'true');
    this.rightBadge.textContent = 'ДВЕРИ';
    Object.assign(this.rightBadge.style, {
      position: 'absolute',
      right: '4px',
      bottom: '2px',
      padding: '0 3px',
      borderRadius: '2px',
      background: 'rgba(22, 163, 74, 0.85)',
      color: '#ffffff',
      fontSize: '7px',
      fontWeight: '700',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      display: 'none'
    });
    this.rightFrame.appendChild(this.rightBadge);

    if (mountToDom && typeof document !== 'undefined') {
      document.body.append(this.leftFrame, this.rightFrame);
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', this.syncLayout);
      }
    }
    this.syncLayout();
  }

  public readonly syncLayout = (): void => {
    const viewW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const isNarrow = viewW < 640;
    const mw = isNarrow ? 84 : 108;
    const mh = isNarrow ? 52 : 64;
    const topCss = isNarrow ? 60 : 62;
    const margin = isNarrow ? 6 : 10;

    Object.assign(this.leftFrame.style, {
      left: `${margin}px`,
      top: `${topCss}px`,
      width: `${mw}px`,
      height: `${mh}px`
    });
    Object.assign(this.rightFrame.style, {
      right: `${margin}px`,
      top: `${topCss}px`,
      width: `${mw}px`,
      height: `${mh}px`
    });
  };

  public setVisible(visible: boolean): void {
    this.visible = visible;
    const disp = visible ? 'block' : 'none';
    this.leftFrame.style.display = disp;
    this.rightFrame.style.display = disp;
    if (visible) this.syncLayout();
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setDoorsOpenIndicator(open: boolean): void {
    this.rightBadge.style.display = open ? 'inline-block' : 'none';
  }

  public dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.syncLayout);
    }
    this.leftFrame.remove();
    this.rightFrame.remove();
  }
}
