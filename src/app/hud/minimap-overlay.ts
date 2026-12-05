import type { CityMapConfig, StopsConfig } from '@config/index';
import type { AITrafficVehicleState, TrafficLightPost, TrafficLightSystem } from '@core/index';
import type { SimSnapshot, StaticCityWorldData } from '@shared/index';

export interface MinimapRenderInput {
  readonly snapshot: SimSnapshot;
  readonly trafficLights?: TrafficLightSystem | null;
  readonly trafficVehicles?: readonly AITrafficVehicleState[];
}

export interface MinimapBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export function computeCityMapBounds(
  cityMap?: CityMapConfig,
  stopsCfg?: StopsConfig,
  staticCity?: StaticCityWorldData
): MinimapBounds {
  let minX = -320;
  let maxX = 320;
  let minZ = -320;
  let maxZ = 1520;

  if (staticCity) {
    return {
      minX: staticCity.bounds.minX - 150,
      maxX: staticCity.bounds.maxX + 150,
      minZ: staticCity.bounds.minZ - 150,
      maxZ: staticCity.bounds.maxZ + 150
    };
  }

  if (cityMap && cityMap.roads.length > 0) {
    minX = Infinity;
    maxX = -Infinity;
    minZ = Infinity;
    maxZ = -Infinity;

    for (const r of cityMap.roads) {
      for (const [x, z] of r.points) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
    for (const d of cityMap.depots) {
      minX = Math.min(minX, d.position.x - d.radius);
      maxX = Math.max(maxX, d.position.x + d.radius);
      minZ = Math.min(minZ, d.position.z - d.radius);
      maxZ = Math.max(maxZ, d.position.z + d.radius);
    }
    minX -= 80;
    maxX += 80;
    minZ -= 80;
    maxZ += 80;
  } else if (stopsCfg && stopsCfg.stops.length > 0) {
    minX = Infinity;
    maxX = -Infinity;
    minZ = Infinity;
    maxZ = -Infinity;
    for (const s of stopsCfg.stops) {
      minX = Math.min(minX, s.position.x - 100);
      maxX = Math.max(maxX, s.position.x + 100);
      minZ = Math.min(minZ, s.position.z - 100);
      maxZ = Math.max(maxZ, s.position.z + 100);
    }
  }

  return { minX, maxX, minZ, maxZ };
}

/**
 * 2D-карта маршрута и города (Фаза 23.1).
 * Отрисовывает дороги, остановки (кружки), светофоры, трафик и позицию/курс троллейбуса (стрелка).
 */
export class MinimapOverlay {
  private readonly backdrop: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly modeBtn: HTMLButtonElement;
  private readonly infoEl: HTMLDivElement;
  private readonly cityMap: CityMapConfig | undefined;
  private readonly stopsCfg: StopsConfig | undefined;
  private readonly staticCity: StaticCityWorldData | undefined;
  private readonly bounds: MinimapBounds;
  private open = false;
  private followMode = false; // false = обзор всего города, true = приближение вокруг троллейбуса

  public constructor(
    cityMap?: CityMapConfig,
    stopsCfg?: StopsConfig,
    staticCity?: StaticCityWorldData
  ) {
    this.cityMap = cityMap;
    this.stopsCfg = stopsCfg;
    this.staticCity = staticCity;
    this.bounds = computeCityMapBounds(cityMap, stopsCfg, staticCity);

    this.backdrop = document.createElement('div');
    this.backdrop.dataset.hudOverlay = 'minimap';
    this.backdrop.style.cssText = [
      'position: fixed',
      'right: 14px',
      'bottom: 14px',
      'z-index: 2500',
      'display: none',
      'flex-direction: column',
      'gap: 6px',
      'padding: 10px',
      'border-radius: 14px',
      'background: rgba(15, 23, 42, 0.84)',
      'border: 1px solid rgba(148, 163, 184, 0.35)',
      'box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45)',
      'backdrop-filter: blur(8px)',
      'color: #f8fafc',
      'font-family: system-ui, -apple-system, sans-serif',
      'pointer-events: auto'
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText =
      'display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; font-weight: 700;';

    const title = document.createElement('span');
    title.textContent = 'Карта маршрута';

    const btnGroup = document.createElement('div');
    btnGroup.style.cssText = 'display: flex; align-items: center; gap: 6px;';

    this.modeBtn = document.createElement('button');
    this.modeBtn.type = 'button';
    this.modeBtn.dataset.minimapControl = 'zoom';
    this.modeBtn.textContent = 'Крупно';
    this.modeBtn.style.cssText =
      'padding: 3px 8px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.1); color: #e2e8f0; font-size: 11px; cursor: pointer;';
    this.modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.followMode = !this.followMode;
      this.modeBtn.textContent = this.followMode ? 'Весь город' : 'Крупно';
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.dataset.minimapControl = 'close';
    closeBtn.textContent = '×';
    closeBtn.style.cssText =
      'width: 22px; height: 22px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.1); color: #f8fafc; font-size: 14px; line-height: 1; cursor: pointer;';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setOpen(false);
    });

    btnGroup.append(this.modeBtn, closeBtn);
    header.append(title, btnGroup);

    this.canvas = document.createElement('canvas');
    this.canvas.width = 300;
    this.canvas.height = 300;
    this.canvas.style.cssText =
      'width: min(300px, 78vw); height: min(300px, 52vh); border-radius: 10px; background: rgba(2, 6, 23, 0.72); display: block;';
    this.ctx =
      typeof this.canvas.getContext === 'function' ? this.canvas.getContext('2d') : null;

    this.infoEl = document.createElement('div');
    this.infoEl.style.cssText =
      'font-size: 11px; color: #cbd5e1; display: flex; justify-content: space-between; gap: 8px;';
    this.infoEl.textContent = '● Остановка  ▲ Троллейбус';

    this.backdrop.append(header, this.canvas, this.infoEl);
    document.body.appendChild(this.backdrop);
  }

  public isOpen(): boolean {
    return this.open;
  }

  public setOpen(open: boolean): boolean {
    this.open = open;
    this.backdrop.style.display = open ? 'flex' : 'none';
    return this.open;
  }

  public toggle(): boolean {
    return this.setOpen(!this.open);
  }

  public render(input: MinimapRenderInput): void {
    if (!this.open || !this.ctx) return;

    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const pos = input.snapshot.vehicle.position;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);

    let minX = this.bounds.minX;
    let maxX = this.bounds.maxX;
    let minZ = this.bounds.minZ;
    let maxZ = this.bounds.maxZ;

    if (this.followMode) {
      const halfSpan = 260;
      minX = pos.x - halfSpan;
      maxX = pos.x + halfSpan;
      minZ = pos.z - halfSpan;
      maxZ = pos.z + halfSpan;
    }

    const spanX = Math.max(10, maxX - minX);
    const spanZ = Math.max(10, maxZ - minZ);
    const scale = Math.min((w - 20) / spanX, (h - 20) / spanZ);
    const offsetX = (w - spanX * scale) * 0.5;
    const offsetZ = (h - spanZ * scale) * 0.5;

    const toPx = (wx: number, wz: number): [number, number] => [
      offsetX + (wx - minX) * scale,
      offsetZ + (wz - minZ) * scale
    ];

    if (this.staticCity) {
      ctx.beginPath();
      for (const r of this.staticCity.roads) {
        if (
          Math.max(r.x1, r.x2) < minX ||
          Math.min(r.x1, r.x2) > maxX ||
          Math.max(r.z1, r.z2) < minZ ||
          Math.min(r.z1, r.z2) > maxZ
        ) {
          continue;
        }
        const [sx, sz] = toPx(r.x1, r.z1);
        const [ex, ez] = toPx(r.x2, r.z2);
        ctx.moveTo(sx, sz);
        ctx.lineTo(ex, ez);
      }
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = Math.max(1.5, this.staticCity.roadWidthM * scale);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 1. Парки, озёра и депо
    if (this.cityMap) {
      for (const zone of this.cityMap.zones) {
        const [zx, zz] = toPx(zone.x, zone.z);
        const rw = zone.width * scale;
        const rh = zone.depth * scale;
        ctx.fillStyle =
          zone.type === 'lake' ? 'rgba(14, 165, 233, 0.3)' : 'rgba(22, 163, 74, 0.25)';
        ctx.fillRect(zx - rw * 0.5, zz - rh * 0.5, rw, rh);
      }
      for (const depot of this.cityMap.depots) {
        const [dx, dz] = toPx(depot.position.x, depot.position.z);
        const r = Math.max(4, depot.radius * scale);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
        ctx.fillRect(dx - r, dz - r, r * 2, r * 2);
      }

      // 2. Дороги
      for (const road of this.cityMap.roads) {
        if (road.points.length < 2) continue;
        ctx.beginPath();
        const [sx, sz] = toPx(road.points[0]![0], road.points[0]![1]);
        ctx.moveTo(sx, sz);
        for (let i = 1; i < road.points.length; i++) {
          const [px, pz] = toPx(road.points[i]![0], road.points[i]![1]);
          ctx.lineTo(px, pz);
        }
        ctx.strokeStyle = road.kind === 'arterial' ? '#64748b' : '#475569';
        ctx.lineWidth = Math.max(2, road.widthM * scale);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    }

    // 3. Остановки (кружки)
    const nextStopId = input.snapshot.route.nextStopId;
    if (this.stopsCfg) {
      for (const stop of this.stopsCfg.stops) {
        const [sx, sz] = toPx(stop.position.x, stop.position.z);
        const isNext = stop.id === nextStopId;
        ctx.beginPath();
        ctx.arc(sx, sz, isNext ? 5.2 : 3.4, 0, Math.PI * 2);
        ctx.fillStyle = isNext ? '#22c55e' : '#facc15';
        ctx.fill();
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = '#0f172a';
        ctx.stroke();
      }
    }

    // 4. Светофоры (опционально)
    if (input.trafficLights) {
      const posts: readonly TrafficLightPost[] = input.trafficLights.getPosts();
      for (let i = 0; i < posts.length; i++) {
        const p = posts[i]!;
        const c = input.trafficLights.getPostColor(p);
        const [lx, lz] = toPx(p.stopLineX, p.stopLineZ);
        ctx.beginPath();
        ctx.arc(lx, lz, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = c === 'red' ? '#ef4444' : c === 'yellow' ? '#f59e0b' : '#22c55e';
        ctx.fill();
      }
    }

    // 5. AI-машины
    if (input.trafficVehicles) {
      ctx.fillStyle = '#cbd5e1';
      for (let i = 0; i < input.trafficVehicles.length; i++) {
        const car = input.trafficVehicles[i]!;
        const [cx, cz] = toPx(car.x, car.z);
        ctx.fillRect(cx - 1.5, cz - 1.5, 3, 3);
      }
    }

    // 6. Позиция и направление троллейбуса (яркая стрелка)
    const [vx, vz] = toPx(pos.x, pos.z);
    const q = input.snapshot.vehicle.rotation;
    // Локальное направление вперёд = (0, 0, -1)
    const fwdX = -2 * (q.x * q.z + q.w * q.y);
    const fwdZ = -(1 - 2 * (q.x * q.x + q.y * q.y));
    const angle = Math.atan2(fwdZ, fwdX);

    ctx.save();
    ctx.translate(vx, vz);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(9, 0);
    ctx.lineTo(-6, -5.5);
    ctx.lineTo(-3.5, 0);
    ctx.lineTo(-6, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    const nextName = input.snapshot.route.nextStopName ?? 'Свободный маршрут';
    this.infoEl.textContent = `След.: ${nextName}`;
  }

  public dispose(): void {
    this.backdrop.remove();
  }
}
