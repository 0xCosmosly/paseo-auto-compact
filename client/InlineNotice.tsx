import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { NoticeData } from "../shared/rpc";
import { formatTokensShort } from "../shared/threshold";
import { thresholdSourceText } from "./diagnostics-text";
import { useUiText } from "./i18n";

type Theme = PluginTimelineItemProps["theme"];
type Layout = PluginTimelineItemProps["layout"];

export function InlineNotice({
  tokens,
  threshold,
  source,
  theme,
  layout,
  top,
}: {
  tokens: number;
  threshold: number;
  source: NoticeData["source"];
  theme: Theme;
  layout: Layout;
  /** Omit to lay the notice out as a normal row. */
  top?: number;
}) {
  const { t } = useUiText();
  const limit = t("compactNoticeLimit", {
    source: thresholdSourceText(t, source),
    tokens: formatTokensShort(threshold),
  });
  const label = layout.compact
    ? t("compactNoticeCompact", { tokens: formatTokensShort(tokens), limit })
    : t("compactNoticeFull", { tokens: formatTokensShort(tokens), limit });
  const fontScale = Math.max(theme.fontSize?.base ?? 14, 12) / 14;
  const inset = Math.round(8 * fontScale);
  const textSize = Math.max((theme.fontSize?.sm ?? 12) + 1, 12);

  return (
    <View
      pointerEvents="none"
      style={{
        ...(top === undefined
          ? { paddingVertical: 4, paddingHorizontal: inset }
          : {
              position: "absolute" as const,
              top: Math.round(top * fontScale),
              left: inset,
              right: inset,
            }),
        minHeight: 24,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-start",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
          maxWidth: "100%",
        }}
      >
        <Icon name="Scissors" size={14} color={theme.colors.foregroundMuted} />
        <Text
          numberOfLines={layout.compact ? 2 : 1}
          ellipsizeMode="tail"
          style={{
            flexShrink: 1,
            color: theme.colors.foregroundMuted,
            fontSize: textSize,
          }}
        >
          {label}
        </Text>
      </View>
    </View>
  );
}
