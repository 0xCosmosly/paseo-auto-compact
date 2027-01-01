import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import type { CompactTurnData } from "../shared/compact-turn";
import { findAutoCompactWindow } from "../shared/compaction-windows";
import {
  getAutoCompactWindows,
  subscribeAutoCompactWindows,
} from "./auto-windows-store";
import { CompactDivider } from "./CompactDivider";
import { InlineNotice } from "./InlineNotice";
import { useUiText } from "./i18n";

export function CompactTurnRow({
  item,
  timestamp,
  agentId,
  theme,
  layout,
}: PluginTimelineItemProps<CompactTurnData>) {
  const { t } = useUiText();
  const windows = useSyncExternalStore(
    subscribeAutoCompactWindows,
    () => getAutoCompactWindows(agentId),
    () => getAutoCompactWindows(agentId),
  );

  if (!item.data.auto) return <CompactDivider label={t("compactManualLabel")} theme={theme} />;

  const window = findAutoCompactWindow(timestamp.getTime(), windows);
  if (!window) return <CompactDivider label={t("compactAutoLabel")} theme={theme} />;
  // A window without notice data comes from an old saved notice row, which still draws itself.
  const notice = window.notice;
  if (!notice) return null;

  return (
    <InlineNotice
      tokens={notice.tokens}
      threshold={notice.threshold}
      source={notice.source}
      theme={theme}
      layout={layout}
    />
  );
}
