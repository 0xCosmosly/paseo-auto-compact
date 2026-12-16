import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NOTICE_KIND, noticeDataSchema } from "./shared/rpc";
import { NoticeRow } from "./client/NoticeRow";
import { installCompactMessageHider } from "./client/compact-message-hider";
import { SettingsScreen } from "./client/SettingsScreen";

export default function contribute(client: PluginClientContext) {
  const stopRenderer = client.addTimelineRenderer({
    kind: NOTICE_KIND,
    version: 1,
    schema: noticeDataSchema,
    Component: NoticeRow,
  });

  const stopSettings = client.addSettingsScreen({
    id: "settings",
    title: "Settings",
    icon: "Minimize2",
    Component: SettingsScreen,
  });

  const stopHider = installCompactMessageHider(client);

  return () => {
    stopHider();
    stopSettings();
    stopRenderer();
  };
}
