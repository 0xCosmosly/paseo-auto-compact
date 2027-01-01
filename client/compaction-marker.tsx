import {
  useSettings,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { compactionMarkerText } from "./diagnostics-text";
import { autoCompactSettings } from "../shared/settings";
import {
  getAutoCompactWindows,
  subscribeAutoCompactWindows,
} from "./auto-windows-store";
import type { CompactionMarkerData } from "../shared/compaction-marker";
import { findAutoCompactWindow } from "../shared/compaction-windows";
import { CompactDivider } from "./CompactDivider";
import { InlineNotice } from "./InlineNotice";
import { useUiText } from "./i18n";

export function CompactionMarkerRow({
  item,
  timestamp,
  agentId,
  theme,
  layout,
}: PluginTimelineItemProps<CompactionMarkerData>) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  const windows = useSyncExternalStore(
    subscribeAutoCompactWindows,
    () => getAutoCompactWindows(agentId),
    () => getAutoCompactWindows(agentId),
  );

  const autoWindow = findAutoCompactWindow(timestamp.getTime(), windows);
  if (autoWindow) {
    const showCompactMessage =
      settings.status === "ready" ? settings.values.showCompactMessage : false;
    // With `/compact` hidden, the row standing in for that message shows the notice.
    if (!autoWindow.notice || !showCompactMessage) return null;
    // With the `/compact` row shown, marker rows sit 157px below the assistant footer.
    // Position the notice 28px below the footer in the gap after the footer row.
    const top = -129;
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
      label={compactionMarkerText(t, item.data)}
      theme={theme}
      loading={item.data.status === "loading"}
    />
  );
}
