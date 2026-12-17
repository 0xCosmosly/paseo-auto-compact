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
});

export type AutoCompactSettings = z.infer<typeof autoCompactSettingsSchema>;

export const DEFAULT_AUTO_COMPACT_SETTINGS: AutoCompactSettings = autoCompactSettingsSchema.parse({});

export const autoCompactSettings = defineSettings({
  id: "settings",
  scope: "host",
  version: 1,
  schema: autoCompactSettingsSchema,
});
