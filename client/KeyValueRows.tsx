import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { newRuleRow, type RuleRow } from "../shared/settings-draft";

type Theme = PluginSurfaceProps["theme"];

export function KeyValueRows({
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  addLabel,
  removeLabel,
  theme,
  error,
  keyLabel,
  valueLabel,
  keyA11yLabel,
  valueA11yLabel,
}: {
  rows: readonly RuleRow[];
  onChange: (rows: RuleRow[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  addLabel: string;
  removeLabel: string;
  theme: Theme;
  error?: string | null;
  keyLabel: string;
  valueLabel: string;
  keyA11yLabel: string;
  valueA11yLabel: string;
}) {
  const small = Math.max(theme.fontSize?.sm ?? 12, 11);
  const base = Math.max(theme.fontSize?.base ?? 14, 12);
  const labelStyle = {
    color: theme.colors.foregroundMuted,
    fontSize: Math.max(small - 1, 10),
    fontWeight: "600" as const,
  };
  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    color: theme.colors.foreground,
    fontSize: base,
  };
  const update = (index: number, patch: Partial<RuleRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row, index) => (
        <View
          key={row.id ?? index}
          style={{
            gap: 8,
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface0,
          }}
        >
          <View style={{ gap: 4 }}>
            <Text style={labelStyle}>{keyLabel}</Text>
            <TextInput
              accessibilityLabel={`${keyA11yLabel} ${index + 1}`}
              value={row.key}
              onChangeText={(text) => update(index, { key: text })}
              placeholder={keyPlaceholder}
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={{ ...inputStyle, width: "100%" }}
            />
          </View>
          <View style={{ gap: 4 }}>
            <Text style={labelStyle}>{valueLabel}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <TextInput
                accessibilityLabel={`${valueA11yLabel} ${index + 1}`}
                value={row.value}
                onChangeText={(text) => update(index, { value: text })}
                placeholder={valuePlaceholder}
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${removeLabel} ${row.key || index + 1}`}
                hitSlop={4}
                onPress={() => onChange(rows.filter((_, i) => i !== index))}
                style={({ pressed }) => ({
                  minHeight: 44,
                  minWidth: 44,
                  justifyContent: "center",
                  alignItems: "center",
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
                })}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: small, fontWeight: "600" }}>
                  {removeLabel}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      ))}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={addLabel}
          hitSlop={4}
          onPress={() => onChange([...rows, newRuleRow()])}
          style={({ pressed }) => ({
            minHeight: 44,
            justifyContent: "center",
            paddingHorizontal: 12,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
          })}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: small, fontWeight: "600" }}>
            + {addLabel}
          </Text>
        </Pressable>
        {error ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: small, flex: 1 }}>{error}</Text>
        ) : null}
      </View>
    </View>
  );
}
