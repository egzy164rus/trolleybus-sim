export type CityMapZoneType = 'lake' | 'park';

export interface CityMapZone {
  readonly id: string;
  readonly name: string;
  readonly type: CityMapZoneType;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
}

export interface CityMapDepotPosition {
  readonly x: number;
  readonly z: number;
}

export interface CityMapDepot {
  readonly id: string;
  readonly name: string;
  readonly position: CityMapDepotPosition;
  readonly radius: number;
}

export type CityMapRoadKind = 'arterial' | 'diagonal' | 'ring';

export type CityMapPoint2D = readonly [number, number];

export interface CityMapRoad {
  readonly id: string;
  readonly name: string;
  readonly kind: CityMapRoadKind;
  readonly widthM: number;
  readonly twoWay: boolean;
  readonly points: readonly CityMapPoint2D[];
}

export interface CityMapStop {
  readonly id: string;
  readonly name: string;
  readonly roadId: string;
  readonly x: number;
  readonly z: number;
}

export interface CityMapBounds {
  readonly width: number;
  readonly depth: number;
}

export interface CityMapConfig {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly groundY: number;
  readonly boundsM: CityMapBounds;
  readonly wireHeightM: number;
  readonly wireLaneOffsetM: number;
  readonly zones: readonly CityMapZone[];
  readonly depots: readonly CityMapDepot[];
  readonly roads: readonly CityMapRoad[];
  readonly stops: readonly CityMapStop[];
}
