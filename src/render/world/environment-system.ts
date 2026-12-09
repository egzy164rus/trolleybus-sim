import * as THREE from 'three';
import type { Sky } from 'three/examples/jsm/objects/Sky.js';
import type { RenderDisposer } from '../memory/disposer';

export type WeatherMode = 'clear' | 'rain';
export type DayNightMode = 'day' | 'night';

export interface EnvironmentSystemDeps {
  readonly scene: THREE.Scene;
  readonly sky: Sky;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly sunOffset: THREE.Vector3;
  readonly disposer: RenderDisposer;
  readonly groundGroup: THREE.Group;
  readonly cityRoadGroup: THREE.Group | null;
  readonly timeScale?: number;
  readonly dynamicWeather?: boolean;
}

/**
 * Полные игровые сутки в реальных секундах: 1 мин реального времени = 1 час
 * игрового → сутки = 24 мин реального времени. timeScale из конфига — масштаб
 * относительно штатного 0.0018 (0.0018 → ровно 1440 с).
 */
const DAY_CYCLE_REAL_SEC = 1440;
const TIME_SCALE_BASE = 0.0018;
const CLEAR_DURATION_SEC = 480; // 8 минут ясной погоды (смена погоды не чаще раза в 5 минут)
const RAIN_DURATION_SEC = 300; // 5 минут дождя
const AUTO_WEATHER_TRANSITION_SEC = 45; // 45 с плавный переход (в диапазоне 30–60 с)
const MANUAL_WEATHER_TRANSITION_SEC = 2.0; // быстрый отклик при нажатии кнопки в ?debug=1
const RAIN_COUNT = 900;
const RAIN_BOX_XZ = 44;
const RAIN_BOX_Y = 22;

function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Плавный фактор дня (0 = ночь, 1 = день) из высоты солнца.
 * Широкая полоса перехода (-0.30 … 0.42) растягивает сумерки на ~5–7 минут
 * при стандартном темпе цикла — день/ночь меняется плавно, без рывка.
 */
export function sunElevToDayFactor(sunElev: number): number {
  return smoothstep(-0.3, 0.42, sunElev);
}

/**
 * Динамическая система времени суток и погоды (Фаза 16):
 * - Плавный цикл день -> закат -> ночь -> рассвет (небо Sky, солнце, hemi, фон и туман через lerp);
 * - Плавная смена погоды Ясно <-> Дождь с уменьшением roughness дорог (эффект мокрого блеска)
 *   и 1-draw-call системой частиц дождя вокруг троллейбуса (0 аллокаций в update());
 * - Сигнал на автоматическое включение фар при наступлении ночи.
 */
export class EnvironmentSystem {
  private readonly scene: THREE.Scene;
  private readonly sky: Sky;
  private readonly sun: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly sunOffset: THREE.Vector3;
  private readonly timeScale: number;
  private readonly dynamicWeather: boolean;

  private readonly roadStandardMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly roadLambertMaterials: THREE.MeshLambertMaterial[] = [];

  private readonly rainLines: THREE.LineSegments;
  private readonly rainMat: THREE.LineBasicMaterial;
  private readonly rainPositions: Float32Array;
  private readonly rainSpeeds: Float32Array;

  // Стартуем ярким утром/днём (0.25 = зенит, 0.34 = комфортный солнечный день, 0.75 = полночь)
  private timeOfDay01 = 0.34;
  private weatherTimerSec = 0;
  private manualWeatherOverride: WeatherMode | null = null;
  private targetRainIntensity = 0;
  private rainIntensity = 0;
  private prevIsNight = false;
  private currentDayFactor = 1;
  private currentRoadRoughness = 0.92;
  private lockedClearDay = false;

  public setLockedClearDay(locked: boolean): void {
    this.lockedClearDay = locked;
    if (locked) {
      this.timeOfDay01 = 0.5;
      this.manualWeatherOverride = 'clear';
      this.targetRainIntensity = 0;
      this.rainIntensity = 0;
    }
  }

  public isLockedClearDay(): boolean {
    return this.lockedClearDay;
  }

  // Scratch-объекты (без аллокаций в update())
  private readonly sunDirScratch = new THREE.Vector3();
  private readonly dayBgColor = new THREE.Color(0xc5dcf0);
  private readonly sunsetBgColor = new THREE.Color(0xd98a6c);
  private readonly nightBgColor = new THREE.Color(0x0b1222);
  private readonly rainBgTint = new THREE.Color(0x64748b);
  private readonly skyColorScratch = new THREE.Color();

