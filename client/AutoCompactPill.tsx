import {
  usePaseo,
  useAgent,
  useRpc,
  useSettings,
  type PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { compactStatusRpc } from "../shared/rpc";
import { autoCompactSettings } from "../shared/settings";
import { actionableText, lockedReasonText } from "./diagnostics-text";
import { useUiText } from "./i18n";
import {
  AUTO_COMPACT_DISABLED_METADATA_KEY,
  autoCompactLockedReason,
  isAutoCompactDisabledByThread,
} from "../shared/thread-toggle";
import {
  AutoCompactPopover,
  QUICK_SETTINGS_OUTER_WIDTH,
} from "./AutoCompactPopover";
import { DESKTOP_SWITCH, IosSwitch } from "./IosSwitch";

function callEventMethod(event: unknown, key: "preventDefault" | "stopPropagation") {
  if (typeof event !== "object" || event === null) return;
  const fn = Reflect.get(event, key);
  if (typeof fn === "function") fn.call(event);
}

function dismissContextMenu(event: unknown) {
  callEventMethod(event, "preventDefault");
  callEventMethod(event, "stopPropagation");
}

export function AutoCompactPill({
  agentId,
  layout,
  theme,
  openPopover,
}: PluginComposerPillItemProps) {
  const { t } = useUiText();
  const paseo = usePaseo();
  const agent = useAgent(agentId);
  const settings = useSettings(autoCompactSettings);
  const toast = useToast();
  const fetchStatus = useRpc(compactStatusRpc);
  const metadataDisabled = isAutoCompactDisabledByThread(agent?.metadata);
  const [optimisticDisabled, setOptimisticDisabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pillLayout, setPillLayout] = useState({ x: 0, width: 0 });

  const pillVisible = settings.status === "ready" ? settings.values.showPill !== false : true;
  const statusQuery = useQuery({
    queryKey: ["paseo-auto-compact", "pill-status", agentId, agent?.status ?? null, agent?.updatedAt ?? null],
    queryFn: () => fetchStatus({ agentId, probeCommands: false, refresh: false }),
    enabled: agent !== null && settings.status === "ready" && pillVisible,
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  useEffect(() => {
    setOptimisticDisabled(null);
  }, [metadataDisabled]);

  if (!agent || settings.status !== "ready" || !pillVisible) return null;

  const threadDisabled = optimisticDisabled ?? metadataDisabled;
  const lockedTitle = autoCompactLockedReason({
    enabled: settings.values.enabled,
    provider: agent.provider,
    excludedProviders: settings.values.excludedProviders,
    labels: agent.labels,
  });

  const handlePress = async () => {
    if (saving || lockedTitle) return;
    const nextDisabled = !threadDisabled;
    setOptimisticDisabled(nextDisabled);
    setSaving(true);
    try {
      await paseo.agents.ref(agentId).setMetadata({
        [AUTO_COMPACT_DISABLED_METADATA_KEY]: nextDisabled ? true : null,
      });
    } catch (err) {
      setOptimisticDisabled(null);
      const message = err instanceof Error ? err.message : String(err);
      toast.error(t("pillUpdateError", { error: message }));
    } finally {
      setSaving(false);
    }
  };

  const openQuickSettings = () => {
    openPopover(AutoCompactPopover);
  };

  const handleContextMenu = (event: unknown) => {
    dismissContextMenu(event);
    openQuickSettings();
  };

  const handleSwitchPress = (event: unknown) => {
    if (typeof event === "object" && event !== null && "stopPropagation" in event) {
      callEventMethod(event, "stopPropagation");
    }
    void handlePress();
  };

  const statusAgent = statusQuery.data?.agents.find((entry) => entry.id === agentId) ?? null;
  const actionable = statusAgent ? actionableText(t, statusAgent) : null;
  const quotaIssue =
    statusQuery.data?.quota !== null &&
    statusQuery.data?.quota !== undefined &&
    !statusQuery.data.quota.ok &&
    (settings.values.quotaCommand ?? "").trim() !== "";
  const indicator =
    actionable?.tone === "danger" || quotaIssue
      ? theme.colors.statusDanger
      : actionable
        ? theme.colors.statusWarning
        : null;
  const lockText = lockedReasonText(t, lockedTitle) ?? lockedTitle;
  const statusHint = actionable
    ? t("pillStatusHint", { badge: actionable.badge, diagnostics: t("popoverDiagnostics") })
    : t("pillHintOpen");
  const enabled = !lockedTitle && !threadDisabled;
  const disabled = saving || lockedTitle !== null;
  const geometry = DESKTOP_SWITCH;
  const switchAccessibilityLabel = lockedTitle
    ? t("pillSwitchLocked", { reason: lockText ?? lockedTitle })
    : threadDisabled
      ? t("pillSwitchOff")
      : t("pillSwitchOn");

  const anchorLeft =
    pillLayout.x + pillLayout.width / 2 - QUICK_SETTINGS_OUTER_WIDTH / 2;

  return (
    <View style={{ position: "relative" }}>
      {!layout.compact && pillLayout.width > 0 ? (
        // Paseo anchors plugin popovers with side="top", align="start" and measures a
        // ComposerPill's box. Our custom pill can't use ComposerPill directly (it has no
        // slot for the switch), so render an invisible one offset left of the pill so the
        // fixed-width popover opens centered above the pill instead of left-aligned to it.
        <View
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
          style={{
            position: "absolute",
            left: anchorLeft,
            top: 0,
            opacity: 0,
            pointerEvents: "none",
          }}
        >
          <ComposerPill
            icon="Scissors"
            label="Auto-compact"
            onPress={openQuickSettings}
          />
        </View>
      ) : null}
      <View
        onLayout={(event) => {
          const { x, width } = event.nativeEvent.layout;
          setPillLayout((prev) =>
            Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - width) < 0.5
              ? prev
              : { x, width },
          );
        }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 32,
          paddingRight: 12,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor:
            hovered ? theme.colors.surface2 : theme.colors.surface1,
        }}
      >
        <Pressable
          onPress={openQuickSettings}
          onLongPress={layout.platform === "web" ? undefined : openQuickSettings}
          delayLongPress={450}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 2 }}
          // @ts-ignore - onContextMenu is web-only and not in RN types.
          onContextMenu={layout.platform === "web" ? handleContextMenu : undefined}
          accessibilityRole="button"
          accessibilityLabel={t("pillSettingsA11y")}
          accessibilityHint={statusHint}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            alignSelf: "stretch",
            paddingLeft: 12,
            paddingVertical: 4,
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <Icon name="Scissors" size={14} color={theme.colors.foregroundMuted} />
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: Math.max(theme.fontSize?.sm ?? 12, 11),
            }}
          >
            Auto-compact
          </Text>
          {indicator ? (
            <View
              accessibilityElementsHidden
              importantForAccessibility="no"
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: indicator,
              }}
            />
          ) : null}
        </Pressable>
        <Pressable
          disabled={disabled}
          onPress={handleSwitchPress}
          onLongPress={layout.platform === "web" ? undefined : openQuickSettings}
          // @ts-ignore - onContextMenu is web-only and not in RN types.
          onContextMenu={layout.platform === "web" ? handleContextMenu : undefined}
          delayLongPress={450}
          hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
          accessibilityRole="switch"
          accessibilityLabel={switchAccessibilityLabel}
          accessibilityHint={t("pillHintToggle")}
          accessibilityState={{ checked: enabled, disabled }}
          aria-checked={enabled}
          aria-disabled={disabled}
          style={({ pressed }) => ({
            borderRadius: 999,
            opacity: pressed && !disabled ? 0.75 : 1,
          })}
        >
          <IosSwitch
            value={enabled}
            disabled={disabled}
            geometry={geometry}
            theme={theme}
          />
        </Pressable>
      </View>
    </View>
  );
}
