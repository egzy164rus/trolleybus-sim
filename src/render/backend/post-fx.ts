/**
 * Блок5: пост-обработка кадра (EffectComposer): SMAA + Bloom + OutputPass.
 *
 * Кадр основной камеры рисуется в HalfFloat-мишень, затем:
 *   RenderPass → UnrealBloomPass (десктоп) → OutputPass (ACES + sRGB) →
 *   SMAAPass (десктоп).
 * OutputPass обязателен: при рендере в мишень three не применяет
 * toneMapping/цветовое пространство — их применяет OutputPass теми же
 * настройками, что и прямой рендер (зеркала остаются прямыми, без изменений).
 *
 * Тиры (приоритет iPhone):
 *   десктоп (pointer: fine)  — SMAA (3 fullscreen-прохода) + Bloom, без MSAA;
 *   мобильный (coarse)       — MSAA 4× в мишени (на TBDR-GPU Apple почти
 *                              бесплатна) без SMAA и без Bloom — только один
 *                              копирующий проход OutputPass.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderDisposer } from '../memory/disposer';

export interface PostFxTier {
  readonly smaa: boolean;
  readonly bloom: boolean;
  readonly msaaSamples: number;
}

export function resolvePostFxTier(isMobileCoarse: boolean): PostFxTier {
  return isMobileCoarse
    ? { smaa: false, bloom: false, msaaSamples: 4 }
    : { smaa: true, bloom: true, msaaSamples: 0 };
}

const BLOOM_STRENGTH_DAY = 0.08;
const BLOOM_STRENGTH_NIGHT = 0.4;
/** Порог: днём небо Sky в HDR до ~3 — отсекаем, ночью источники ~1–2. */
const BLOOM_THRESHOLD_DAY = 3.0;
const BLOOM_THRESHOLD_NIGHT = 1.0;

export class PostFx {
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass | null = null;
  private readonly smaa: SMAAPass | null = null;
  private readonly output: OutputPass;
  private readonly renderPass: RenderPass;
  private readonly renderTarget: THREE.WebGLRenderTarget;
  private readonly tier: PostFxTier;

  public constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    tier: PostFxTier,
    disposer: RenderDisposer
  ) {
    this.tier = tier;
    const size = renderer.getSize(new THREE.Vector2());
    this.renderTarget = disposer.track(
      new THREE.WebGLRenderTarget(
        Math.max(1, Math.floor(size.x * renderer.getPixelRatio())),
        Math.max(1, Math.floor(size.y * renderer.getPixelRatio())),
        { type: THREE.HalfFloatType, samples: tier.msaaSamples }
      )
    );
    this.composer = new EffectComposer(renderer, this.renderTarget);
    this.composer.setPixelRatio(renderer.getPixelRatio());
    this.composer.setSize(size.x, size.y);

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    if (tier.bloom) {
      // Bloom: днём порог 3.0 (небо Sky в HDR до ~3 — не «горит»), ночью 1.0
      // (фонари/окна ~1–2 дают ореол). В RT сцена линейная, LDR-цвета < 1 —
      // разметка и белые кузова не «взрываются».
      this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), BLOOM_STRENGTH_DAY, 0.5, BLOOM_THRESHOLD_DAY);
      // three r187: blend-материал bloom — premultipliedAlpha + Additive →
      // gl.blendFunc(ONE, ONE) складывает и альфу; OutputPass тогда читает
      // текстуру с alpha > 1 и кадр заметно светлеет (дорога +20, тени
      // «смываются»). RGB оставляем аддитивным, альфу — от dst (OneFactor).
      const blend = (
        this.bloom as unknown as { blendMaterial: THREE.ShaderMaterial }
      ).blendMaterial;
      blend.premultipliedAlpha = false;
      blend.blendSrcAlpha = THREE.ZeroFactor;
      blend.blendDstAlpha = THREE.OneFactor;
      blend.needsUpdate = true;
      this.composer.addPass(this.bloom);
    }
    this.output = new OutputPass();
    this.composer.addPass(this.output);
    if (tier.smaa) {
      this.smaa = new SMAAPass();
      this.composer.addPass(this.smaa);
    }
  }

  public getTier(): PostFxTier {
    return this.tier;
  }

  public setSize(width: number, height: number): void {
    this.composer.setSize(Math.max(1, width), Math.max(1, height));
  }

  /** 0 — день, 1 — ночь: сила Bloom растёт, порог падает к ночи. */
  public setNightFactor(night: number): void {
    if (!this.bloom) return;
    const n = Math.max(0, Math.min(1, night));
    this.bloom.strength = BLOOM_STRENGTH_DAY + (BLOOM_STRENGTH_NIGHT - BLOOM_STRENGTH_DAY) * n;
    this.bloom.threshold = BLOOM_THRESHOLD_DAY + (BLOOM_THRESHOLD_NIGHT - BLOOM_THRESHOLD_DAY) * n;
  }

  public render(): void {
    this.composer.render();
  }

  public dispose(): void {
    this.smaa?.dispose();
    this.bloom?.dispose();
    this.composer.dispose();
  }
}
