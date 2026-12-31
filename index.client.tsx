import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NOTICE_KIND, noticeDataSchema } from "./shared/rpc";
import {
  COMPACTION_MARKER_KIND,
  compactionMarkerDataSchema,
} from "./shared/compaction-marker";
import { COMPACT_TURN_KIND, compactTurnDataSchema } from "./shared/compact-turn";
import { CompactTurnRow } from "./client/CompactTurnRow";
import { NoticeRow } from "./client/NoticeRow";
import { AutoCompactPill } from "./client/AutoCompactPill";
import { CompactionMarkerRow } from "./client/compaction-marker";
import { installAutoCompactWindowsSync } from "./client/auto-windows-store";
import { installCompactMessageHider } from "./client/compact-message-hider";
import { SettingsScreen } from "./client/SettingsScreen";
import { installSettingsOpener } from "./client/settings-opener";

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

  const stopSettingsOpener = installSettingsOpener(() => client.openSettings("settings"));

  const stopHider = installCompactMessageHider(client);

  return () => {
    stopSettingsOpener();
    stopHider();
    stopTogglePill();
    stopSettings();
    stopMarkerRenderer();
    stopTurnRenderer();
    stopAutoWindows();
    stopRenderer();
  };
}
