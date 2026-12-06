export interface StaticCityNodeRaw {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly type: 'intersection' | 'stop' | 'terminal' | 'depot' | string;
  readonly kind?: string;
  readonly verification?: string;
  readonly name?: string;
  readonly routes?: readonly string[];
  readonly osm_node_id?: number;
  readonly terminal_status?: string;
  readonly nearby_street_labels?: readonly string[];
}

export interface StaticCityEdgeRaw {
  readonly from: string;
  readonly to: string;
  readonly type: 'road' | 'wire' | string;
  readonly verification?: string;
  readonly direction?: string;
  readonly osm_way_ids?: readonly number[];
  readonly routes?: readonly string[];
  readonly length_m_approx?: number;
}

export interface StaticCityRouteRaw {
  readonly name: string;
  readonly osm_relation_id?: number;
  readonly segments: readonly (readonly string[])[];
  readonly stops?: readonly string[];
}

export interface StaticCityRoadCorridorRaw {
  readonly from?: string;
  readonly to?: string;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly route_refs?: readonly string[];
  readonly rendered_lanes?: number;
  readonly lanes_per_direction?: { readonly general?: number; readonly transit?: number };
  readonly lane_width_m?: number;
  readonly osm_oneway?: string;
  readonly interpretation?: string;
}

export interface StaticCityWireSegmentRaw {
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly y?: number;
  readonly kind?: string;
  readonly route_refs?: readonly string[];
  readonly side?: 'left' | 'right' | string;
}

export interface StaticCityPoleRaw {
  readonly x: number;
  readonly z: number;
  readonly height?: number;
  readonly kind?: string;
}

export interface StaticCityBuildingRaw {
  readonly osm_way_id?: number;
  readonly footprint: readonly (readonly [number, number])[];
  readonly height_m?: number;
}

export interface StaticCityVehiclePathRaw {
  readonly name: string;
  readonly blocks: readonly (readonly (readonly [number, number])[])[];
}

export interface StaticCityContactPolylineRaw {
  readonly route_id: string;
  readonly side: 'left' | 'right';
  readonly height_m?: number;
  readonly points: readonly (readonly [number, number])[];
}

export interface StaticCityJson {
  readonly metadata?: Record<string, unknown>;
  readonly nodes: readonly StaticCityNodeRaw[];
  readonly edges?: readonly StaticCityEdgeRaw[];
  readonly road_corridors?: readonly StaticCityRoadCorridorRaw[];
  readonly wire_segments?: readonly StaticCityWireSegmentRaw[];
  readonly poles?: readonly StaticCityPoleRaw[];
  readonly buildings?: readonly StaticCityBuildingRaw[];
  readonly vehicle_paths?: Readonly<Record<string, StaticCityVehiclePathRaw>>;
  readonly contact_polylines?: readonly StaticCityContactPolylineRaw[];
  readonly routes: Readonly<Record<string, StaticCityRouteRaw>>;
}

export interface StaticRoadSegment {
  readonly id: string;
  readonly fromId: string;
  readonly toId: string;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly hasWire: boolean;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticWireLine {
  readonly id: string;
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly yM: number;
  readonly wireSpacingM: number;
  readonly direction: 'forward' | 'reverse';
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticSwitchMarker {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticBuildingPlacement {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly widthM: number;
  readonly depthM: number;
  readonly heightM: number;
  readonly floors: number;
  readonly colorHex: number;
  readonly roofColorHex: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticTreePlacement {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly heightM: number;
  readonly crownRadiusM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

/** Полоса покрытия вдоль дороги: тротуар, газон или кромочная линия разметки. */
export interface StaticRoadOverlayPlacement {
  readonly kind: 'walk' | 'grass' | 'edge';
  readonly x1: number;
  readonly z1: number;
  readonly x2: number;
  readonly z2: number;
  readonly widthM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

/** Пешеходный переход («зебра») у перекрёстка: полоса с полосатой разметкой. */
export interface StaticCrosswalkPlacement {
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly widthM: number;
  readonly depthM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

/** Куст на газонной полосе между тротуаром и застройкой. */
export interface StaticBushPlacement {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly radiusM: number;
  readonly heightM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticStopPlacement {
  readonly id: string;
  readonly name: string;
  readonly kind: 'stop' | 'terminal';
  readonly x: number;
  readonly z: number;
  /** Позиция павильона/платформы: сдвинута за кромку асфальта, чтобы не стоять на дороге. */
  readonly shelterX: number;
  readonly shelterZ: number;
  readonly yawRad: number;
  readonly routes: readonly string[];
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticDepotPlacement {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly radiusM: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticPolePlacement {
  readonly x: number;
  readonly z: number;
  readonly heightM: number;
  /** Азимут кронштейна: направление «вниз по лучу» к центру дороги (рад, THREE rotation.y). */
  readonly yawRad: number;
  readonly chunkX: number;
  readonly chunkZ: number;
}

export interface StaticCityChunkBucket {
  readonly key: string;
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly roads: StaticRoadSegment[];
  readonly wires: StaticWireLine[];
  readonly switches: StaticSwitchMarker[];
  readonly poles: StaticPolePlacement[];
  readonly buildings: StaticBuildingPlacement[];
  readonly trees: StaticTreePlacement[];
  readonly bushes: StaticBushPlacement[];
  readonly stops: StaticStopPlacement[];
  readonly depots: StaticDepotPlacement[];
  readonly overlays: StaticRoadOverlayPlacement[];
  readonly crosswalks: StaticCrosswalkPlacement[];
}

export interface StaticCityBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface StaticCityWorldData {
  readonly chunkSizeM: number;
  readonly roadWidthM: number;
  readonly wireHeightM: number;
  readonly bounds: StaticCityBounds;
  readonly roads: readonly StaticRoadSegment[];
  readonly wires: readonly StaticWireLine[];
  readonly buildings: readonly StaticBuildingPlacement[];
  readonly trees: readonly StaticTreePlacement[];
  readonly bushes: readonly StaticBushPlacement[];
  readonly poles: readonly StaticPolePlacement[];
  readonly stops: readonly StaticStopPlacement[];
  readonly depots: readonly StaticDepotPlacement[];
  readonly overlays: readonly StaticRoadOverlayPlacement[];
  readonly crosswalks: readonly StaticCrosswalkPlacement[];
  readonly chunks: ReadonlyMap<string, StaticCityChunkBucket>;
}
