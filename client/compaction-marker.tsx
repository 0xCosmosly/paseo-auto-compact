import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import {
  compactionMarkerLabel,
  type CompactionMarkerData,
} from "../shared/compaction-marker";
import { isWithinAutoCompactWindow } from "../shared/compaction-windows";
import {
  getAutoCompactWindows,
  subscribeAutoCompactWindows,
} from "./auto-windows-store";
import { CompactDivider } from "./CompactDivider";

export function CompactionMarkerRow({
  item,
  timestamp,
  agentId,
  theme,
}: PluginTimelineItemProps<CompactionMarkerData>) {
  const windows = useSyncExternalStore(
    subscribeAutoCompactWindows,
    () => getAutoCompactWindows(agentId),
    () => getAutoCompactWindows(agentId),
  );

  if (isWithinAutoCompactWindow(timestamp.getTime(), windows)) return null;

  return (
    <CompactDivider
      label={compactionMarkerLabel(item.data)}
      theme={theme}
      loading={item.data.status === "loading"}
    />
  );
}
