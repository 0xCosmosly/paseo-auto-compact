import {
  useRpc,
  useSettings,
  type PluginAgentPanelProps,
  type PluginChatFooterItemProps,
  type PluginScreenProps,
  type PluginSidebarItemProps,
  type PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import {
  Icon,
  ScrollView,
  SidebarRow,
  WorkspaceRowBadge,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { compactStatusRpc } from "../shared/rpc";
import { autoCompactSettings } from "../shared/settings";
import { formatTokensShort } from "../shared/threshold";
import {
  actionableText,
  agentStatusText,
  eventActionText,
  eventSourceText,
  holdsText,
  idleText,
  lastCompactionText,
  quotaStateText,
  quotaText,
} from "./diagnostics-text";
import {
  ActionButton,
  Card,
  CONTENT_MAX_WIDTH,
  fontBase,
  fontSmall,
  SectionTitle,
  SPACING,
  ToneDot,
  toneColor,
} from "./ui-kit";
import { useUiText } from "./i18n";

type Theme = PluginScreenProps["theme"];

function Muted({ children, theme }: { children: ReactNode; theme: Theme }) {
  return (
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>{children}</Text>
  );
}

function useCompactionStatus(agentId?: string, refreshKey = false) {
  const fetchStatus = useRpc(compactStatusRpc);
  return useQuery({
    queryKey: ["paseo-auto-compact", "view-status", agentId ?? "all", refreshKey],
    queryFn: () =>
      fetchStatus({
        ...(agentId ? { agentId } : {}),
        probeCommands: false,
        refresh: refreshKey,
      }),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}

function AgentCard({
  agent,
  now,
  theme,
  onOpenAgent,
}: {
  agent: NonNullable<ReturnType<typeof useCompactionStatus>["data"]>["agents"][number];
  now: number;
  theme: Theme;
  onOpenAgent?: (agentId: string) => void;
}) {
  const { t } = useUiText();
  const idle = idleText(t, agent.idle, now);
  const last = lastCompactionText(t, agent.lastCompaction, now);
  const used = agent.usedTokens !== null ? formatTokensShort(agent.usedTokens) : "—";
  const limit = agent.threshold !== null ? formatTokensShort(agent.threshold) : t("offLabel");
  return (
    <Card theme={theme} gap={SPACING.sm}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: fontBase(theme), fontWeight: "600" }}>
            {agent.title || agent.id.slice(0, 8)}
          </Text>
          <Muted theme={theme}>
            {agent.provider}
            {agent.model ? `/${agent.model}` : ""} · {agentStatusText(t, agent.status)} · {used} / {limit}
          </Muted>
        </View>
        {onOpenAgent ? (
          <ActionButton
            label={t("openAgent")}
            onPress={() => onOpenAgent(agent.id)}
            theme={theme}
          />
        ) : null}
      </View>
      <View style={{ gap: SPACING.xs }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <ToneDot color={toneColor(theme, idle.tone)} />
          <Text style={{ color: theme.colors.foreground, fontSize: fontSmall(theme), flex: 1 }}>
            {idle.label}
          </Text>
        </View>
        {idle.detail ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme), marginLeft: 13 }}>
            {idle.detail}
          </Text>
        ) : null}
        {agent.holds.length > 0 ? (
          <Text style={{ color: theme.colors.statusWarning, fontSize: fontSmall(theme) }}>
            {t("holds")}: {holdsText(t, agent.holds)}
          </Text>
        ) : null}
        {agent.lastCompaction?.at != null ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSmall(theme) }}>
            {t("lastCompact")}: {last.label}
            {last.detail ? ` · ${last.detail}` : ""}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

function AgentDetail({ agentId, theme }: { agentId: string; theme: Theme }) {
  const { t } = useUiText();
  const statusQuery = useCompactionStatus(agentId);
  const agent = statusQuery.data?.agents.find((entry) => entry.id === agentId) ?? null;
  const now = Date.now();
  if (statusQuery.isLoading) return <Muted theme={theme}>{t("checking")}</Muted>;
  if (statusQuery.isError) {
    return (
      <Text style={{ color: theme.colors.statusDanger, fontSize: fontSmall(theme) }}>
        {statusQuery.error instanceof Error
          ? statusQuery.error.message
          : t("settingsRequestFailed")}
      </Text>
    );
  }
  if (!agent) return <Muted theme={theme}>{t("noActiveAgents")}</Muted>;
  return <AgentCard agent={agent} now={now} theme={theme} />;
}

