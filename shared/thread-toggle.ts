import type { JsonValue } from "@getpaseo/protocol/agent-types";

/** Agent metadata key used by the composer pill and quick settings to turn auto-compact off for one chat. */
export const AUTO_COMPACT_DISABLED_METADATA_KEY = "paseo-auto-compact.disabled";
/** Agent metadata key used by quick settings to override the threshold for one chat. */
export const AUTO_COMPACT_THRESHOLD_METADATA_KEY = "paseo-auto-compact.threshold";

export const MIN_THREAD_THRESHOLD_TOKENS = 10_000;
export const MAX_THREAD_THRESHOLD_TOKENS = 10_000_000;

export type AgentMetadata = Readonly<Record<string, JsonValue>> | null | undefined;

export function isAutoCompactDisabledByThread(metadata: AgentMetadata): boolean {
  return metadata?.[AUTO_COMPACT_DISABLED_METADATA_KEY] === true;
}

export function getThreadThresholdOverride(metadata: AgentMetadata): number | null {
  const raw = metadata?.[AUTO_COMPACT_THRESHOLD_METADATA_KEY];
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < MIN_THREAD_THRESHOLD_TOKENS || raw > MAX_THREAD_THRESHOLD_TOKENS) return null;
  return Math.round(raw);
}

/** Whether the chat has any stored threshold metadata, even if invalid or out of range. */
export function hasThreadThresholdMetadata(metadata: AgentMetadata): boolean {
  const raw = metadata?.[AUTO_COMPACT_THRESHOLD_METADATA_KEY];
  return raw !== undefined && raw !== null;
}

export interface AutoCompactLockInput {
  enabled: boolean;
  provider: string;
  excludedProviders: readonly string[];
  labels?: Readonly<Record<string, string>> | null;
}

/**
 * Reasons outside the per-chat switch that force auto-compact off for a chat. The per-chat switch
 * is only editable while this is null.
 */
export function autoCompactLockedReason(input: AutoCompactLockInput): string | null {
  if (!input.enabled) return "Auto-compact is off in Auto Compact settings.";
  if (input.excludedProviders.includes(input.provider)) {
    return `Auto-compact is off because provider "${input.provider}" is excluded in Auto Compact settings.`;
  }
  if (input.labels?.["autocompact"] === "off" || input.labels?.["idle-compact"] === "off") {
    return "Auto-compact is off for this chat via the autocompact=off label (legacy alias: idle-compact=off).";
  }
  return null;
}
