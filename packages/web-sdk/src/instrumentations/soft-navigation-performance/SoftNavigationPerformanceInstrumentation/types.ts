export type PerformanceSoftNavigationTiming = PerformanceEntry & {
  navigationId: number;
  interactionId?: number;
  paintTime?: number | null;
  presentationTime?: number | null;
};
