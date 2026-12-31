import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NOTICE_KIND, noticeDataSchema } from "./shared/rpc";
import {
  COMPACTION_MARKER_KIND,
  compactionMarkerDataSchema,
} from "./shared/compaction-marker";
import { COMPACT_TURN_KIND, compactTurnDataSchema } from "./shared/compact-turn";
import { idleAuditSchema } from "./shared/idle-contracts";
import { IdleAuditRow } from "./client/IdleAuditRow";
import { CompactTurnRow } from "./client/CompactTurnRow";
import { NoticeRow } from "./client/NoticeRow";
import { AutoCompactPill } from "./client/AutoCompactPill";
import { CompactionMarkerRow } from "./client/compaction-marker";
import { installAutoCompactWindowsSync } from "./client/auto-windows-store";
import { installCompactMessageHider } from "./client/compact-message-hider";
import { SettingsScreen } from "./client/SettingsScreen";
import { installSettingsOpener } from "./client/settings-opener";
import {
  CompactionAgentPanel,
  CompactionChatFooter,
  CompactionDashboard,
  CompactionSidebarItem,
  CompactionWorkspaceBadge,
} from "./client/CompactionDashboard";
import { uiMessages } from "./client/i18n";

export default function contribute(client: PluginClientContext) {
  const stopRenderer = client.addTimelineRenderer({
    kind: NOTICE_KIND,
    version: 1,
    schema: noticeDataSchema,
    Component: NoticeRow,
  });

  const stopAutoWindows = installAutoCompactWindowsSync(client);

  const stopMarkerRenderer = client.addTimelineRenderer({
    kind: COMPACTION_MARKER_KIND,
    version: 1,
    schema: compactionMarkerDataSchema,
    Component: CompactionMarkerRow,
  });

  const stopTurnRenderer = client.addTimelineRenderer({
    kind: COMPACT_TURN_KIND,
    version: 1,
    schema: compactTurnDataSchema,
    Component: CompactTurnRow,
  });

  const stopIdleAuditRenderer = client.addTimelineRenderer({
    kind: "auto-compact-idle-audit",
    version: 1,
    schema: idleAuditSchema,
    Component: IdleAuditRow,
  });

  const stopSettings = client.addSettingsScreen({
    id: "settings",
    title: "Settings",
    icon: "Minimize2",
    Component: SettingsScreen,
  });

  const stopTogglePill = client.addComposerPillItem({
    id: "auto-compact-toggle",
    title: "Auto-compact",
    Component: AutoCompactPill,
  });

  const stopChatFooter = client.addChatFooterItem({
    id: "compaction-status-footer",
    Component: CompactionChatFooter,
  });

  const stopDashboard = client.addScreen({
    id: "dashboard",
    title: uiMessages.message("dashboardTitle"),
    Component: CompactionDashboard,
  });

  const stopAgentPanel = client.addAgentPanel({
    id: "compaction-agent",
    title: uiMessages.message("agentPanelTitle"),
    icon: "Scissors",
    Component: CompactionAgentPanel,
  });

  const stopSidebarItem = client.addSidebarHeaderItem({
    id: "compaction-dashboard",
    title: uiMessages.message("dashboardTitle"),
    Component: CompactionSidebarItem,
  });

  const stopWorkspaceBadge = client.addWorkspaceRowBadgeItem({
    id: "compaction-badge",
    title: uiMessages.message("dashboardTitle"),
    icon: "Scissors",
    Component: CompactionWorkspaceBadge,
  });

  const stopOpenDashboardAction = client.addAction({
    id: "open-dashboard",
    title: uiMessages.message("dashboardTitle"),
    icon: "Scissors",
    context: "global",
    run: (context) => {
      context.openScreen({ screenId: "dashboard" });
    },
  });

  const stopOpenAgentDashboardAction = client.addAction({
    id: "open-agent-dashboard",
    title: uiMessages.message("agentPanelTitle"),
    icon: "Scissors",
    context: "agent",
    run: (context) => {
      context.openScreen({ screenId: "dashboard", params: { agentId: context.agent.id } });
    },
  });

  const stopCommandCenterDashboard = client.addCommandCenterItem({
    id: "compaction-dashboard-command",
    title: uiMessages.message("dashboardTitle"),
    icon: "Scissors",
    keywords: ["compact", "compaction", "auto-compact", "ttl", "quota", "idle"],
    context: "global",
    onSelect: (context) => {
      context.openScreen({ screenId: "dashboard" });
    },
  });

  const stopCommandCenterAgent = client.addCommandCenterItem({
    id: "compaction-agent-command",
    title: uiMessages.message("agentPanelTitle"),
    icon: "Scissors",
    keywords: ["compact", "compaction", "agent", "diagnostics"],
    context: "agent",
    onSelect: (context) => {
      context.openScreen({ screenId: "dashboard", params: { agentId: context.agent.id } });
    },
  });

  const stopSettingsOpener = installSettingsOpener(() => client.openSettings("settings"));

  const stopHider = installCompactMessageHider(client);

  return () => {
    stopSettingsOpener();
    stopHider();
    stopCommandCenterAgent();
    stopCommandCenterDashboard();
    stopOpenAgentDashboardAction();
    stopOpenDashboardAction();
    stopWorkspaceBadge();
    stopSidebarItem();
    stopAgentPanel();
    stopDashboard();
    stopChatFooter();
    stopTogglePill();
    stopSettings();
    stopMarkerRenderer();
    stopTurnRenderer();
    stopIdleAuditRenderer();
    stopAutoWindows();
    stopRenderer();
  };
}
