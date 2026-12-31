import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { compactStatusRpc } from "../shared/rpc";
import { autoCompactSettings, type AutoCompactSettings } from "../shared/settings";
import { formatLimitMap, formatTokensExact, formatTokensShort, parseLimitMap, parseTokenInput } from "../shared/threshold";

function formatMap(map: Record<string, number>): string {
  return formatLimitMap(map);
}

function parseList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(autoCompactSettings);
  const fetchStatus = useRpc(compactStatusRpc);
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

  const capRef = useRef<SettingsInputHandle>(null);
  const pctRef = useRef<SettingsInputHandle>(null);
  const fallbackRef = useRef<SettingsInputHandle>(null);
  const cooldownRef = useRef<SettingsInputHandle>(null);
  const retryDeltaRef = useRef<SettingsInputHandle>(null);
  const modelLimitsRef = useRef<SettingsInputHandle>(null);
  const providerLimitsRef = useRef<SettingsInputHandle>(null);
  const excludedRef = useRef<SettingsInputHandle>(null);
  const forcedRef = useRef<SettingsInputHandle>(null);
  const instructionsRef = useRef<SettingsInputHandle>(null);

  const [draftCap, setDraftCap] = useState("");
  const [draftPct, setDraftPct] = useState("");
  const [draftFallback, setDraftFallback] = useState("");
  const [draftCooldown, setDraftCooldown] = useState("");
  const [draftRetryDelta, setDraftRetryDelta] = useState("");
  const [draftModelLimits, setDraftModelLimits] = useState("");
  const [draftProviderLimits, setDraftProviderLimits] = useState("");
  const [draftExcluded, setDraftExcluded] = useState("");
  const [draftForced, setDraftForced] = useState("");
  const [draftInstructions, setDraftInstructions] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [toggleFailed, setToggleFailed] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const hydratedRevision = useRef<string | null>(null);
  const preserveDraftsOnNextRevision = useRef(false);

  const syncDraftsFrom = (v: AutoCompactSettings) => {
    const cap = formatTokensExact(v.maxThresholdCap);
    const pct = String(v.windowPercent);
    const fallback = formatTokensExact(v.defaultThreshold);
    const cooldown = String(v.cooldownMinutes);
    const retry = v.retryDeltaTokens === 0 ? "0" : formatTokensExact(v.retryDeltaTokens);
    const models = formatMap(v.modelLimits);
    const providers = formatMap(v.providerLimits);
    const excluded = v.excludedProviders.join(", ");
    const forced = v.forceCompactProviders.join(", ");
    const instructions = v.compactInstructions;

    setDraftCap(cap);
    setDraftPct(pct);
    setDraftFallback(fallback);
    setDraftCooldown(cooldown);
    setDraftRetryDelta(retry);
    setDraftModelLimits(models);
    setDraftProviderLimits(providers);
    setDraftExcluded(excluded);
    setDraftForced(forced);
    setDraftInstructions(instructions);

    capRef.current?.replaceText(cap);
    pctRef.current?.replaceText(pct);
    fallbackRef.current?.replaceText(fallback);
    cooldownRef.current?.replaceText(cooldown);
    retryDeltaRef.current?.replaceText(retry);
    modelLimitsRef.current?.replaceText(models);
    providerLimitsRef.current?.replaceText(providers);
    excludedRef.current?.replaceText(excluded);
    forcedRef.current?.replaceText(forced);
    instructionsRef.current?.replaceText(instructions);
  };

  useEffect(() => {
    if (settings.status === "ready" && hydratedRevision.current !== settings.revision) {
      hydratedRevision.current = settings.revision;
      if (preserveDraftsOnNextRevision.current) {
        preserveDraftsOnNextRevision.current = false;
        return;
      }
      syncDraftsFrom(settings.values);
    }
  }, [settings]);

  if (settings.status === "loading") {
    return (
      <SettingsSection title="Auto Compact">
        <SettingsCard>
          <SettingsRow label="Loading settings…" />
        </SettingsCard>
      </SettingsSection>
    );
  }

  if (settings.status === "invalid" || settings.status === "error") {
    return (
      <SettingsSection title="Auto Compact">
        <SettingsCard>
          <SettingsRow label="Couldn't load settings" error={settings.error} />
          <SettingsAction
            label="Reset to defaults"
            actionLabel="Reset"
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

  const handleToggle = async (patch: Partial<AutoCompactSettings>) => {
    setToggleFailed(false);
    setValidationError(null);
    setSaveFeedback(null);
    preserveDraftsOnNextRevision.current = true;
    const ok = await settings.save({ ...values, ...patch }, settings.revision);
    if (!ok) {
      preserveDraftsOnNextRevision.current = false;
      setToggleFailed(true);
    }
  };

  const handleSaveRules = async () => {
    setToggleFailed(false);
    setValidationError(null);
    setSaveFeedback(null);

    const cap = parseTokenInput(draftCap);
    if (!cap || cap < 10_000 || cap > 10_000_000) {
      setValidationError("Max threshold cap must be between 10k and 10M (e.g. 250k).");
      return;
    }

    const pctRaw = draftPct.trim();
    const pct = /^\d+$/.test(pctRaw) ? Number(pctRaw) : NaN;
    if (!Number.isInteger(pct) || pct < 10 || pct > 95) {
      setValidationError("Window percentage must be an integer between 10 and 95.");
      return;
    }

    const fallback = parseTokenInput(draftFallback);
    if (!fallback || fallback < 10_000 || fallback > 10_000_000) {
      setValidationError("Fallback threshold must be between 10k and 10M (e.g. 150k).");
      return;
    }

    const cooldownRaw = draftCooldown.trim();
    const cooldown = /^\d+$/.test(cooldownRaw) ? Number(cooldownRaw) : NaN;
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 10_000) {
      setValidationError("Cooldown minutes must be a whole number from 0 to 10,000.");
      return;
    }

    const retryDelta = draftRetryDelta.trim() === "0" ? 0 : parseTokenInput(draftRetryDelta);
    if (retryDelta === null || retryDelta < 0 || retryDelta > 5_000_000) {
      setValidationError("Retry growth delta must be 0 or a token count like 30k.");
      return;
    }

    const parsedModels = parseLimitMap(draftModelLimits);
    if (!parsedModels.ok) {
      setValidationError(parsedModels.error);
      return;
    }

    const parsedProviders = parseLimitMap(draftProviderLimits);
    if (!parsedProviders.ok) {
      setValidationError(parsedProviders.error);
      return;
    }

    const ok = await settings.save(
      {
        ...values,
        maxThresholdCap: cap,
        windowPercent: pct,
        defaultThreshold: fallback,
        cooldownMinutes: cooldown,
        retryDeltaTokens: retryDelta,
        modelLimits: parsedModels.value,
        providerLimits: parsedProviders.value,
        excludedProviders: parseList(draftExcluded),
        forceCompactProviders: parseList(draftForced),
        compactInstructions: draftInstructions.trim(),
      },
      settings.revision,
    );

    if (ok) {
      setSaveFeedback("Saved.");
      void statusQuery.refetch();
    }
  };

  const handleReset = async () => {
    setToggleFailed(false);
    setValidationError(null);
    setSaveFeedback(null);
    const prevHydratedRevision = hydratedRevision.current;
    preserveDraftsOnNextRevision.current = false;
    hydratedRevision.current = null;
    const ok = await settings.reset();
    if (ok) {
      void statusQuery.refetch();
    } else {
      hydratedRevision.current = prevHydratedRevision;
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

  const statusErrorMessage =
    statusQuery.error instanceof Error
      ? statusQuery.error.message
      : statusQuery.error
        ? String(statusQuery.error)
        : null;

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="General">
        <SettingsCard>
          <SettingsSwitch
            label="Enable auto-compact"
            hint="Quietly sends /compact when an idle turn finishes above its limit."
            value={values.enabled}
            disabled={settings.saving}
            error={toggleFailed ? (settings.saveError ?? "Couldn't save switch change.") : null}
            onValueChange={(enabled) => {
              void handleToggle({ enabled });
            }}
          />
          <SettingsSwitch
            label="Show compact notice in timeline"
            hint="Shows one combined notice with tokens and limit when auto-compaction runs."
            value={values.showTimelineNotice}
            disabled={settings.saving}
            onValueChange={(showTimelineNotice) => {
              void handleToggle({ showTimelineNotice });
            }}
          />
          <SettingsSwitch
            label="Show /compact message in chat"
            hint="Off by default. Turn on to show /compact command rows in the timeline. While off, a typed /compact shows as a Manual /compact line."
            value={values.showCompactMessage}
            disabled={settings.saving}
            onValueChange={(showCompactMessage) => {
              void handleToggle({ showCompactMessage });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Thresholds & Guards"
        info="Order used: chat override → thread label → model rule → provider rule → percentage of model limit (capped) → fallback."
      >
        <SettingsCard>
          <SettingsInput
            ref={capRef}
            label="Max token cap"
            hint="Caps percentage limits so huge models still compact early (e.g. 250k)."
            initialValue={draftCap}
            placeholder="250k"
            onChangeText={setDraftCap}
          />
          <SettingsInput
            ref={pctRef}
            label="Window percentage"
            hint="Percent of a model's max context window to compact at (10–95)."
            initialValue={draftPct}
            placeholder="70"
            onChangeText={setDraftPct}
          />
          <SettingsInput
            ref={fallbackRef}
            label="Unknown-window fallback"
            hint="Used when a provider doesn't report its max context window size."
            initialValue={draftFallback}
            placeholder="150k"
            onChangeText={setDraftFallback}
          />
          <SettingsInput
            ref={cooldownRef}
            label="Cooldown (minutes)"
            hint="Wait this many minutes before compacting the same chat again."
            initialValue={draftCooldown}
            placeholder="15"
            onChangeText={setDraftCooldown}
          />
          <SettingsInput
            ref={retryDeltaRef}
            label="No-shrink retry growth"
            hint="If context stays high after /compact, wait for this much growth (e.g. 30k)."
            initialValue={draftRetryDelta}
            placeholder="30k"
            onChangeText={setDraftRetryDelta}
          />
          <SettingsInput
            ref={instructionsRef}
            label="Optional /compact focus"
            hint="Extra instructions added after /compact. Leave blank for plain /compact."
            initialValue={draftInstructions}
            placeholder="Preserve key decisions, active files, and open tasks"
            onChangeText={setDraftInstructions}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Provider & Model Overrides">
        <SettingsCard>
          <SettingsInput
            ref={modelLimitsRef}
            label="Model limits"
            hint="Comma-separated substring=tokens (e.g. opus=250k, deepseek=90k)."
            initialValue={draftModelLimits}
            placeholder="opus=250k, deepseek=90k"
            onChangeText={setDraftModelLimits}
          />
          <SettingsInput
            ref={providerLimitsRef}
            label="Provider limits"
            hint="Comma-separated provider=tokens (e.g. claude=200k)."
            initialValue={draftProviderLimits}
            placeholder="claude=200k"
            onChangeText={setDraftProviderLimits}
          />
          <SettingsInput
            ref={excludedRef}
            label="Excluded providers"
            hint="Comma-separated provider IDs to never compact."
            initialValue={draftExcluded}
            placeholder="codex"
            onChangeText={setDraftExcluded}
          />
          <SettingsInput
            ref={forcedRef}
            label="Force /compact providers"
            hint="Try /compact even if the provider doesn't list it."
            initialValue={draftForced}
            placeholder=""
            onChangeText={setDraftForced}
          />
          <SettingsAction
            label={saveFeedback ?? "Apply limit and override changes"}
            error={validationError ?? settings.saveError ?? null}
            actionLabel={settings.saving ? "Saving…" : "Save"}
            disabled={settings.saving}
            onPress={() => {
              void handleSaveRules();
            }}
          />
          <SettingsAction
            label="Restore default settings"
            actionLabel="Reset"
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Live Agent Compatibility">
        <SettingsCard>
          <SettingsAction
            label="Check active chats for /compact support and limits"
            actionLabel={statusQuery.isFetching ? "Checking…" : "Refresh"}
            disabled={statusQuery.isFetching}
            onPress={() => {
              nextRefreshRef.current = true;
              void statusQuery.refetch();
            }}
          />
          {statusQuery.isLoading ? (
            <SettingsRow label="Checking active chats…" />
          ) : statusQuery.isError ? (
            <SettingsRow label="Couldn't check active chats" error={statusErrorMessage ?? "Request failed"} />
          ) : statusQuery.data?.agents.length ? (
            statusQuery.data.agents.map((agent) => {
              const used = agent.usedTokens !== null ? formatTokensShort(agent.usedTokens) : "not reported";
              const max = agent.maxTokens !== null ? formatTokensShort(agent.maxTokens) : "unknown";
              const limit = agent.threshold !== null ? formatTokensShort(agent.threshold) : "off";
              const compactText =
                agent.compactMode === "command"
                  ? "/compact ready"
                  : agent.compactMode === "forced"
                    ? "/compact forced"
                    : agent.commandError
                      ? `no /compact (${agent.commandError})`
                      : "no /compact advertised";
              return (
                <SettingsRow
                  key={agent.id}
                  label={agent.title || agent.id.slice(0, 8)}
                  hint={`${agent.provider}${agent.model ? "/" + agent.model : ""} · ${compactText}`}
                >
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={textStyle}>
                      {used} / {limit}
                    </Text>
                    <Text style={mutedStyle}>
                      max {max} ({agent.thresholdSource})
                    </Text>
                  </View>
                </SettingsRow>
              );
            })
          ) : (
            <SettingsRow label="No active chats found. Open a chat to check /compact support and limits." />
          )}
        </SettingsCard>
      </SettingsSection>

      {statusQuery.data?.recentEvents.length ? (
        <SettingsSection title="Recent Activity">
          <SettingsCard>
            {statusQuery.data.recentEvents.slice(0, 8).map((ev, idx) => (
              <SettingsRow
                key={`${ev.at}-${ev.agentId}-${idx}`}
                label={`${ev.action.toUpperCase()} · ${ev.agentTitle || ev.agentId.slice(0, 8)}`}
                hint={`${ev.provider} · ${formatTokensShort(ev.usedTokens)}${ev.threshold ? " / " + formatTokensShort(ev.threshold) : ""} · ${ev.reason}`}
              />
            ))}
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </View>
  );
}
