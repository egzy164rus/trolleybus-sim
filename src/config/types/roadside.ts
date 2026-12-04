export type RoadsideCategory = 'building' | 'curb' | 'tree';

export type RoadsideSide = 'left' | 'right' | 'both';

export interface RoadsideSizeRange {
  readonly minWidthM: number;
  readonly maxWidthM: number;
  readonly minHeightM: number;
  readonly maxHeightM: number;
  readonly minDepthM: number;
  readonly maxDepthM: number;
}

export interface RoadsideCategoryRuleConfig {
  readonly densityPerMeter: number;
  readonly blockLengthM: number;
  readonly variantsCount: number;
  readonly lateralDistanceMinM: number;
  readonly lateralDistanceMaxM: number;
  readonly sizeRange: RoadsideSizeRange;
}

export interface RoadsideZoneConfig {
  readonly id: string;
  readonly side: RoadsideSide;
  readonly zStartM: number;
  readonly zEndM: number;
  readonly lateralOffsetMinM: number;
  readonly lateralOffsetMaxM: number;
  readonly allowedCategories: readonly RoadsideCategory[];
}

export interface RoadsideExclusionZoneConfig {
  readonly id: string;
  readonly side: RoadsideSide;
  readonly zMinM: number;
  readonly zMaxM: number;
}

export interface RoadsideConfig {
  readonly id: string;
  readonly seed: number;
  readonly groundY: number;
  readonly zones: readonly RoadsideZoneConfig[];
  readonly categories: Readonly<Record<RoadsideCategory, RoadsideCategoryRuleConfig>>;
  readonly exclusions?: readonly RoadsideExclusionZoneConfig[];
}
