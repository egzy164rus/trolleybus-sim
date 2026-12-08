/**
 * Блок5: пост-обработка — выбор тира и контракты без WebGL.
 */
import { describe, expect, it } from 'vitest';
import { resolvePostFxTier } from '../../src/render/backend/post-fx';

describe('Блок5: resolvePostFxTier', () => {
  it('десктоп: SMAA + Bloom, без MSAA', () => {
    const t = resolvePostFxTier(false);
    expect(t).toEqual({ smaa: true, bloom: true, msaaSamples: 0 });
  });

  it('мобильный (coarse): MSAA 4×, без SMAA и Bloom — один проход Output', () => {
    const t = resolvePostFxTier(true);
    expect(t).toEqual({ smaa: false, bloom: false, msaaSamples: 4 });
  });
});
