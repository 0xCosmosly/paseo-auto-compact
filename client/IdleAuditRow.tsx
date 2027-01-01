import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Pressable } from "react-native";
import type { IdleAudit } from "../shared/idle-contracts";
import { formatTokensShort } from "../shared/threshold";
import { CompactDivider } from "./CompactDivider";
import { useUiText } from "./i18n";

export function IdleAuditRow({ item, theme, agentId, openScreen }: PluginTimelineItemProps<IdleAudit>) {
  const { t } = useUiText();
  const before = item.data.contextBefore;
  const after = item.data.contextAfter;
  const range =
    before !== null && after !== null
      ? after < before
        ? ` (${formatTokensShort(before)} → ${formatTokensShort(after)})`
        : ` (${formatTokensShort(before)} · ${t("lastCompactionApplying")})`
      : before !== null
        ? ` (${formatTokensShort(before)})`
        : "";
  const label =
    item.data.action === "archive"
      ? t("auditArchived")
      : `${t("auditIdleConfirmed")}${range}`;
  const divider = <CompactDivider label={label} theme={theme} />;
  if (!openScreen) return divider;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${t("popoverDiagnostics")}`}
      onPress={() => openScreen({ screenId: "dashboard", params: { agentId } })}
    >
      {divider}
    </Pressable>
  );
}
