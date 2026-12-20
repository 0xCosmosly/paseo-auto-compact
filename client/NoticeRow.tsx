import {
  useSettings,
  type PluginTimelineItemProps,
} from "@getpaseo/plugin/client";
import { useEffect } from "react";
import type { NoticeData } from "../shared/rpc";
import { autoCompactSettings } from "../shared/settings";
import { registerNoticeTimelineWindow } from "./auto-windows-store";
import { InlineNotice } from "./InlineNotice";

export function NoticeRow({
  item,
  timestamp,
  agentId,
  theme,
  layout,
}: PluginTimelineItemProps<NoticeData>) {
  const settings = useSettings(autoCompactSettings);
  const { tokens, threshold, source } = item.data;

  useEffect(() => {
    registerNoticeTimelineWindow(agentId, timestamp.getTime());
  }, [agentId, timestamp]);

  // Legacy persisted notice rows still use this renderer. New automatic compactions render
  // their notice from the virtual compaction marker row instead, so disabling the plugin
  // leaves no stored plugin row behind.
  const showCompactMessage =
    settings.status === "ready" ? settings.values.showCompactMessage : false;
  // Legacy notice rows anchor 36px above the footer (20px when the `/compact` row is
  // shown). Offset them down so the notice sits 28px below the footer row.
  const footerTop = showCompactMessage ? 48 : 64;

  return (
    <InlineNotice
      tokens={tokens}
      threshold={threshold}
      source={source}
      theme={theme}
      layout={layout}
      top={footerTop}
    />
  );
}
