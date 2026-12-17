export interface AutoCompactWindow {
  startedAt: number;
  endedAt?: number | null;
}

export const AUTO_COMPACT_WINDOW_START_TOLERANCE_MS = 5_000;
export const AUTO_COMPACT_WINDOW_END_TOLERANCE_MS = 1_000;
export const AUTO_COMPACT_WINDOW_MAX_OPEN_MS = 15 * 60_000;
export const AUTO_COMPACT_HISTORICAL_NOTICE_WINDOW_MS = 2 * 60_000;

/** Bounded end for a window so stale state or late closes cannot hide later markers. */
export function autoCompactWindowEffectiveEnd(window: AutoCompactWindow): number {
  const maxEnd = window.startedAt + AUTO_COMPACT_WINDOW_MAX_OPEN_MS;
  return window.endedAt == null ? maxEnd : Math.min(window.endedAt, maxEnd);
}

export function historicalNoticeAutoCompactWindow(startedAt: number): AutoCompactWindow {
  return { startedAt, endedAt: startedAt + AUTO_COMPACT_HISTORICAL_NOTICE_WINDOW_MS };
}

/**
 * Whether a native Paseo compaction timeline item belongs to an automatic
 * /compact that the plugin triggered and annotated with its own notice row.
 */
export function isWithinAutoCompactWindow(
  timestampMs: number,
  windows: readonly AutoCompactWindow[] | undefined | null,
): boolean {
  if (!windows || windows.length === 0) return false;
  return windows.some((window) => {
    const start = window.startedAt - AUTO_COMPACT_WINDOW_START_TOLERANCE_MS;
    const end =
      window.endedAt == null
        ? autoCompactWindowEffectiveEnd(window)
        : autoCompactWindowEffectiveEnd(window) + AUTO_COMPACT_WINDOW_END_TOLERANCE_MS;
    return timestampMs >= start && timestampMs <= end;
  });
}
