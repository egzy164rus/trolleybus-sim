import * as THREE from 'three';
import type { GraphicsSettingsConfig } from '@config/index';

export interface RendererBackendInfo {
  readonly backend: 'webgl2' | 'webgl1';
  readonly webGpuAvailable: boolean;
}

export interface ResolvedShadowProfile {
  readonly enabled: boolean;
  readonly mapSize: number;
  readonly type: THREE.ShadowMapType;
  readonly isMobileCoarse: boolean;
}

export interface RendererInstance {
  readonly renderer: THREE.WebGLRenderer;
  readonly info: RendererBackendInfo;
  readonly shadowProfile: ResolvedShadowProfile;
}

export function detectMobileCoarse(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

/**
 * Вычисляет профиль теней по конфигу и устройству:
 * - 'auto': PCFSoftShadowMap (мягкие тени, Блок1 «фотореализм») —
 *   1024 на мобильных (pointer: coarse), 2048 на десктопе;
 * - явные 'basic' или 'pcf' применяются принудительно.
 */
export function resolveShadowProfile(
  graphics?: GraphicsSettingsConfig,
  isMobileCoarse = detectMobileCoarse()
): ResolvedShadowProfile {
  const enabled = graphics?.shadowsEnabled ?? true;
  const requestedSize = graphics?.shadowMapSize ?? 2048;
  const requestedType = graphics?.shadowMapType ?? 'auto';

  let type: THREE.ShadowMapType;
  let mapSize: number;

  if (requestedType === 'basic') {
    type = THREE.BasicShadowMap;
    mapSize = isMobileCoarse ? Math.min(requestedSize, 1024) : requestedSize;
  } else if (requestedType === 'pcf') {
    type = THREE.PCFShadowMap;
    mapSize = requestedSize;
  } else if (isMobileCoarse) {
    // Мягкие тени (PCFSoft) и на мобильных — карта меньше (1024), чтобы летать.
    type = THREE.PCFSoftShadowMap;
    mapSize = Math.min(requestedSize, 1024);
  } else {
    type = THREE.PCFSoftShadowMap;
    mapSize = requestedSize;
  }

  return { enabled, mapSize, type, isMobileCoarse };
}

/**
 * Создаёт WebGL2-рендерер (базовый профиль для iOS WKWebView / Android WebView / Desktop),
 * настраивает ACESFilmicToneMapping для дневного Sky и тени согласно ResolvedShadowProfile.
 */
export function createRendererBackend(
  canvas: HTMLCanvasElement,
  graphics?: GraphicsSettingsConfig
): RendererInstance {
  const webGpuAvailable =
    typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu !== undefined;

  // Логарифмический depth-буфер: при near=0.1 и far до 2400 (карта 23 км)
  // обычный depth на дистанции теряет точность — дорога «проваливалась»
  // кусками (z-fighting подложки с полосами улиц).
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    logarithmicDepthBuffer: true
  });

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  // Ограничиваем pixelRatio до 2 для экономии видеопамяти на мобильных Retina-экранах.
  renderer.setPixelRatio(Math.min(dpr, 2));

  const shadowProfile = resolveShadowProfile(graphics);
  renderer.shadowMap.enabled = shadowProfile.enabled;
  renderer.shadowMap.type = shadowProfile.type;

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  //1.0 — нативная яркость ACES (Блок1): цвета без «пластикового» пересвета.
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const isWebGL2 = renderer.capabilities.isWebGL2;

  return {
    renderer,
    shadowProfile,
    info: {
      backend: isWebGL2 ? 'webgl2' : 'webgl1',
      webGpuAvailable
    }
  };
}
