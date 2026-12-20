import type { NoticeData } from "./rpc";

export interface AutoCompactWindow {
  startedAt: number;
  endedAt?: number | null;
  /** Notice text data for new auto-compactions rendered at the native marker row. */
  notice?: NoticeData;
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

/** Finds the automatic compaction window that owns a native compaction marker timestamp. */
export function findAutoCompactWindow(
  timestampMs: number,
  windows: readonly AutoCompactWindow[] | undefined | null,
): AutoCompactWindow | undefined {
  if (!windows || windows.length === 0) return undefined;
  return windows.find((window) => {
    const start = window.startedAt - AUTO_COMPACT_WINDOW_START_TOLERANCE_MS;
    const end =
      window.endedAt == null
        ? autoCompactWindowEffectiveEnd(window)
        : autoCompactWindowEffectiveEnd(window) + AUTO_COMPACT_WINDOW_END_TOLERANCE_MS;
    return timestampMs >= start && timestampMs <= end;
  });
}

/**
 * Whether a native Paseo compaction timeline item belongs to an automatic
 * /compact that the plugin triggered.
 */
export function isWithinAutoCompactWindow(
  timestampMs: number,
  windows: readonly AutoCompactWindow[] | undefined | null,
): boolean {
  return findAutoCompactWindow(timestampMs, windows) !== undefined;
}
