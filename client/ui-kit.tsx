import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

export const CARD_PADDING = SPACING.lg;
export const CONTROL_HEIGHT = 44;
export const CARD_RADIUS = 8;
/** Paseo's default reading/workspace content width on desktop. */
export const CONTENT_MAX_WIDTH = 820;

export function fontBase(theme: PluginTheme): number {
  return Math.max(theme.fontSize?.base ?? 14, 12);
}

export function fontSmall(theme: PluginTheme): number {
  return Math.max(theme.fontSize?.sm ?? 12, 11);
}

export function ActionButton({
  label,
  onPress,
  theme,
  disabled = false,
  primary = false,
  dense = false,
  icon,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  disabled?: boolean;
  primary?: boolean;
  /** Compact desktop-popover chrome: 32px visual control with a 44px hit area. */
  dense?: boolean;
  icon?: string;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={dense ? 6 : 4}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: dense ? 5 : 6,
        minHeight: dense ? 32 : CONTROL_HEIGHT,
        paddingHorizontal: dense ? 10 : SPACING.md,
        paddingVertical: dense ? 4 : SPACING.sm,
        borderRadius: dense ? 7 : CARD_RADIUS,
        borderWidth: 1,
        borderColor: primary ? theme.colors.accent : theme.colors.border,
        backgroundColor: primary
          ? theme.colors.accent
          : pressed || hovered
            ? theme.colors.surface2
            : theme.colors.surface1,
        opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
      })}
    >
      {icon ? (
        <Icon
          name={icon}
          size={dense ? 13 : 14}
          color={primary ? theme.colors.accentForeground : theme.colors.foregroundMuted}
        />
      ) : null}
      <Text
        style={{
          color: primary ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: fontSmall(theme),
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Card({
  children,
  theme,
  gap = SPACING.md,
}: {
  children: ReactNode;
  theme: PluginTheme;
  gap?: number;
}) {
  return (
    <View
      style={{
        gap,
        padding: CARD_PADDING,
        borderRadius: CARD_RADIUS,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      {children}
    </View>
  );
}

/** Matches Paseo's grouped-settings section heading. */
export function SectionTitle({
  children,
  theme,
}: {
  children: ReactNode;
  theme: PluginTheme;
}) {
  return (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: fontSmall(theme),
        fontWeight: "500",
        marginLeft: SPACING.xs,
      }}
    >
      {children}
    </Text>
  );
}

export function ToneDot({ color }: { color: string }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: color,
        marginTop: 2,
      }}
    />
  );
}

export function toneColor(
  theme: PluginTheme,
  tone: "neutral" | "accent" | "warning" | "danger" | "success",
): string {
  switch (tone) {
    case "accent":
      return theme.colors.accent;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "success":
      return theme.colors.statusSuccess;
    default:
      return theme.colors.foregroundMuted;
  }
}
