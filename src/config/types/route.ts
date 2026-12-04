export interface RouteStopScheduleConfig {
  readonly stopId: string;
  readonly scheduledTimeSec: number;
  readonly toleranceSec: number;
}

export interface RouteConfig {
  readonly id: string;
  readonly name: string;
  readonly terminalStopId: string;
  readonly stops: readonly RouteStopScheduleConfig[];
}
