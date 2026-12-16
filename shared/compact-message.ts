export const AUTO_COMPACT_MESSAGE_ID_PREFIX = "auto-compact:";

export function autoCompactMessageId(seed: string): string {
  return `${AUTO_COMPACT_MESSAGE_ID_PREFIX}${seed}`;
}

/**
 * Matches the user-message row created when the plugin sends `/compact` itself.
 * Manual `/compact` messages do not carry the plugin's message-id prefix.
 */
export function isAutoCompactMessage(item: {
  text: string;
  messageId?: string | null;
  clientMessageId?: string | null;
}): boolean {
  const messageId = item.messageId ?? "";
  const clientMessageId = item.clientMessageId ?? "";
  const marked =
    messageId.startsWith(AUTO_COMPACT_MESSAGE_ID_PREFIX) ||
    clientMessageId.startsWith(AUTO_COMPACT_MESSAGE_ID_PREFIX);
  if (!marked || typeof item.text !== "string") return false;
  return /^\/compact(?:\s|$)/.test(item.text.trimStart());
}
