import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NOTICE_KIND, noticeDataSchema } from "./shared/rpc";
import {
  COMPACTION_MARKER_KIND,
  compactionMarkerDataFromItem,
  compactionMarkerDataSchema,
} from "./shared/compaction-marker";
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

  const stopMarkerTransformer = client.addTimelineTransformer({
    id: "auto-compact-compaction-marker",
    query: { itemType: "compaction" },
    transform({ item }) {
      return {
        items: [
          {
            type: "plugin",
            kind: COMPACTION_MARKER_KIND,
            version: 1,
            data: compactionMarkerDataFromItem(item),
          },
        ],
      };
    },
  });

  const stopMarkerRenderer = client.addTimelineRenderer({
    kind: COMPACTION_MARKER_KIND,
    version: 1,
    schema: compactionMarkerDataSchema,
    Component: CompactionMarkerRow,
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
    stopMarkerTransformer();
    stopAutoWindows();
    stopRenderer();
  };
}