export function CompactionDashboard({ theme, params, navigation }: PluginScreenProps) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  const statusQuery = useCompactionStatus();
  const now = Date.now();
  const data = statusQuery.data;
  const agents = data?.agents ?? [];
  const pinnedAgentId = params.agentId ?? null;
  const sortedAgents = [...agents].sort((a, b) => {
    if (pinnedAgentId && a.id === pinnedAgentId) return -1;
    if (pinnedAgentId && b.id === pinnedAgentId) return 1;
    const aFire = a.idle?.decision.fireAt ? Date.parse(a.idle.decision.fireAt) : Number.MAX_SAFE_INTEGER;
    const bFire = b.idle?.decision.fireAt ? Date.parse(b.idle.decision.fireAt) : Number.MAX_SAFE_INTEGER;
    return aFire - bFire;
  });
  const quota = quotaText(t, data?.quota ?? null, (settings.status === "ready" ? settings.values.quotaCommand ?? "" : "x").trim() !== "");
  const enabled = settings.status === "ready" ? settings.values.enabled : true;
  const [pauseError, setPauseError] = useState<string | null>(null);
  const togglePause = async () => {
    if (settings.status !== "ready") return;
    setPauseError(null);
    const ok = await settings.save(
      { ...settings.values, enabled: !settings.values.enabled },
      settings.revision,
    );
    if (!ok) setPauseError(settings.saveError ?? t("settingsSwitchFailed"));
  };
  const heldAgents = agents.filter((agent) => agent.holds.length > 0);

  return (
    <ScrollView contentContainerStyle={{ padding: SPACING.lg }}>
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignSelf: "center", gap: SPACING.xl }}>
      <Muted theme={theme}>{t("dashboardSubtitle")}</Muted>

      <Card theme={theme}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ToneDot color={toneColor(theme, enabled ? "success" : "warning")} />
          <Text style={{ color: theme.colors.foreground, fontSize: fontBase(theme), fontWeight: "600", flex: 1 }}>
            {t("summary", { count: agents.length, enabled: enabled ? t("active").toLowerCase() : t("paused").toLowerCase() })}
          </Text>
        </View>
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: fontSmall(theme) }}>
            {t("quotaStatus")}: {quota.label}
          </Text>
          {quota.detail ? <Muted theme={theme}>{quota.detail}</Muted> : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACING.sm }}>
          <ActionButton
            label={enabled ? t("pauseAll") : t("resumeAll")}
            onPress={() => void togglePause()}
            disabled={settings.status !== "ready" || settings.saving}
            theme={theme}
            primary={!enabled}
          />
          <ActionButton
            label={statusQuery.isFetching ? t("checking") : t("refresh")}
            icon="RefreshCw"
            onPress={() => {
              void statusQuery.refetch();
            }}
            disabled={statusQuery.isFetching}
            theme={theme}
          />
        </View>
        {pauseError ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: fontSmall(theme) }}>
            {pauseError}
          </Text>
        ) : null}
        {statusQuery.isError ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: fontSmall(theme) }}>
            {statusQuery.error instanceof Error ? statusQuery.error.message : String(statusQuery.error)}
          </Text>
        ) : null}
      </Card>

      {pinnedAgentId ? (
        <View style={{ gap: SPACING.sm }}>
          <SectionTitle theme={theme}>{t("agentPanelTitle")}</SectionTitle>
          <AgentDetail agentId={pinnedAgentId} theme={theme} />
        </View>
      ) : null}

      <View style={{ gap: SPACING.sm }}>
        <SectionTitle theme={theme}>{t("sectionLive")}</SectionTitle>
        {sortedAgents.length === 0 ? (
          <Muted theme={theme}>{statusQuery.isLoading ? t("checking") : t("noActiveAgents")}</Muted>
        ) : (
          sortedAgents.map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              now={now}
              theme={theme}
              onOpenAgent={navigation ? (id) => navigation.openAgent({ agentId: id }) : undefined}
            />
          ))
        )}
      </View>

      <View style={{ gap: SPACING.sm }}>
        <SectionTitle theme={theme}>{t("sectionHolds")}</SectionTitle>
        <Card theme={theme}>
          <Text style={{ color: theme.colors.foreground, fontSize: fontSmall(theme) }}>
            {t("holdProviders")}: {(data?.holdProviders ?? ["metadata"]).join(", ")}
          </Text>
          <Text style={{ color: theme.colors.foreground, fontSize: fontSmall(theme) }}>
            {t("quotaStatus")}: {quota.label}
            {quota.detail ? ` · ${quota.detail}` : ""}
          </Text>
          {data?.quota?.ok && Object.keys(data.quota.statuses).length > 0 ? (
            <Muted theme={theme}>
              {Object.entries(data.quota.statuses)
                .map(([provider, status]) => `${provider}: ${quotaStateText(t, status)}`)
                .join(" · ")}
            </Muted>
          ) : null}
          {heldAgents.length === 0 ? (
            <Muted theme={theme}>{t("noHolds")}</Muted>
          ) : (
            heldAgents.map((agent) => (
              <Text
                key={`hold-${agent.id}`}
                style={{ color: theme.colors.statusWarning, fontSize: fontSmall(theme) }}
              >
                {agent.title || agent.id.slice(0, 8)} · {holdsText(t, agent.holds)}
              </Text>
            ))
          )}
        </Card>
      </View>

      <View style={{ gap: SPACING.sm }}>
        <SectionTitle theme={theme}>{t("sectionActivity")}</SectionTitle>
        <Card theme={theme} gap={SPACING.md}>
          {data?.recentEvents.length ? (
            data.recentEvents.slice(0, 20).map((ev, idx) => (
              <View key={`${ev.at}-${ev.agentId}-${idx}`} style={{ gap: 1 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: fontSmall(theme), fontWeight: "600" }}>
                  {eventActionText(t, ev.action).toUpperCase()} · {ev.agentTitle || ev.agentId.slice(0, 8)}
                </Text>
                <Muted theme={theme}>
                  {ev.provider}
                  {ev.model ? `/${ev.model}` : ""} · {formatTokensShort(ev.usedTokens)}
                  {ev.threshold ? ` / ${formatTokensShort(ev.threshold)}` : ""} · {ev.reason}
                  {eventSourceText(t, ev.source) ? ` · ${eventSourceText(t, ev.source)}` : ""}
                </Muted>
              </View>
            ))
          ) : (
            <Muted theme={theme}>{t("noRecentActivity")}</Muted>
          )}
        </Card>
      </View>
      </View>
    </ScrollView>
  );
}

