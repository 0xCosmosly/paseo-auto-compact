import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import type { NoticeData } from "../shared/rpc";
import { formatTokensShort } from "../shared/threshold";

export function NoticeRow({ item, theme }: PluginTimelineItemProps<NoticeData>) {
  const { tokens, threshold, source } = item.data;
  const label = `Auto-compacted at ${formatTokensShort(tokens)} tokens (${formatTokensShort(threshold)} ${source} limit)`;

  return (
    <View
      style={{
        paddingVertical: 4,
        paddingHorizontal: 10,
        borderRadius: 6,
        backgroundColor: theme.colors.surface1,
        alignSelf: "flex-start",
      }}
    >
      <Text
        style={{
          color: theme.colors.foregroundMuted,
          fontSize: Math.max(theme.fontSize?.sm ?? 12, 11),
        }}
      >
        {label}
      </Text>
    </View>
  );
}
