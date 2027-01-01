import {
  useAgent,
  usePaseo,
  useRpc,
  useSettings,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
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
  capabilityText,
  holdsText,
  idleText,
  lastCompactionText,
  lockedReasonText,
  nextCompactionText,
  quotaText,
  thresholdLabelText,
} from "./diagnostics-text";
import { ActionButton, fontBase, fontSmall, SPACING } from "./ui-kit";
import { openAutoCompactSettings } from "./settings-opener";
import { useUiText } from "./i18n";

type Theme = PluginComposerPillPopoverProps["theme"];

/**
 * Fixed content width for the desktop quick-settings popover so the pill can center its
 * invisible Paseo popover anchor exactly above itself. Paseo adds a 1px border around it.
 */
export const QUICK_SETTINGS_WIDTH = 323;
export const QUICK_SETTINGS_OUTER_WIDTH = QUICK_SETTINGS_WIDTH + 2;

function PopoverFrame({
  compact,
  children,
}: {
  compact: boolean;
  children: ReactNode;
}) {
  if (compact) {
    return <View style={{ padding: SPACING.md, gap: SPACING.md }}>{children}</View>;
  }
  return (
    <ScrollView
      style={{ width: QUICK_SETTINGS_WIDTH, maxHeight: "100%" }}
      contentContainerStyle={{ padding: SPACING.md, gap: 9 }}
    >
      {children}
    </ScrollView>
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
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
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
  openScreen,
}: PluginComposerPillPopoverProps) {
  const { t } = useUiText();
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
      <View style={{ padding: SPACING.md }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>
          {t("popoverLoadingSettings")}
        </Text>
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View style={{ padding: SPACING.md, gap: SPACING.sm }}>
        <Text style={{ color: theme.colors.foreground, fontSize: fontBase(theme) }}>
          {t("popoverSettingsFailed")}
        </Text>
        <ErrorText theme={theme}>{settings.error}</ErrorText>
      </View>
    );
  }

  if (!agent) {
    return (
      <View style={{ padding: SPACING.md }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>
          {t("popoverChatUnavailable")}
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
  const lockedTitleText = lockedReasonText(t, lockedTitle);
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
    ? capabilityText(t, statusAgent.compactMode, statusAgent.commandError)
    : null;
  const nextAction = statusAgent
    ? nextCompactionText(t, {
        threshold: statusThreshold,
        usedTokens: statusAgent.usedTokens,
        compactMode: statusAgent.compactMode,
        awaitingShrinkFrom: statusAgent.awaitingShrinkFrom,
        cooldownUntil: statusAgent.cooldownUntil,
        retryDeltaTokens: values.retryDeltaTokens,
        now,
      })
    : null;
  const idleStatus = statusAgent ? idleText(t, statusAgent.idle, now) : null;
  const lastCompact = statusAgent ? lastCompactionText(t, statusAgent.lastCompaction, now) : null;
  const quotaStatus = quotaText(
    t,
    statusQuery.data?.quota ?? null,
    (values.quotaCommand ?? "").trim() !== "",
  );
  const holdsValue = statusAgent ? holdsText(t, statusAgent.holds) : null;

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
          setError(t("popoverThresholdError"));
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
          ? t("popoverThresholdCleared")
          : t("popoverThresholdSet", { tokens: formatTokensShort(next) }),
      );
      void statusQuery.refetch();
    } catch (err) {
      setError(
        t("popoverSaveThresholdError", {
          error: err instanceof Error ? err.message : String(err),
        }),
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
      setFeedback(t("popoverOverridesReset"));
      void statusQuery.refetch();
    } catch (err) {
      setError(
        t("popoverResetError", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setSaving(null);
    }
  };

  const openFullSettings = () => {
    try {
      if (!openAutoCompactSettings()) {
        setError(t("popoverOpenSettingsError"));
        return;
      }
      close();
    } catch (err) {
      setError(
        t("popoverOpenSettingsErrorDetail", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  const openDiagnostics = () => {
    openScreen({ screenId: "dashboard", params: { agentId } });
    close();
  };

  const baseSize = fontBase(theme);
  const smallSize = fontSmall(theme);
  const inputDisabled = saving !== null || controlsLocked;
  const canClearThreshold =
    saving === null &&
    !controlsLocked &&
    (metadataThreshold !== null || hasStoredThreshold || draftThreshold.trim() !== "");

  if (!layout.compact) {
    return (
      <PopoverFrame compact={false}>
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
            {t("popoverChatThreshold")}
          </Text>
          {lockedTitle ? (
            <Text style={{ color: theme.colors.statusWarning, fontSize: smallSize }}>
              {lockedTitleText}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <TextInput
              accessibilityLabel={t("popoverThresholdA11y")}
              value={draftThreshold}
              onChangeText={(text) => {
                setDraftThreshold(text);
                if (error) setError(null);
                if (feedback) setFeedback(null);
              }}
              editable={!inputDisabled}
              placeholder={t("popoverThresholdPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => void saveThreshold(false)}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 32,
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
            <ActionButton
              dense
              label={saving === "threshold" ? t("saving") : t("save")}
              onPress={() => void saveThreshold(false)}
              disabled={inputDisabled}
              primary
              theme={theme}
            />
            <ActionButton
              dense
              label={t("popoverClear")}
              onPress={() => void saveThreshold(true)}
              disabled={!canClearThreshold}
              theme={theme}
            />
          </View>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
            {t("popoverThresholdHint")}
          </Text>
          {error ? <ErrorText theme={theme}>{error}</ErrorText> : null}
          {feedback ? (
            <Text style={{ color: theme.colors.statusSuccess, fontSize: smallSize }}>
              {feedback}
            </Text>
          ) : null}
        </View>

        <View style={{ height: 1, backgroundColor: theme.colors.border }} />

        <View style={{ gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: smallSize,
                fontWeight: "600",
              }}
            >
              {t("popoverStatus")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("popoverDiagnostics")}
              hitSlop={{ top: 14, bottom: 14, left: 12, right: 12 }}
              onPress={openDiagnostics}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Icon name="Activity" size={12} color={theme.colors.accent} />
              <Text
                style={{
                  color: theme.colors.accent,
                  fontSize: smallSize,
                  fontWeight: "600",
                }}
              >
                {t("popoverDiagnostics")}
              </Text>
            </Pressable>
          </View>
          {statusQuery.isLoading ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
              {t("popoverChecking")}
            </Text>
          ) : statusError ? (
            <ErrorText theme={theme}>{t("popoverStatusError", { error: statusError })}</ErrorText>
          ) : statusAgent && capability && nextAction ? (
            <>
              <InfoRow
                label={t("popoverTrigger")}
                value={thresholdLabelText(
                  t,
                  statusThreshold,
                  statusAgent.thresholdSource,
                  statusAgent.matchedRule,
                )}
                theme={theme}
              />
              <InfoRow label={t("popoverNextCompact")} value={nextAction} theme={theme} />
              <InfoRow
                label="/compact"
                value={capability.label}
                detail={capability.detail}
                theme={theme}
              />
              <InfoRow
                label={t("popoverLastCompact")}
                value={lastCompact?.label ?? t("diagLastNone")}
                detail={lastCompact?.detail ?? null}
                theme={theme}
              />
            </>
          ) : (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
              {t("popoverChatNotActive")}
            </Text>
          )}
        </View>

        <View style={{ height: 1, backgroundColor: theme.colors.border }} />

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          <ActionButton
            dense
            label={t("popoverResetChat")}
            onPress={() => void resetChat()}
            disabled={!hasOverrides || saving !== null}
            theme={theme}
          />
          <ActionButton
            dense
            label={t("popoverOpenSettings")}
            icon="Settings"
            onPress={openFullSettings}
            theme={theme}
          />
        </View>
      </PopoverFrame>
    );
  }

  return (
    <PopoverFrame compact>
      <View style={{ gap: 6 }}>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
            fontWeight: "600",
          }}
        >
          {t("popoverChatThreshold")}
        </Text>
        {lockedTitle ? (
          <Text
            style={{
              color: theme.colors.statusWarning,
              fontSize: smallSize,
            }}
          >
            {lockedTitleText}
          </Text>
        ) : null}
        <View style={{ gap: 6 }}>
          <TextInput
            accessibilityLabel={t("popoverThresholdA11y")}
            value={draftThreshold}
            onChangeText={(text) => {
              setDraftThreshold(text);
              if (error) setError(null);
              if (feedback) setFeedback(null);
            }}
            editable={!inputDisabled}
            placeholder={t("popoverThresholdPlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => void saveThreshold(false)}
            style={{
              width: "100%",
              minHeight: 44,
              paddingHorizontal: 10,
              paddingVertical: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              fontSize: baseSize,
              opacity: inputDisabled ? 0.55 : 1,
            }}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACING.sm }}>
            <ActionButton
              label={saving === "threshold" ? t("saving") : t("save")}
              onPress={() => void saveThreshold(false)}
              disabled={inputDisabled}
              primary
              theme={theme}
            />
            <ActionButton
              label={t("popoverClear")}
              onPress={() => void saveThreshold(true)}
              disabled={!canClearThreshold}
              theme={theme}
            />
          </View>
        </View>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
          }}
        >
          {t("popoverThresholdHint")}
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

      <View style={{ gap: 6 }}>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: smallSize,
            fontWeight: "600",
          }}
        >
          {t("popoverStatus")}
        </Text>
        {statusQuery.isLoading ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
            {t("popoverChecking")}
          </Text>
        ) : statusError ? (
          <ErrorText theme={theme}>{t("popoverStatusError", { error: statusError })}</ErrorText>
        ) : statusAgent && capability && nextAction ? (
          <>
            <InfoRow
              label={t("popoverTrigger")}
              value={thresholdLabelText(
                t,
                statusThreshold,
                statusAgent.thresholdSource,
                statusAgent.matchedRule,
              )}
              theme={theme}
            />
            <InfoRow label={t("popoverNextCompact")} value={nextAction} theme={theme} />
            <InfoRow
              label="/compact"
              value={capability.label}
              detail={capability.detail}
              theme={theme}
            />
            <InfoRow
              label={t("popoverLastCompact")}
              value={lastCompact?.label ?? t("diagLastNone")}
              detail={lastCompact?.detail ?? null}
              theme={theme}
            />
            <View style={{ height: 1, backgroundColor: theme.colors.border, marginTop: 3 }} />
            <InfoRow label={t("idleState")} value={idleStatus?.label ?? "—"} detail={idleStatus?.detail ?? null} theme={theme} />
            <InfoRow label={t("holds")} value={holdsValue ?? "—"} theme={theme} />
            <InfoRow
              label={t("quotaShort")}
              value={quotaStatus.label}
              detail={quotaStatus.detail}
              theme={theme}
            />
            {statusAgent?.lastCompaction?.appliesOnNextTurn ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
                {t("contextNextTurnNote")}
              </Text>
            ) : null}
          </>
        ) : (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: smallSize }}>
            {t("popoverChatNotActive")}
          </Text>
        )}
      </View>

      <View style={{ height: 1, backgroundColor: theme.colors.border }} />

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACING.sm }}>
        <ActionButton
          label={t("popoverResetChat")}
          onPress={() => void resetChat()}
          disabled={!hasOverrides || saving !== null}
          theme={theme}
        />
        <ActionButton
          label={t("popoverDiagnostics")}
          icon="Activity"
          onPress={() => {
            openScreen({ screenId: "dashboard", params: { agentId } });
            close();
          }}
          theme={theme}
        />
        <ActionButton
          label={t("popoverOpenSettings")}
          icon="Settings"
          onPress={openFullSettings}
          theme={theme}
        />
      </View>
    </PopoverFrame>
  );
}
