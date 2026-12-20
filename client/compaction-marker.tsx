import {
  useSettings,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import {
  compactionMarkerLabel,
  type CompactionMarkerData,
} from "../shared/compaction-marker";
import { findAutoCompactWindow } from "../shared/compaction-windows";
import { autoCompactSettings } from "../shared/settings";
import {
  getAutoCompactWindows,
  subscribeAutoCompactWindows,
} from "./auto-windows-store";
import { CompactDivider } from "./CompactDivider";
import { InlineNotice } from "./InlineNotice";

export function CompactionMarkerRow({
  item,
  timestamp,
  agentId,
  theme,
  layout,
}: PluginTimelineItemProps<CompactionMarkerData>) {
  const settings = useSettings(autoCompactSettings);
  const windows = useSyncExternalStore(
    subscribeAutoCompactWindows,
    () => getAutoCompactWindows(agentId),
    () => getAutoCompactWindows(agentId),
  );

  const autoWindow = findAutoCompactWindow(timestamp.getTime(), windows);
  if (autoWindow) {
    if (!autoWindow.notice) return null;
    const showCompactMessage =
      settings.status === "ready" ? settings.values.showCompactMessage : false;
    // Marker rows sit 56px below the assistant footer (157px when the `/compact` row is
    // shown). Position the notice 28px below the footer in the gap after the footer row.
    const top = showCompactMessage ? -129 : -28;
    return (
      <InlineNotice
        tokens={autoWindow.notice.tokens}
        threshold={autoWindow.notice.threshold}
        source={autoWindow.notice.source}
        theme={theme}
        layout={layout}
        top={top}
      />
    );
  }

  return (
    <CompactDivider
      label={compactionMarkerLabel(item.data)}
      theme={theme}
      loading={item.data.status === "loading"}
    />
  );
}
