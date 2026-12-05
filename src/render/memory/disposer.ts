import type * as THREE from 'three';

type DisposableResource =
  | THREE.BufferGeometry
  | THREE.Material
  | THREE.Texture
  | THREE.WebGLRenderTarget;

/**
 * Централизованный учёт и освобождение GPU-ресурсов под бюджет памяти iOS WebView.
 */
export class RenderDisposer {
  private readonly resources = new Set<DisposableResource>();

  public track<T extends DisposableResource>(resource: T): T {
    this.resources.add(resource);
    return resource;
  }

  public getCount(): number {
    return this.resources.size;
  }

  public disposeAll(): void {
    for (const resource of this.resources) {
      resource.dispose();
    }
    this.resources.clear();
  }
}
