// Соглашение о координатах:
// север = −Z, восток = +X, вверх = +Y;
// левая стрелка = ответвление в сторону X− в локальной системе, ориентированной по ходу движения;
// правостороннее движение (посадочные площадки и правый борт дверей расположены со стороны X+).

export interface WorldVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type WireNodeType = 'support' | 'switch' | 'section_insulator' | 'feed' | 'anchor';
export type WireEdgeType = 'contact' | 'carrier' | 'feeder';
export type WireBranchDirection = 'left' | 'right';
export type WireSwitchMode = 'currentDraw' | 'manual';

export interface FeedZoneConfig {
  readonly id: string;
  readonly substationId: string;
  readonly voltageV: number;
  readonly active: boolean;
}

export interface WireSwitchConfig {
  /** Направление ответвления относительно хода движения (left = X− локальный, right = X+ локальный). */
  readonly branchDirection: WireBranchDirection;
  readonly incomingEdgeId: string;
  readonly mainEdgeId: string;
  readonly branchEdgeId: string;
  readonly mode: WireSwitchMode;
  /** Какая ветка выбирается при проходе под током (обязательна при mode === 'currentDraw', опциональна при 'manual'). */
  readonly poweredBranch?: 'main' | 'branch';
  /** За сколько метров до узла стрелка фиксируется и не может быть переключена. */
  readonly lockDistanceM: number;
}

export interface SectionInsulatorConfig {
  /** Какие рёбра обесточиваются при размыкании этого секционного изолятора. */
  readonly isolatedEdgeIds: readonly string[];
  /** Длина обесточенной нейтральной вставки на самом изоляторе, м. */
  readonly deadSectionLengthM: number;
  /** Зона питания до изолятора (совпадает с feedZoneId самого узла и входящих контактных рёбер). */
  readonly upstreamFeedZoneId: string;
  /** Зона питания после изолятора (совпадает с feedZoneId исходящих контактных рёбер). */
  readonly downstreamFeedZoneId: string;
  /** true = изолятор разомкнут (зоны изолированы), false = перемычка замкнута. */
  readonly isOpen: boolean;
}

export interface FeedNodeConfig {
  readonly substationId: string;
  readonly voltageV: number;
  readonly active: boolean;
}

export interface WireNode {
  readonly id: string;
  readonly type: WireNodeType;
  /** Мировые координаты (север = −Z, восток = +X, вверх = +Y; position.y — мировая Y-координата). */
  readonly position: WorldVec3;
  /** Высота подвески контактной сети над уровнем дороги: suspensionHeightM = position.y − groundY, м. */
  readonly suspensionHeightM: number;
  /** Идентификатор зоны питания (для section_insulator — всегда upstream-зона). */
  readonly feedZoneId: string;
  readonly switchConfig?: WireSwitchConfig;
  readonly insulatorConfig?: SectionInsulatorConfig;
  readonly feedConfig?: FeedNodeConfig;
}

export interface WireZigzagConfig {
  readonly amplitudeM: number;
  readonly periodM: number;
  readonly phaseRad: number;
}

export interface WireEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly type: WireEdgeType;
  readonly feedZoneId: string;
  /** Межосевое расстояние пары проводов (+/−), м (для carrier/feeder допускается 0). */
  readonly wireSpacingM: number;
  readonly startHeightM: number;
  readonly endHeightM: number;
  /** Максимальное провисание провода в середине пролёта, м. */
  readonly sagM: number;
  readonly zigzag: WireZigzagConfig;
  /** Опциональная привязка к объекту дороги из roads.geojson. */
  readonly roadSegmentId?: string;
  /** Промежуточные точки кривой для плавных поворотов стрелки. */
  readonly controlPoints?: readonly WorldVec3[];
}

export interface WireGraph {
  readonly id: string;
  readonly version: '1.0';
  readonly name: string;
  readonly coordinateConvention: {
    readonly northAxis: '-Z';
    readonly eastAxis: '+X';
    readonly upAxis: '+Y';
    readonly rightHandTraffic: true;
  };
  readonly feedZones: readonly FeedZoneConfig[];
  readonly nodes: readonly WireNode[];
  readonly edges: readonly WireEdge[];
}
