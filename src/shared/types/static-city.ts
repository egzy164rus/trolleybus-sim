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

export interface StaticCityJson {
  readonly metadata?: Record<string, unknown>;
  readonly nodes: readonly StaticCityNodeRaw[];
  readonly edges: readonly StaticCityEdgeRaw[];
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

export interface StaticStopPlacement {
  readonly id: string;
  readonly name: string;
  readonly kind: 'stop' | 'terminal';
  readonly x: number;
  readonly z: number;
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

export interface StaticCityChunkBucket {
  readonly key: string;
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly roads: StaticRoadSegment[];
  readonly wires: StaticWireLine[];
  readonly switches: StaticSwitchMarker[];
  readonly buildings: StaticBuildingPlacement[];
  readonly trees: StaticTreePlacement[];
  readonly stops: StaticStopPlacement[];
  readonly depots: StaticDepotPlacement[];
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
  readonly stops: readonly StaticStopPlacement[];
  readonly depots: readonly StaticDepotPlacement[];
  readonly chunks: ReadonlyMap<string, StaticCityChunkBucket>;
}
