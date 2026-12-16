import type { PluginClientContext } from "@getpaseo/plugin/client";
import { isAutoCompactMessage } from "../shared/compact-message";
import { compactClientSettingsWatch } from "../shared/rpc";
import { DEFAULT_AUTO_COMPACT_SETTINGS } from "../shared/settings";

/**
 * Hides the `/compact` command row that the plugin itself queues in the chat.
 * Paseo timeline transformers remove an item when they return an empty list.
 * The setting is streamed from the server; re-registering the transformer
 * forces Paseo to recompute the timeline when the toggle changes.
 */
export function installCompactMessageHider(client: PluginClientContext): () => void {
  let disposed = false;
  let showCompactMessage = DEFAULT_AUTO_COMPACT_SETTINGS.showCompactMessage;
  let stopTransformer: () => void = () => {};

  const register = () => {
    stopTransformer = client.addTimelineTransformer({
      id: "hide-compact-message",
      query: { itemType: "user_message" },
      transform({ item }) {
        if (showCompactMessage) return undefined;
        if (!isAutoCompactMessage(item)) return undefined;
        return { items: [] };
      },
    });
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
