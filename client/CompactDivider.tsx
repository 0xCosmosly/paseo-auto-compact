import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Text, View } from "react-native";

type Theme = PluginTimelineItemProps["theme"];

export function CompactDivider({
  label,
  theme,
  loading = false,
}: {
  label: string;
  theme: Theme;
  loading?: boolean;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingVertical: 12,
        paddingHorizontal: 16,
        gap: 8,
      }}
    >
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {loading ? (
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
        ) : (
          <Icon name="Scissors" size={12} color={theme.colors.foregroundMuted} />
        )}
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: Math.max(theme.fontSize?.sm ?? 12, 11),
          }}
        >
          {label}
        </Text>
      </View>
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />
    </View>
  );
}
