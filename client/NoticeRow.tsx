import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import type { NoticeData } from "../shared/rpc";
import { formatTokensShort } from "../shared/threshold";
import { registerNoticeTimelineWindow } from "./auto-windows-store";
import { CompactDivider } from "./CompactDivider";

export function NoticeRow({
  item,
  timestamp,
  agentId,
  theme,
}: PluginTimelineItemProps<NoticeData>) {
  const { tokens, threshold, source } = item.data;
  const label = `Context compacted at ${formatTokensShort(tokens)} tokens (${formatTokensShort(threshold)} ${source} limit)`;

  useEffect(() => {
    registerNoticeTimelineWindow(agentId, timestamp.getTime());
  }, [agentId, timestamp]);

  return <CompactDivider label={label} theme={theme} />;
}