export function CompactionAgentPanel({ theme, params, openScreen }: PluginAgentPanelProps) {
  const { t } = useUiText();
  return (
    <ScrollView contentContainerStyle={{ padding: SPACING.lg }}>
      <View style={{ width: "100%", maxWidth: CONTENT_MAX_WIDTH, alignSelf: "center", gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: theme.colors.foreground, fontSize: fontBase(theme) + 2, fontWeight: "700", flex: 1 }}>
          {t("agentPanelTitle")}
        </Text>
        <ActionButton
          label={t("dashboardTitle")}
          onPress={() => openScreen({ screenId: "dashboard", params: { agentId: params.agentId } })}
          theme={theme}
        />
      </View>
      <AgentDetail agentId={params.agentId} theme={theme} />
      </View>
    </ScrollView>
  );
}

export function CompactionChatFooter({ agentId, theme, openScreen }: PluginChatFooterItemProps) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  const enabledSurface = settings.status === "ready" ? settings.values.showChatFooter !== false : true;
  const statusQuery = useCompactionStatus(agentId);
  const agent = statusQuery.data?.agents.find((entry) => entry.id === agentId) ?? null;
  if (!enabledSurface || !agent) return null;
  const now = Date.now();
  const idle = idleText(t, agent.idle, now);
  const last = lastCompactionText(t, agent.lastCompaction, now);
  const actionable = actionableText(t, agent);
  const line = actionable
    ? t("footerHeld", { value: actionable.badge })
    : t("footerIdle", { value: idle.label });
  const accessibilityLabel = [
    line,
    agent.lastCompaction?.at != null ? `${t("lastCompact")}: ${last.label}` : null,
    t("footerOpenDiagnostics"),
  ]
    .filter(Boolean)
    .join(". ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={{ top: 4, bottom: 4 }}
      onPress={() => openScreen({ screenId: "dashboard", params: { agentId } })}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 36,
        paddingHorizontal: SPACING.lg,
        paddingVertical: SPACING.xs,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <Icon
        name="Scissors"
        size={12}
        color={actionable ? theme.colors.statusWarning : theme.colors.foregroundMuted}
      />
      <Text
        numberOfLines={1}
        style={{
          color: actionable ? theme.colors.statusWarning : theme.colors.foregroundMuted,
          fontSize: fontSmall(theme),
          flex: 1,
        }}
      >
        {line}
      </Text>
      <Icon name="ChevronRight" size={12} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

export function CompactionWorkspaceBadge({ workspaceId, theme }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  const enabledSurface = settings.status === "ready" ? settings.values.showWorkspaceBadge !== false : true;
  const fetchStatus = useRpc(compactStatusRpc);
  const statusQuery = useQuery({
    queryKey: ["paseo-auto-compact", "workspace-badge-status"],
    queryFn: () => fetchStatus({ probeCommands: false, refresh: false }),
    enabled: enabledSurface,
    staleTime: 30_000,
    refetchInterval: 30_000,
  });
  if (!enabledSurface) return null;
  const agents = (statusQuery.data?.agents ?? []).filter(
    (agent) => agent.workspaceId === workspaceId,
  );
  const rank = { danger: 3, warning: 2, info: 1 } as const;
  let best: { badge: string; tone: "danger" | "warning" | "info" } | null = null;
  for (const agent of agents) {
    const actionable = actionableText(t, agent);
    if (actionable && (!best || rank[actionable.tone] > rank[best.tone])) best = actionable;
  }
  if (best) {
    return (
      <WorkspaceRowBadge
        icon="Scissors"
        label={best.badge}
        tone={best.tone}
        accessibilityLabel={best.badge}
      />
    );
  }
  return null;
}

export function CompactionSidebarItem({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
  const { t } = useUiText();
  const settings = useSettings(autoCompactSettings);
  if (settings.status === "ready" && settings.values.showSidebarItem === false) return null;
  return (
    <SidebarRow
      id="compaction-dashboard"
      icon="Scissors"
      label={t("dashboardTitle")}
      active={currentScreen?.screenId === "dashboard"}
      onPress={() => openScreen({ screenId: "dashboard" })}
    />
  );
}