  private readonly dayFogColor = new THREE.Color(0xc9dcf0);
  private readonly sunsetFogColor = new THREE.Color(0xe09f7d);
  private readonly nightFogColor = new THREE.Color(0x0f172a);
  private readonly fogColorScratch = new THREE.Color();

  private readonly daySunColor = new THREE.Color(0xfff7ed);
  private readonly sunsetSunColor = new THREE.Color(0xfb923c);
  private readonly nightSunColor = new THREE.Color(0x7c93b8);

  private readonly dayHemiSky = new THREE.Color(0xdbeafe);
  private readonly nightHemiSky = new THREE.Color(0x1e293b);
  private readonly dayHemiGround = new THREE.Color(0x64748b);
  private readonly nightHemiGround = new THREE.Color(0x0f172a);
  private readonly wetRoadTint = new THREE.Color(0xb6c2d2);
  private readonly dryRoadTint = new THREE.Color(0xffffff);

  public constructor(deps: EnvironmentSystemDeps) {
    this.scene = deps.scene;
    this.sky = deps.sky;
    this.sun = deps.sun;
    this.hemi = deps.hemi;
    this.sunOffset = deps.sunOffset;
    this.timeScale = Math.max(0, deps.timeScale ?? 0.0018);
    this.dynamicWeather = deps.dynamicWeather ?? true;

    deps.groundGroup.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        obj.name === 'ground-plane' &&
        obj.material instanceof THREE.MeshStandardMaterial
      ) {
        this.roadStandardMaterials.push(obj.material);
      }
    });

    if (deps.cityRoadGroup) {
      deps.cityRoadGroup.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (
          obj.name === 'city-asphalt-instanced' ||
          obj.name === 'city-depot-instanced'
        ) {
          if (obj.material instanceof THREE.MeshStandardMaterial) {
            this.roadStandardMaterials.push(obj.material);
          } else if (obj.material instanceof THREE.MeshLambertMaterial) {
            this.roadLambertMaterials.push(obj.material);
          }
        }
      });
    }

    // Создаём 1-draw-call дождь (LineSegments)
    this.rainPositions = new Float32Array(RAIN_COUNT * 2 * 3);
    this.rainSpeeds = new Float32Array(RAIN_COUNT);
    for (let i = 0; i < RAIN_COUNT; i++) {
      // Детерминированное псевдослучайное распределение
      const rx = ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;
      const ry = ((Math.sin(i * 78.233) * 24634.6345) % 1 + 1) % 1;
      const rz = ((Math.sin(i * 37.719) * 19534.1234) % 1 + 1) % 1;
      const x = (rx - 0.5) * RAIN_BOX_XZ;
      const y = ry * RAIN_BOX_Y;
      const z = (rz - 0.5) * RAIN_BOX_XZ;
      this.rainSpeeds[i] = 17 + (i % 5) * 1.4;

      const idx = i * 6;
      this.rainPositions[idx] = x;
      this.rainPositions[idx + 1] = y;
      this.rainPositions[idx + 2] = z;
      this.rainPositions[idx + 3] = x - 0.08;
      this.rainPositions[idx + 4] = y + 0.68;
      this.rainPositions[idx + 5] = z + 0.05;
    }

    const rainGeo = deps.disposer.track(new THREE.BufferGeometry());
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rainMat = deps.disposer.track(
      new THREE.LineBasicMaterial({
        color: 0xcbd5e1,
        transparent: true,
        opacity: 0,
        depthWrite: false
      })
    );
    this.rainLines = new THREE.LineSegments(rainGeo, this.rainMat);
    this.rainLines.name = 'weather-rain-particles';
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.scene.add(this.rainLines);
  }

  public getTimeOfDay01(): number {
    return this.timeOfDay01;
  }

  public setTimeOfDay01(value01: number): void {
    this.timeOfDay01 = ((value01 % 1) + 1) % 1;
  }

  public isNight(): boolean {
    return this.currentDayFactor < 0.3;
  }

  public getDayFactor(): number {
    return this.currentDayFactor;
  }

  public getDayNightMode(): DayNightMode {
    return this.isNight() ? 'night' : 'day';
  }

  public setDayNightMode(mode: DayNightMode): DayNightMode {
    this.timeOfDay01 = mode === 'night' ? 0.78 : 0.32;
    return mode;
  }

  public toggleDayNight(): DayNightMode {
    const next: DayNightMode = this.isNight() ? 'day' : 'night';
    return this.setDayNightMode(next);
  }

  public getWeatherMode(): WeatherMode {
    return this.targetRainIntensity >= 0.5 ? 'rain' : 'clear';
  }

  public setWeatherMode(mode: WeatherMode): WeatherMode {
    this.manualWeatherOverride = mode;
    this.targetRainIntensity = mode === 'rain' ? 1 : 0;
    return mode;
  }

  public toggleWeather(): WeatherMode {
    const next: WeatherMode = this.getWeatherMode() === 'rain' ? 'clear' : 'rain';
    return this.setWeatherMode(next);
  }

  public getRainIntensity(): number {
    return this.rainIntensity;
  }

  public getRoadRoughness(): number {
    return this.currentRoadRoughness;
  }

  public isRainVisible(): boolean {
    return this.rainLines.visible;
  }

  public update(dtSec: number, focusPos: THREE.Vector3): { readonly autoEnableHeadlights: boolean } {
    const safeDt = Math.max(0, Math.min(0.1, dtSec));

    if (this.lockedClearDay) {
      this.timeOfDay01 = 0.5;
      this.targetRainIntensity = 0;
      this.rainIntensity = 0;
    } else {
      // 1. Течение времени суток: плавный цикл, привязанный к игровому
      // времени (1 мин реального = 1 час игрового), без «случайных» скачков.
      if (this.timeScale > 0 && safeDt > 0) {
        const cycleSec = DAY_CYCLE_REAL_SEC * (TIME_SCALE_BASE / this.timeScale);
        this.timeOfDay01 = (this.timeOfDay01 + safeDt / cycleSec) % 1;
      }

      // 2. Цикл погоды (если не переопределён кнопкой в ?debug=1)
      if (this.dynamicWeather && this.manualWeatherOverride === null && safeDt > 0) {
        this.weatherTimerSec += safeDt;
        const totalCycle = CLEAR_DURATION_SEC + RAIN_DURATION_SEC;
        const phase = this.weatherTimerSec % totalCycle;
        this.targetRainIntensity = phase >= CLEAR_DURATION_SEC ? 1 : 0;
      }
    }

    const transitionSec =
      this.manualWeatherOverride !== null
        ? MANUAL_WEATHER_TRANSITION_SEC
        : AUTO_WEATHER_TRANSITION_SEC;
    if (safeDt > 0) {
      const maxStep = safeDt / transitionSec;
      const diff = this.targetRainIntensity - this.rainIntensity;
      if (Math.abs(diff) <= maxStep) {
        this.rainIntensity = this.targetRainIntensity;
      } else {
        this.rainIntensity += Math.sign(diff) * maxStep;
      }
    }

    // 3. Солнце и параметры дня/заката/ночи
    const angle = this.timeOfDay01 * Math.PI * 2;
    const sunElev = Math.sin(angle); // +1 полдень (0.25), 0 закат/рассвет (0.5 / 0.0), -1 полночь (0.75)
    const sunCos = Math.cos(angle);
    const dayFactor = sunElevToDayFactor(sunElev);
    // Блок1: IBL-окружение (PMREM) светит днём умеренно и почти гаснет ночью —
    // иначе «комнатный» env светил бы в темноте и портил ночь. Дневной потолок
    // 0.42 (вместо 1.0): env+hemi заливали тени вровень с грунтом — A/B
    // дифф фиксировал тени, но в кадре они были неотличимы от освещённого.
    this.scene.environmentIntensity = lerp(0.15, 0.42, dayFactor);
    const twilightFactor = Math.exp(-Math.pow((sunElev - 0.05) / 0.22, 2));
    this.currentDayFactor = dayFactor;

    const nowNight = this.isNight();
    const autoEnableHeadlights = !this.prevIsNight && nowNight;
    this.prevIsNight = nowNight;

    // Для теней DirectionalLight удерживаем солнце над горизонтом (или луну ночью)
    const lightY = Math.max(10, Math.abs(sunElev) * 40);
    this.sunOffset.set(24, lightY, sunCos * 34);

    // Для Sky опускаем солнце под горизонт ночью, чтобы ночное небо темнело естественно
    this.sunDirScratch.set(24, sunElev * 42, sunCos * 34).normalize().multiplyScalar(450000);
    const skyUniforms = this.sky.material.uniforms as Record<string, THREE.IUniform>;
    if (skyUniforms['sunPosition']) {
      (skyUniforms['sunPosition'].value as THREE.Vector3).copy(this.sunDirScratch);
    }
    if (skyUniforms['turbidity']) {
      skyUniforms['turbidity'].value = lerp(1.9, 9.5, Math.max(twilightFactor, this.rainIntensity));
    }
    if (skyUniforms['rayleigh']) {
      skyUniforms['rayleigh'].value = lerp(2.0, 1.6, dayFactor) + twilightFactor * 0.9;
    }

    // 4. Плавная интерполяция света (sun + hemi) и цвета фона/тумана
    this.sun.color.copy(this.nightSunColor).lerp(this.daySunColor, dayFactor);
    this.sun.color.lerp(this.sunsetSunColor, twilightFactor * 0.65);
    this.sun.intensity = lerp(0.24, 2.75, dayFactor) * (1 - this.rainIntensity * 0.48);

    this.hemi.color.copy(this.nightHemiSky).lerp(this.dayHemiSky, dayFactor);
    this.hemi.groundColor.copy(this.nightHemiGround).lerp(this.dayHemiGround, dayFactor);
    this.hemi.intensity = lerp(0.32, 0.55, dayFactor) * (1 - this.rainIntensity * 0.24);

    this.skyColorScratch.copy(this.nightBgColor).lerp(this.dayBgColor, dayFactor);
    this.skyColorScratch.lerp(this.sunsetBgColor, twilightFactor * 0.55);
    this.skyColorScratch.lerp(this.rainBgTint, this.rainIntensity * 0.45 * dayFactor);
    if (this.scene.background instanceof THREE.Color) {
      // Медленное догоняние цвета неба/тумана (было safeDt*4 — фон «прыгал» на резких переходах)
      this.scene.background.lerp(this.skyColorScratch, safeDt > 0 ? Math.min(1, safeDt * 1.6) : 1);
    }

    this.fogColorScratch.copy(this.nightFogColor).lerp(this.dayFogColor, dayFactor);
    this.fogColorScratch.lerp(this.sunsetFogColor, twilightFactor * 0.55);
    this.fogColorScratch.lerp(this.rainBgTint, this.rainIntensity * 0.5 * dayFactor);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.lerp(this.fogColorScratch, safeDt > 0 ? Math.min(1, safeDt * 1.6) : 1);
      // Дальность обзора больше: город читается, а не «молоко» с 200 м.
      this.scene.fog.near = lerp(220, 110, this.rainIntensity);
      this.scene.fog.far = lerp(780, 380, this.rainIntensity);
    }

    // 5. Мокрая дорога: уменьшение roughness при дожде (блеск асфальта)
    this.currentRoadRoughness = lerp(0.92, 0.16, this.rainIntensity);
    const roadMetalness = lerp(0.05, 0.36, this.rainIntensity);
    for (let i = 0; i < this.roadStandardMaterials.length; i++) {
      const m = this.roadStandardMaterials[i]!;
      m.roughness = this.currentRoadRoughness;
      m.metalness = roadMetalness;
    }
    const roadRefl = lerp(0.0, 0.9, this.rainIntensity);
    for (let i = 0; i < this.roadLambertMaterials.length; i++) {
      const lm = this.roadLambertMaterials[i]!;
      lm.reflectivity = roadRefl;
      lm.color.copy(this.dryRoadTint).lerp(this.wetRoadTint, this.rainIntensity);
    }

    // 6. Частицы дождя
    const showRain = this.rainIntensity > 0.02;
    this.rainLines.visible = showRain;
    if (showRain) {
      this.rainMat.opacity = this.rainIntensity * 0.55;
      this.rainLines.position.set(focusPos.x, 0, focusPos.z);

      if (safeDt > 0) {
        const posAttr = this.rainLines.geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < RAIN_COUNT; i++) {
          const idx = i * 6;
          const dy = this.rainSpeeds[i]! * safeDt;
          let y0 = this.rainPositions[idx + 1]! - dy;
          if (y0 < 0) {
            y0 += RAIN_BOX_Y;
          }
          this.rainPositions[idx + 1] = y0;
          this.rainPositions[idx + 4] = y0 + 0.68;
        }
        posAttr.needsUpdate = true;
      }
    }

    return { autoEnableHeadlights };
  }
}
