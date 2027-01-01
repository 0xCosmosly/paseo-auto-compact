import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_MAX_THRESHOLD_CAP = 250_000;
export const DEFAULT_WINDOW_PERCENT = 70;
export const DEFAULT_FALLBACK_THRESHOLD = 150_000;
export const DEFAULT_COOLDOWN_MINUTES = 15;
export const DEFAULT_RETRY_DELTA_TOKENS = 30_000;

export const autoCompactSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  maxThresholdCap: z.number().int().min(10_000).max(10_000_000).default(DEFAULT_MAX_THRESHOLD_CAP),
  windowPercent: z.number().int().min(10).max(95).default(DEFAULT_WINDOW_PERCENT),
  defaultThreshold: z.number().int().min(10_000).max(10_000_000).default(DEFAULT_FALLBACK_THRESHOLD),
  cooldownMinutes: z.number().int().min(0).max(10_000).default(DEFAULT_COOLDOWN_MINUTES),
  retryDeltaTokens: z.number().int().min(0).max(5_000_000).default(DEFAULT_RETRY_DELTA_TOKENS),
  providerLimits: z.record(z.string(), z.number().int().min(10_000).max(10_000_000)).default({}),
  modelLimits: z.record(z.string(), z.number().int().min(10_000).max(10_000_000)).default({}),
  excludedProviders: z.array(z.string()).default([]),
  forceCompactProviders: z.array(z.string()).default([]),
  compactInstructions: z.string().default(""),
  showTimelineNotice: z.boolean().default(true),
  showCompactMessage: z.boolean().default(false),

  /** Observe idle/archive decisions without sending /compact or archiving. */
  dryRun: z.boolean().default(false),
  /** Minimum current context, in tokens, for an idle compaction to pay for itself. */
  minContextTokens: z.number().int().min(1_000).max(2_000_000).default(100_000),
  /**
   * Prompt-cache TTL per provider or `provider/model` (model key overrides provider), in minutes.
   * A provider/model absent from this map is never compacted by idle TTL.
   */
  ttlMinutes: z
    .record(z.string(), z.number().int().min(1).max(1_440))
    .default({}),
  /** How many minutes before the declared cache expiry the idle trigger fires. */
  marginMinutes: z.number().int().min(1).max(240).default(10),
  /** Never compact a session idle for less than this; protects short human pauses. */
  minIdleMinutes: z.number().int().min(1).max(1_440).default(10),
  /** Sessions idle longer than this are stale: cache is cold and the moment passed. */
  maxIdleMinutes: z.number().int().min(1).max(10_080).default(180),
  /** Minimum time between two idle compactions of the same agent. */
  idleCooldownMinutes: z.number().int().min(0).max(1_440).default(60),
  /** Require the last turn to show cache reads; otherwise there is no warm cache to protect. */
  requireCacheHit: z.boolean().default(true),
  /** Command that prints quota JSON with `routing.hold`; empty disables the quota hold check. */
  quotaCommand: z.string().default(""),
  /** Block compaction when the quota command is missing, fails, or returns invalid JSON. */
  quotaFailClosed: z.boolean().default(false),
  /** Also treat `over_pace` as a compaction hold (default: only `exhausted` blocks). */
  quotaBlockOverPace: z.boolean().default(false),
  /** Composer pill with the per-chat auto-compact switch. */
  showPill: z.boolean().default(true),
  /** Compact status footer under the chat timeline. */
  showChatFooter: z.boolean().default(true),
  /** Sidebar shortcut opening the Compaction dashboard. */
  showSidebarItem: z.boolean().default(true),
  /** Workspace row badge when a chat has an actionable hold/error. */
  showWorkspaceBadge: z.boolean().default(true),
  /** Archive managed Paseo subagents idle longer than `archiveAfterMinutes`. Roots are never archived. */
  archiveSubagents: z.boolean().default(false),
  /** Idle threshold before archiving a finished managed Paseo subagent, in minutes. */
  archiveAfterMinutes: z.number().int().min(60).max(43_200).default(1_440),
});

export type AutoCompactSettings = z.infer<typeof autoCompactSettingsSchema>;

export const DEFAULT_AUTO_COMPACT_SETTINGS: AutoCompactSettings = autoCompactSettingsSchema.parse({});

export const autoCompactSettings = defineSettings({
  id: "settings",
  scope: "host",
  version: 1,
  schema: autoCompactSettingsSchema,
});
