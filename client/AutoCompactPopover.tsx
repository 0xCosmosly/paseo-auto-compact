import {
  useAgent,
  usePaseo,
  useRpc,
  useSettings,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { compactStatusRpc } from "../shared/rpc";
import { autoCompactSettings } from "../shared/settings";
import {
  formatTokensExact,
  formatTokensShort,
  parseTokenInput,
} from "../shared/threshold";
import {
  AUTO_COMPACT_DISABLED_METADATA_KEY,
  AUTO_COMPACT_THRESHOLD_METADATA_KEY,
  MAX_THREAD_THRESHOLD_TOKENS,
  MIN_THREAD_THRESHOLD_TOKENS,
  autoCompactLockedReason,
  getThreadThresholdOverride,
  hasThreadThresholdMetadata,
  isAutoCompactDisabledByThread,
} from "../shared/thread-toggle";
import {
  describeNextCompaction,
  formatCompactCapability,
  formatRelativeCompactTime,
  formatThreadThresholdLabel,
} from "../shared/thread-status";
import { openAutoCompactSettings } from "./settings-opener";

type Theme = PluginComposerPillPopoverProps["theme"];

/**
 * Fixed content width for the desktop quick-settings popover so the pill can center its
 * invisible Paseo popover anchor exactly above itself. Paseo adds a 1px border around it.
 */
export const QUICK_SETTINGS_WIDTH = 323;
export const QUICK_SETTINGS_OUTER_WIDTH = QUICK_SETTINGS_WIDTH + 2;

function fontBase(theme: Theme): number {
  return Math.max(theme.fontSize?.base ?? 14, 12);
}

function fontSmall(theme: Theme): number {
  return Math.max(theme.fontSize?.sm ?? 12, 11);
}

function PopoverButton({
  label,
  onPress,
  disabled = false,
  variant = "secondary",
  icon,
  theme,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary";
  icon?: string;
  theme: Theme;
}) {
  const [hovered, setHovered] = useState(false);
  const primary = variant === "primary";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        minHeight: 30,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 7,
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
          size={13}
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

function InfoRow({
  label,
  value,
  detail,
  theme,
}: {
  label: string;
  value: string;
  detail?: string | null;
  theme: Theme;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <Text
        style={{
          width: 86,
          color: theme.colors.foregroundMuted,
          fontSize: fontSmall(theme),
        }}
      >
        {label}
      </Text>
      <View style={{ flex: 1, gap: 1 }}>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: fontBase(theme),
            fontVariant: ["tabular-nums"],
          }}
        >
          {value}
        </Text>
        {detail ? (
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: fontSmall(theme),
              fontVariant: ["tabular-nums"],
            }}
          >
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ErrorText({ children, theme }: { children: ReactNode; theme: Theme }) {
  return (
    <Text
      style={{
        color: theme.colors.statusDanger,
        fontSize: fontSmall(theme),
      }}
    >
      {children}
    </Text>
  );
}

export function AutoCompactPopover({
  agentId,
  theme,
  layout,
  close,
}: PluginComposerPillPopoverProps) {
  const paseo = usePaseo();
  const agent = useAgent(agentId);
  const settings = useSettings(autoCompactSettings);
  const fetchStatus = useRpc(compactStatusRpc);
  const metadataDisabled = isAutoCompactDisabledByThread(agent?.metadata);
  const metadataThreshold = getThreadThresholdOverride(agent?.metadata);
  const hasStoredThreshold = hasThreadThresholdMetadata(agent?.metadata);

  const [draftThreshold, setDraftThreshold] = useState(
    metadataThreshold !== null ? formatTokensExact(metadataThreshold) : "",
  );
  const [saving, setSaving] = useState<"threshold" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setDraftThreshold(metadataThreshold !== null ? formatTokensExact(metadataThreshold) : "");
  }, [metadataThreshold]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const settingsReady = settings.status === "ready" ? settings.values : null;
  const settingsRevision = settings.status === "ready" ? settings.revision : settings.status;

  const statusQuery = useQuery({
    queryKey: [
      "paseo-auto-compact",
      "thread-status",
      agentId,
      metadataDisabled,
      metadataThreshold,
      hasStoredThreshold,
      settingsRevision,
      agent?.status ?? null,
      agent?.updatedAt ?? null,
    ],
    queryFn: () => fetchStatus({ agentId, probeCommands: true, refresh: false }),
    enabled: agent !== null && settingsReady !== null,
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 15_000,
  });

  if (settings.status === "loading") {
    return (
      <View style={{ padding: 14 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>
          Loading Auto Compact settings…
        </Text>
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={{ padding: 14, gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: fontBase(theme) }}>
          Couldn't load Auto Compact settings.
        </Text>
        <ErrorText theme={theme}>{settings.error}</ErrorText>
      </View>
    );
  }

  if (!agent) {
    return (
      <View style={{ padding: 14 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>
          This chat is no longer available.
        </Text>
      </View>
    );
  }

  const values = settings.values;
  const lockedTitle = autoCompactLockedReason({
    enabled: values.enabled,
    provider: agent.provider,
    excludedProviders: values.excludedProviders,
    labels: agent.labels,
  });
  const controlsLocked = lockedTitle !== null;
  const hasOverrides = metadataDisabled || metadataThreshold !== null || hasStoredThreshold;

  const statusAgent = statusQuery.data?.agents.find((entry) => entry.id === agentId) ?? null;
  const statusError =
    statusQuery.error instanceof Error
      ? statusQuery.error.message
      : statusQuery.error
        ? String(statusQuery.error)
        : null;
  const statusEnabled = statusQuery.data?.enabled ?? values.enabled;
  const statusThreshold = statusEnabled && statusAgent ? statusAgent.threshold : null;
  const capability = statusAgent
    ? formatCompactCapability(statusAgent.compactMode, statusAgent.commandError)
    : null;
  const nextAction = statusAgent
    ? describeNextCompaction({
        threshold: statusThreshold,
        usedTokens: statusAgent.usedTokens,
        compactMode: statusAgent.compactMode,
        awaitingShrinkFrom: statusAgent.awaitingShrinkFrom,
        cooldownUntil: statusAgent.cooldownUntil,
        retryDeltaTokens: values.retryDeltaTokens,
        now,
      })
    : null;

  const saveThreshold = async (clear = false) => {
    if (saving !== null || controlsLocked) return;
    let next: number | null = null;

    if (!clear) {
      const raw = draftThreshold.trim();
      if (raw !== "") {
        const parsed = parseTokenInput(raw);
        if (
          parsed === null ||
          parsed < MIN_THREAD_THRESHOLD_TOKENS ||
          parsed > MAX_THREAD_THRESHOLD_TOKENS
        ) {
          setFeedback(null);
          setError("Enter 10k–10M as 180k, 1.5m, or 250000, or leave blank to clear.");
          return;
        }
        next = parsed;
      }
    }

    setError(null);
    setFeedback(null);
    setSaving("threshold");
    try {
      await paseo.agents.ref(agentId).setMetadata({
        [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: next,
      });
      setDraftThreshold(next === null ? "" : formatTokensExact(next));
      setFeedback(
        next === null
          ? "Chat threshold override cleared."
          : `This chat will compact at ${formatTokensShort(next)}.`,
      );
      void statusQuery.refetch();
    } catch (err) {
      setError(
        `Couldn't save chat threshold: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(null);
    }
  };

  const resetChat = async () => {
    if (saving !== null) return;
    setError(null);
    setFeedback(null);
    setSaving("reset");
    try {
      await paseo.agents.ref(agentId).setMetadata({
        [AUTO_COMPACT_DISABLED_METADATA_KEY]: null,
        [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: null,
      });
      setDraftThreshold("");
      setFeedback("Chat overrides reset.");
      void statusQuery.refetch();
    } catch (err) {
      setError(
        `Couldn't reset chat overrides: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(null);
    }
  };

  const openFullSettings = () => {
    try {
      if (!openAutoCompactSettings()) {
        setError("Couldn't open Auto Compact settings.");
        return;
      }
      close();
    } catch (err) {
      setError(
        `Couldn't open Auto Compact settings: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const baseSize = fontBase(theme);
  const smallSize = fontSmall(theme);
  const inputDisabled = saving !== null || controlsLocked;
  const canClearThreshold =
    saving === null &&
    !controlsLocked &&
    (metadataThreshold !== null || hasStoredThreshold || draftThreshold.trim() !== "");

  return (
    <View
      style={{
        padding: 12,
        gap: 9,
        width: layout.compact ? undefined : QUICK_SETTINGS_WIDTH,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name="Scissors" size={15} color={theme.colors.foregroundMuted} />
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: baseSize + 1,
            fontWeight: "600",
          }}
        >
          Auto-compact
        </Text>
      </View>

      <View style={{ height: 1, backgroundColor: theme.colors.border }} />

      <View style={{ gap: 5 }}>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
            fontWeight: "600",
          }}
        >
          Chat threshold
        </Text>
        {lockedTitle ? (
          <Text
            style={{
              color: theme.colors.statusWarning,
              fontSize: smallSize,
            }}
          >
            {lockedTitle}
          </Text>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            accessibilityLabel="Chat threshold override"
            value={draftThreshold}
            onChangeText={(text) => {
              setDraftThreshold(text);
              if (error) setError(null);
            }}
            editable={!inputDisabled}
            placeholder="e.g. 180k or 1.5m"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => void saveThreshold(false)}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 30,
              paddingHorizontal: 9,
              paddingVertical: 4,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              fontSize: baseSize,
              opacity: inputDisabled ? 0.55 : 1,
            }}
          />
          <PopoverButton
            label={saving === "threshold" ? "Saving…" : "Save"}
            onPress={() => void saveThreshold(false)}
            disabled={inputDisabled}
            variant="primary"
            theme={theme}
          />
          <PopoverButton
            label="Clear"
            onPress={() => void saveThreshold(true)}
            disabled={!canClearThreshold}
            theme={theme}
          />
        </View>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
          }}
        >
          Type a token count for this chat: 180k, 1.5m, or 250000 (10k–10M). Blank uses global
          rules.
        </Text>
        {error ? <ErrorText theme={theme}>{error}</ErrorText> : null}
        {feedback ? (
          <Text
            style={{
              color: theme.colors.statusSuccess,
              fontSize: smallSize,
            }}
          >
            {feedback}
          </Text>
        ) : null}
      </View>

      <View style={{ height: 1, backgroundColor: theme.colors.border }} />

      <View style={{ gap: 5 }}>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
            fontWeight: "600",
          }}
        >
          Status
        </Text>
        {statusQuery.isLoading ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
            Checking this chat…
          </Text>
        ) : statusError ? (
          <ErrorText theme={theme}>Couldn't load chat status: {statusError}</ErrorText>
        ) : statusAgent && capability && nextAction ? (
          <>
            <InfoRow
              label="Trigger"
              value={formatThreadThresholdLabel(
                statusThreshold,
                statusAgent.thresholdSource,
                statusAgent.matchedRule,
              )}
              theme={theme}
            />
            <InfoRow label="Next compact" value={nextAction} theme={theme} />
            <InfoRow
              label="/compact"
              value={capability.label}
              detail={capability.detail}
              theme={theme}
            />
            <InfoRow
              label="Last compact"
              value={formatRelativeCompactTime(statusAgent.lastCompactedAt, now)}
              theme={theme}
            />
          </>
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
            This chat isn't in the active list.
          </Text>
        )}
      </View>

      <View style={{ height: 1, backgroundColor: theme.colors.border }} />

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <PopoverButton
          label="Reset chat"
          onPress={() => void resetChat()}
          disabled={!hasOverrides || saving !== null}
          theme={theme}
        />
        <PopoverButton
          label="Open settings"
          icon="Settings"
          onPress={openFullSettings}
          theme={theme}
        />
      </View>
    </View>
  );
}
