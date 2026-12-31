import type { PluginClientContext } from "@getpaseo/plugin/client";
import { isAutoCompactMessage } from "../shared/compact-message";
import { COMPACT_TURN_KIND } from "../shared/compact-turn";
import {
  COMPACTION_MARKER_KIND,
  compactionMarkerDataFromItem,
} from "../shared/compaction-marker";
import { compactClientSettingsWatch } from "../shared/rpc";
import { DEFAULT_AUTO_COMPACT_SETTINGS } from "../shared/settings";

/**
 * Folds each `/compact` turn into a single row.
 *
 * Paseo 0.22+ gives every finished turn a footer, even one with no reply, so a
 * `/compact` turn showed a second, empty footer under the compaction notice.
 * Paseo never puts a footer under a row that comes from a user message, so the
 * notice row replaces the `/compact` message and the native marker
 * (the other row in that turn) is removed. With "Show /compact" on, the message
 * and marker are left as before.
 */
export function installCompactMessageHider(client: PluginClientContext): () => void {
  let disposed = false;
  let showCompactMessage = DEFAULT_AUTO_COMPACT_SETTINGS.showCompactMessage;
  let stopTransformer: () => void = () => {};

  const register = () => {
    const stopMessage = client.addTimelineTransformer({
      id: "hide-compact-message",
      query: { itemType: "user_message" },
      transform({ item }) {
        if (showCompactMessage) return undefined;
        const auto = isAutoCompactMessage(item);
        if (!auto && !/^\/compact(?:\s|$)/.test(item.text.trimStart())) return undefined;
        return {
          items: [{ type: "plugin", kind: COMPACT_TURN_KIND, version: 1, data: { auto } }],
        };
      },
    });
    const stopMarker = client.addTimelineTransformer({
      id: "auto-compact-compaction-marker",
      query: { itemType: "compaction" },
      transform({ item }) {
        // A /compact message's row covers its own marker. That marker says "manual", or
        // nothing at all on OpenCode 2, so only an explicit "auto" (the provider
        // compacting by itself) keeps a row here. OpenCode 2's own mid-reply
        // compaction is unlabelled too, so its divider is dropped as well.
        if (!showCompactMessage && item.trigger !== "auto") return { items: [] };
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
    stopTransformer = () => {
      stopMessage();
      stopMarker();
    };
  };

  register();

  const subscription = client.subscribe(compactClientSettingsWatch, {}, (event) => {
    if (disposed || event.showCompactMessage === showCompactMessage) return;
    showCompactMessage = event.showCompactMessage;
    stopTransformer();
    register();
  });
  void subscription.ready.catch(() => {});

  return () => {
    disposed = true;
    subscription();
    stopTransformer();
  };
}
