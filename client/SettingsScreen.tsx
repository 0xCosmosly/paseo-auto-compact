import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { compactStatusRpc, testQuotaRpc, type QuotaSnapshotData } from "../shared/rpc";
import { autoCompactSettings, type AutoCompactSettings } from "../shared/settings";
import {
  draftFromSettings,
  previewTtlRules,
  validateDraft,
  type DraftField,
  type SettingsDraft,
} from "../shared/settings-draft";
import { formatTokensShort } from "../shared/threshold";
import { KeyValueRows } from "./KeyValueRows";
import {
  draftErrorText,
  eventActionText,
  eventSourceText,
  holdsText,
  idleText,
  lastCompactionText,
  quotaText,
  reasonText,
} from "./diagnostics-text";
import { useUiText } from "./i18n";

type Theme = PluginSurfaceProps["theme"];

function FieldBlock({
  label,
  hint,
  error,
  children,
  theme,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  theme: Theme;
}) {
  return (
    <View style={{ gap: 8, paddingVertical: 16, paddingHorizontal: 16 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: Math.max(theme.fontSize?.base ?? 14, 12), fontWeight: "600" }}>
          {label}
        </Text>
        {hint ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: Math.max(theme.fontSize?.sm ?? 12, 11) }}>
            {hint}
          </Text>
        ) : null}
      </View>
      {children}
      {error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: Math.max(theme.fontSize?.sm ?? 12, 11) }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  const fetchStatus = useRpc(compactStatusRpc);
  const callTestQuota = useRpc(testQuotaRpc);
  const nextRefreshRef = useRef(false);
  const statusQuery = useQuery({
    queryKey: ["paseo-auto-compact", "status"],
    queryFn: () => {
      const refresh = nextRefreshRef.current;
      nextRefreshRef.current = false;
      return fetchStatus({ probeCommands: true, refresh });
    },
    staleTime: 15_000,
  });

  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [toggleFailed, setToggleFailed] = useState<string | null>(null);
  const [quotaTest, setQuotaTest] = useState<
    | { status: "idle" }
    | { status: "loading" }
    | { status: "done"; data: QuotaSnapshotData; error: string | null }
  >({ status: "idle" });

  const hydratedRevision = useRef<string | null>(null);
  const preserveDraftsOnNextRevision = useRef(false);

  useEffect(() => {
    if (settings.status === "ready" && hydratedRevision.current !== settings.revision) {
      hydratedRevision.current = settings.revision;
      if (preserveDraftsOnNextRevision.current) {
        preserveDraftsOnNextRevision.current = false;
        return;
      }
      setDraft(draftFromSettings(settings.values));
      setSaveFeedback(null);
    }
  }, [settings]);

  if (settings.status === "loading") {
    return (
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsRow label={t("settingsLoading")} />
        </SettingsCard>
      </SettingsSection>
    );
  }

  if (settings.status === "invalid" || settings.status === "error") {
    return (
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsRow label={t("settingsLoadFailed")} error={settings.error} />
          <SettingsAction
            label={t("resetDefaults")}
            actionLabel={t("reset")}
            disabled={settings.saving}
            error={settings.saveError ?? null}
            onPress={() => {
              void settings.reset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const values = settings.values;
  const current = draft ?? draftFromSettings(values);
  const validation = validateDraft(current, values);
  const dirty = !validation.ok || JSON.stringify(validation.value) !== JSON.stringify(values);
  const fieldError = (field: DraftField) => {
    const error = validation.errors[field];
    return error ? draftErrorText(t, error) : null;
  };
  const switchError = (field: string) =>
    toggleFailed === field ? (settings.saveError ?? t("settingsSwitchFailed")) : null;

  const patchDraft = (patch: Partial<SettingsDraft>) => {
    setSaveFeedback(null);
    setDraft({ ...current, ...patch });
  };

  const handleToggle = async (patch: Partial<AutoCompactSettings>) => {
    const field = Object.keys(patch)[0] ?? "enabled";
    setToggleFailed(null);
    setSaveFeedback(null);
    preserveDraftsOnNextRevision.current = true;
    const ok = await settings.save({ ...values, ...patch }, settings.revision);
    if (!ok) {
      preserveDraftsOnNextRevision.current = false;
      setToggleFailed(field);
    } else {
      void statusQuery.refetch();
    }
  };

  const handleSave = async () => {
    setToggleFailed(null);
    setSaveFeedback(null);
    if (!validation.ok) return;
    const ok = await settings.save(validation.value, settings.revision);
    if (ok) {
      setSaveFeedback(t("saved"));
      setDraft(draftFromSettings(validation.value));
      void statusQuery.refetch();
    }
  };

  const handleReset = async () => {
    setToggleFailed(null);
    setSaveFeedback(null);
    const prevHydrated = hydratedRevision.current;
    preserveDraftsOnNextRevision.current = false;
    hydratedRevision.current = null;
    const ok = await settings.reset();
    if (ok) {
      void statusQuery.refetch();
    } else {
      hydratedRevision.current = prevHydrated;
    }
  };

  const runQuotaTest = async () => {
    setQuotaTest({ status: "loading" });
    try {
      const data = await callTestQuota({ command: current.quotaCommand.trim() });
      setQuotaTest({ status: "done", data, error: null });
    } catch (error) {
      setQuotaTest({
        status: "done",
        data: { ok: false, command: current.quotaCommand, checkedAt: Date.now(), error: error instanceof Error ? error.message : String(error), exhausted: [], overPace: [], statuses: {} },
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const mutedStyle = {
    color: theme.colors.foregroundMuted,
    fontSize: Math.max(theme.fontSize?.sm ?? 12, 11),
    fontVariant: ["tabular-nums"] as ("tabular-nums")[],
  };
  const textStyle = {
    color: theme.colors.foreground,
    fontSize: Math.max(theme.fontSize?.base ?? 14, 11),
    fontVariant: ["tabular-nums"] as ("tabular-nums")[],
  };
  const key = (name: string) => `${name}-${settings.revision}`;
  const saveError = !validation.ok
    ? draftErrorText(t, validation.firstError)
    : (settings.saveError ?? null);

  const saveAction = (
    <SettingsAction
      label={saveFeedback ?? (dirty ? t("unsaved") : t("saved"))}
      error={saveError}
      actionLabel={settings.saving ? t("saving") : t("saveChanges")}
      disabled={!dirty || settings.saving || !validation.ok}
      onPress={() => {
        void handleSave();
      }}
    />
  );

  const statusErrorMessage =
    statusQuery.error instanceof Error
      ? statusQuery.error.message
      : statusQuery.error
        ? String(statusQuery.error)
        : null;
  const now = Date.now();
  const quotaStatus = quotaText(
    t,
    statusQuery.data?.quota ?? null,
    current.quotaCommand.trim() !== "",
  );
  const previewRows = validation.ok
    ? previewTtlRules({
        ttlMinutes: validation.value.ttlMinutes,
        marginMinutes: validation.value.marginMinutes,
        minIdleMinutes: validation.value.minIdleMinutes,
        maxIdleMinutes: validation.value.maxIdleMinutes,
      })
    : [];

  return (
    <View>
      <SettingsSection title={t("sectionSave")}>
        <SettingsCard>
          {saveAction}
          <SettingsAction
            label={t("resetDefaults")}
            actionLabel={t("reset")}
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionGeneral")} info={t("settingsSwitchNote")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("enableAutoCompact")}
            hint={t("enableAutoCompactHint")}
            value={values.enabled}
            disabled={settings.saving}
            error={switchError("enabled")}
            onValueChange={(enabled) => {
              void handleToggle({ enabled });
            }}
          />
          <SettingsSwitch
            label={t("dryRun")}
            hint={t("dryRunHint")}
            value={values.dryRun}
            disabled={settings.saving}
            error={switchError("dryRun")}
            onValueChange={(dryRun) => {
              void handleToggle({ dryRun });
            }}
          />
          <SettingsSwitch
            label={t("showNotice")}
            hint={t("showNoticeHint")}
            value={values.showTimelineNotice}
            disabled={settings.saving}
            error={switchError("showTimelineNotice")}
            onValueChange={(showTimelineNotice) => {
              void handleToggle({ showTimelineNotice });
            }}
          />
          <SettingsSwitch
            label={t("showCompactMessage")}
            hint={t("showCompactMessageHint")}
            value={values.showCompactMessage}
            disabled={settings.saving}
            error={switchError("showCompactMessage")}
            onValueChange={(showCompactMessage) => {
              void handleToggle({ showCompactMessage });
            }}
          />
          <SettingsSwitch
            label={t("requireCacheHit")}
            hint={t("requireCacheHitHint")}
            value={values.requireCacheHit}
            disabled={settings.saving}
            error={switchError("requireCacheHit")}
            onValueChange={(requireCacheHit) => {
              void handleToggle({ requireCacheHit });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t("sectionThresholds")}
        info={t("settingsThresholdsInfo")}
      >
        <SettingsCard>
          <SettingsInput
            key={key("cap")}
            label={t("maxCap")}
            hint={t("maxCapHint")}
            error={fieldError("maxThresholdCap")}
            initialValue={current.maxThresholdCap}
            placeholder="250k"
            onChangeText={(maxThresholdCap) => patchDraft({ maxThresholdCap })}
          />
          <SettingsInput
            key={key("pct")}
            label={t("windowPercent")}
            hint={t("windowPercentHint")}
            error={fieldError("windowPercent")}
            initialValue={current.windowPercent}
            placeholder="70"
            onChangeText={(windowPercent) => patchDraft({ windowPercent })}
          />
          <SettingsInput
            key={key("fallback")}
            label={t("fallback")}
            hint={t("fallbackHint")}
            error={fieldError("defaultThreshold")}
            initialValue={current.defaultThreshold}
            placeholder="150k"
            onChangeText={(defaultThreshold) => patchDraft({ defaultThreshold })}
          />
          <SettingsInput
            key={key("cooldown")}
            label={t("cooldown")}
            hint={t("cooldownHint")}
            error={fieldError("cooldownMinutes")}
            initialValue={current.cooldownMinutes}
            placeholder="15"
            onChangeText={(cooldownMinutes) => patchDraft({ cooldownMinutes })}
          />
          <SettingsInput
            key={key("retry")}
            label={t("retryDelta")}
            hint={t("retryDeltaHint")}
            error={fieldError("retryDeltaTokens")}
            initialValue={current.retryDeltaTokens}
            placeholder="30k"
            onChangeText={(retryDeltaTokens) => patchDraft({ retryDeltaTokens })}
          />
          <SettingsInput
            key={key("instructions")}
            label={t("instructions")}
            hint={t("instructionsHint")}
            initialValue={current.compactInstructions}
            placeholder={t("instructionsPlaceholder")}
            onChangeText={(compactInstructions) => patchDraft({ compactInstructions })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionOverrides")}>
        <SettingsCard>
          <FieldBlock
            label={t("modelLimits")}
            hint={t("modelLimitsHint")}
            error={fieldError("modelLimits")}
            theme={theme}
          >
            <KeyValueRows
              rows={current.modelLimits}
              onChange={(modelLimits) => patchDraft({ modelLimits })}
              keyPlaceholder="opus"
              valuePlaceholder="250k"
              addLabel={t("addRule")}
              removeLabel={t("remove")}
              keyLabel={t("ruleLabelModel")}
              valueLabel={t("ruleLabelTokens")}
              keyA11yLabel={t("a11yModelRuleKey")}
              valueA11yLabel={t("a11yModelRuleValue")}
              theme={theme}
            />
          </FieldBlock>
          <FieldBlock
            label={t("providerLimits")}
            hint={t("providerLimitsHint")}
            error={fieldError("providerLimits")}
            theme={theme}
          >
            <KeyValueRows
              rows={current.providerLimits}
              onChange={(providerLimits) => patchDraft({ providerLimits })}
              keyPlaceholder="claude"
              valuePlaceholder="367k"
              addLabel={t("addRule")}
              removeLabel={t("remove")}
              keyLabel={t("ruleLabelProvider")}
              valueLabel={t("ruleLabelTokens")}
              keyA11yLabel={t("a11yProviderRuleKey")}
              valueA11yLabel={t("a11yProviderRuleValue")}
              theme={theme}
            />
          </FieldBlock>
          <SettingsInput
            key={key("excluded")}
            label={t("excludedProviders")}
            hint={t("excludedProvidersHint")}
            initialValue={current.excludedProviders}
            placeholder="codex"
            onChangeText={(excludedProviders) => patchDraft({ excludedProviders })}
          />
          <SettingsInput
            key={key("forced")}
            label={t("forcedProviders")}
            hint={t("forcedProvidersHint")}
            initialValue={current.forceCompactProviders}
            onChangeText={(forceCompactProviders) => patchDraft({ forceCompactProviders })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t("sectionIdle")}
        info={t("settingsIdleInfo")}
      >
        <SettingsCard>
          <FieldBlock
            label={t("ttlRules")}
            hint={t("ttlRulesHint")}
            error={fieldError("ttlMinutes")}
            theme={theme}
          >
            <KeyValueRows
              rows={current.ttlMinutes}
              onChange={(ttlMinutes) => patchDraft({ ttlMinutes })}
              keyPlaceholder={t("keyPlaceholder")}
              valuePlaceholder={t("valuePlaceholder")}
              addLabel={t("addRule")}
              removeLabel={t("remove")}
              keyLabel={t("ruleLabelTtlKey")}
              valueLabel={t("ruleLabelMinutes")}
              keyA11yLabel={t("a11yTtlRuleKey")}
              valueA11yLabel={t("a11yTtlRuleValue")}
              theme={theme}
            />
          </FieldBlock>
            {previewRows.length > 0 ? (
            <FieldBlock label={t("ttlPreview")} theme={theme}>
              <View style={{ gap: 10 }}>
                {previewRows.map((row) => (
                  <View key={row.key} style={{ gap: 2 }}>
                    <Text style={{ ...textStyle, fontSize: mutedStyle.fontSize, fontWeight: "600" }}>
                      {row.key}
                    </Text>
                    <Text style={mutedStyle}>
                      {t("previewFires", {
                        trigger: row.triggerMinutes,
                        ttl: row.ttlMinutes,
                        margin: validation.ok ? validation.value.marginMinutes : 0,
                        minIdle: validation.ok ? validation.value.minIdleMinutes : 0,
                        maxIdle: row.staleAfterMinutes,
                      })}
                    </Text>
                    {row.warning ? (
                      <Text style={{ ...mutedStyle, color: theme.colors.statusWarning }}>
                        {row.warning === "stale-before-trigger"
                          ? t("staleBeforeTrigger")
                          : row.warning === "ttl-below-margin"
                            ? t("ttlBelowMargin")
                            : t("minIdleAboveTtl")}
                      </Text>
                    ) : null}
                  </View>
                ))}
              </View>
            </FieldBlock>
          ) : null}
          <SettingsInput
            key={key("minContext")}
            label={t("minContext")}
            hint={t("minContextHint")}
            error={fieldError("minContextTokens")}
            initialValue={current.minContextTokens}
            placeholder="100k"
            onChangeText={(minContextTokens) => patchDraft({ minContextTokens })}
          />
          <SettingsInput
            key={key("margin")}
            label={t("margin")}
            hint={t("marginHint")}
            error={fieldError("marginMinutes")}
            initialValue={current.marginMinutes}
            placeholder="10"
            onChangeText={(marginMinutes) => patchDraft({ marginMinutes })}
          />
          <SettingsInput
            key={key("minIdle")}
            label={t("minIdle")}
            hint={t("minIdleHint")}
            error={fieldError("minIdleMinutes")}
            initialValue={current.minIdleMinutes}
            placeholder="10"
            onChangeText={(minIdleMinutes) => patchDraft({ minIdleMinutes })}
          />
          <SettingsInput
            key={key("maxIdle")}
            label={t("maxIdle")}
            hint={t("maxIdleHint")}
            error={fieldError("maxIdleMinutes")}
            initialValue={current.maxIdleMinutes}
            placeholder="180"
            onChangeText={(maxIdleMinutes) => patchDraft({ maxIdleMinutes })}
          />
          <SettingsInput
            key={key("idleCooldown")}
            label={t("idleCooldown")}
            hint={t("idleCooldownHint")}
            error={fieldError("idleCooldownMinutes")}
            initialValue={current.idleCooldownMinutes}
            placeholder="60"
            onChangeText={(idleCooldownMinutes) => patchDraft({ idleCooldownMinutes })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionArchive")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("archiveSubagents")}
            hint={t("archiveSubagentsHint")}
            value={values.archiveSubagents}
            disabled={settings.saving}
            error={switchError("archiveSubagents")}
            onValueChange={(archiveSubagents) => {
              void handleToggle({ archiveSubagents });
            }}
          />
          <SettingsInput
            key={key("archiveAfter")}
            label={t("archiveAfter")}
            hint={t("archiveAfterHint")}
            error={fieldError("archiveAfterMinutes")}
            initialValue={current.archiveAfterMinutes}
            placeholder="1440"
            onChangeText={(archiveAfterMinutes) => patchDraft({ archiveAfterMinutes })}
          />
          <SettingsInput
            key={key("quota")}
            label={t("quotaCommand")}
            hint={t("quotaCommandHint")}
            initialValue={current.quotaCommand}
            placeholder="my-quota-check --json"
            onChangeText={(quotaCommand) => patchDraft({ quotaCommand })}
          />
          <SettingsAction
            label={t("testQuotaHint")}
            actionLabel={quotaTest.status === "loading" ? t("testing") : t("testQuota")}
            disabled={quotaTest.status === "loading"}
            error={
              quotaTest.status === "done" && (!quotaTest.data.ok || quotaTest.error)
                ? quotaTest.data.error ?? quotaTest.error
                : null
            }
            onPress={() => {
              void runQuotaTest();
            }}
          />
          {quotaTest.status === "done" && quotaTest.data.ok ? (
            <SettingsRow
              label={t("quotaTestOk")}
              hint={`${quotaTest.data.command} · ${new Date(quotaTest.data.checkedAt).toLocaleTimeString()} · ${t("quotaTestSummary", {
                exhausted: quotaTest.data.exhausted.join(", ") || "—",
                overPace: quotaTest.data.overPace.join(", ") || "—",
              })}`}
            />
          ) : null}
          <SettingsSwitch
            label={t("quotaFailClosed")}
            hint={t("quotaFailClosedHint")}
            value={values.quotaFailClosed === true}
            disabled={settings.saving}
            error={switchError("quotaFailClosed")}
            onValueChange={(quotaFailClosed) => {
              void handleToggle({ quotaFailClosed });
            }}
          />
          <SettingsSwitch
            label={t("quotaBlockOverPace")}
            hint={t("quotaBlockOverPaceHint")}
            value={values.quotaBlockOverPace === true}
            disabled={settings.saving}
            error={switchError("quotaBlockOverPace")}
            onValueChange={(quotaBlockOverPace) => {
              void handleToggle({ quotaBlockOverPace });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionInterface")} info={t("interfaceHint")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("showPill")}
            hint={t("showPillHint")}
            value={values.showPill !== false}
            disabled={settings.saving}
            error={switchError("showPill")}
            onValueChange={(showPill) => {
              void handleToggle({ showPill });
            }}
          />
          <SettingsSwitch
            label={t("showChatFooter")}
            hint={t("showChatFooterHint")}
            value={values.showChatFooter !== false}
            disabled={settings.saving}
            error={switchError("showChatFooter")}
            onValueChange={(showChatFooter) => {
              void handleToggle({ showChatFooter });
            }}
          />
          <SettingsSwitch
            label={t("showSidebarItem")}
            hint={t("showSidebarItemHint")}
            value={values.showSidebarItem !== false}
            disabled={settings.saving}
            error={switchError("showSidebarItem")}
            onValueChange={(showSidebarItem) => {
              void handleToggle({ showSidebarItem });
            }}
          />
          <SettingsSwitch
            label={t("showWorkspaceBadge")}
            hint={t("showWorkspaceBadgeHint")}
            value={values.showWorkspaceBadge !== false}
            disabled={settings.saving}
            error={switchError("showWorkspaceBadge")}
            onValueChange={(showWorkspaceBadge) => {
              void handleToggle({ showWorkspaceBadge });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionLive")}>
        <SettingsCard>
          <SettingsAction
            label={t("quotaStatus")}
            hint={`${quotaStatus.label}${quotaStatus.detail ? ` · ${quotaStatus.detail}` : ""}`}
            actionLabel={statusQuery.isFetching ? t("checking") : t("refresh")}
            disabled={statusQuery.isFetching}
            onPress={() => {
              nextRefreshRef.current = true;
              void statusQuery.refetch();
            }}
          />
          {statusQuery.isLoading ? (
            <SettingsRow label={t("settingsLiveChecking")} />
          ) : statusQuery.isError ? (
            <SettingsRow
              label={t("settingsCouldntCheck")}
              error={statusErrorMessage ?? t("settingsRequestFailed")}
            />
          ) : statusQuery.data?.agents.length ? (
            statusQuery.data.agents.map((agent) => {
              const used =
                agent.usedTokens !== null
                  ? formatTokensShort(agent.usedTokens)
                  : t("notReported");
              const limit =
                agent.threshold !== null ? formatTokensShort(agent.threshold) : t("offLabel");
              const compactText =
                agent.compactMode === "command"
                  ? t("compactReady")
                  : agent.compactMode === "forced"
                    ? t("compactForced")
                    : agent.commandError
                      ? t("compactNoWithError", { error: agent.commandError })
                      : t("compactNotAdvertised");
              const idle = idleText(t, agent.idle, now);
              const last = lastCompactionText(t, agent.lastCompaction, now);
              return (
                <View
                  key={agent.id}
                  style={{
                    gap: 4,
                    paddingVertical: 16,
                    paddingHorizontal: 16,
                  }}
                >
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <Text style={{ ...textStyle, fontWeight: "600", flexShrink: 1 }}>
                      {agent.title || agent.id.slice(0, 8)}
                    </Text>
                    <Text style={mutedStyle}>{compactText}</Text>
                  </View>
                  <Text style={mutedStyle}>
                    {agent.provider}
                    {agent.model ? `/${agent.model}` : ""} · {t("usedLabel")}: {used} / {limit}
                  </Text>
                  <Text style={{ ...textStyle, fontSize: mutedStyle.fontSize }}>{idle.label}</Text>
                  {idle.detail ? <Text style={mutedStyle}>{idle.detail}</Text> : null}
                  {agent.holds.length > 0 ? (
                    <Text style={{ ...mutedStyle, color: theme.colors.statusWarning }}>
                      {t("holds")}: {holdsText(t, agent.holds)}
                    </Text>
                  ) : null}
                  {agent.lastCompaction?.at != null ? (
                    <Text style={mutedStyle}>
                      {t("lastCompact")}: {last.label}
                      {last.detail ? ` · ${last.detail}` : ""}
                    </Text>
                  ) : null}
                </View>
              );
            })
          ) : (
            <SettingsRow label={t("noActiveAgents")} />
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("sectionHolds")}>
        <SettingsCard>
          <SettingsRow
            label={t("holdProviders")}
            hint={(statusQuery.data?.holdProviders ?? []).join(", ") || "metadata"}
          />
          <SettingsRow
            label={t("quotaStatus")}
            hint={[quotaStatus.label, quotaStatus.detail].filter(Boolean).join(" · ")}
          />
          {statusQuery.data?.agents.some((agent) => agent.holds.length > 0) ? (
            statusQuery.data.agents
              .filter((agent) => agent.holds.length > 0)
              .map((agent) => (
                <SettingsRow
                  key={`hold-${agent.id}`}
                  label={agent.title || agent.id.slice(0, 8)}
                  hint={holdsText(t, agent.holds)}
                />
              ))
          ) : (
            <SettingsRow label={t("noHolds")} />
          )}
          {statusQuery.data?.agents
            .filter((agent) => agent.idle && agent.idle.decision.kind === "skip")
            .slice(0, 8)
            .map((agent) => (
              <SettingsRow
                key={`skip-${agent.id}`}
                label={agent.title || agent.id.slice(0, 8)}
                hint={reasonText(t, agent.idle?.decision.reason)}
              />
            ))}
        </SettingsCard>
      </SettingsSection>

      {statusQuery.data?.recentEvents.length ? (
        <SettingsSection title={t("sectionActivity")}>
          <SettingsCard>
            {statusQuery.data.recentEvents.slice(0, 15).map((ev, idx) => (
              <SettingsRow
                key={`${ev.at}-${ev.agentId}-${idx}`}
                label={`${eventActionText(t, ev.action).toUpperCase()} · ${ev.agentTitle || ev.agentId.slice(0, 8)}`}
                hint={`${ev.provider} · ${formatTokensShort(ev.usedTokens)}${ev.threshold ? " / " + formatTokensShort(ev.threshold) : ""} · ${ev.reason}${eventSourceText(t, ev.source) ? ` · ${eventSourceText(t, ev.source)}` : ""}`}
              />
            ))}
          </SettingsCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("sectionApply")}>
        <SettingsCard>
          {saveAction}
          <SettingsAction
            label={t("resetDefaults")}
            actionLabel={t("reset")}
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
