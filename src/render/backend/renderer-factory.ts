import * as THREE from 'three';

export interface RendererBackendInfo {
  readonly backend: 'webgl2' | 'webgl1';
  readonly webGpuAvailable: boolean;
}

export interface RendererInstance {
  readonly renderer: THREE.WebGLRenderer;
  readonly info: RendererBackendInfo;
}

/**
 * Создаёт WebGL2-рендерер (базовый профиль для iOS WKWebView / Android WebView / Desktop)
 * и выполняет лёгкий feature-detect WebGPU без включения three/webgpu в основной бандл.
 */
export function createRendererBackend(canvas: HTMLCanvasElement): RendererInstance {
  const webGpuAvailable =
    typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu !== undefined;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance'
  });

  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  // Ограничиваем pixelRatio до 2 для экономии видеопамяти на мобильных Retina-экранах.
  renderer.setPixelRatio(Math.min(dpr, 2));
  renderer.shadowMap.enabled = false;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const isWebGL2 = renderer.capabilities.isWebGL2;

  return {
    renderer,
    info: {
      backend: isWebGL2 ? 'webgl2' : 'webgl1',
      webGpuAvailable
    }
  };
}
