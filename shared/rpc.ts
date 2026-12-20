import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const NOTICE_KIND = "auto-compact-notice";

export const noticeDataSchema = z.object({
  tokens: z.number(),
  threshold: z.number(),
  source: z.enum(["off", "thread", "label", "model", "provider", "window", "default"]),
  provider: z.string(),
  model: z.string().nullable(),
});

export type NoticeData = z.infer<typeof noticeDataSchema>;

export const agentDiagnosticSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  usedTokens: z.number().nullable(),
  maxTokens: z.number().nullable(),
  threshold: z.number().nullable(),
  thresholdSource: z.enum(["off", "thread", "label", "model", "provider", "window", "default"]),
  matchedRule: z.string().nullable(),
  supportsCompact: z.boolean().nullable(),
  compactMode: z.enum(["command", "forced", "unsupported", "unknown"]),
  commandError: z.string().nullable(),
  lastCompactedAt: z.number().nullable(),
  awaitingShrinkFrom: z.number().nullable(),
  cooldownUntil: z.number().nullable(),
});

export const recentEventSchema = z.object({
  at: z.number(),
  agentId: z.string(),
  agentTitle: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  action: z.enum(["compacted", "skipped", "error"]),
  reason: z.string(),
  usedTokens: z.number(),
  threshold: z.number().nullable(),
});

export const compactStatusRpc = defineRpc({
  name: "compact.status",
  input: z.object({
    agentId: z.string().optional(),
    probeCommands: z.boolean().default(true),
    refresh: z.boolean().default(false),
  }),
  output: z.object({
    enabled: z.boolean(),
    agents: z.array(agentDiagnosticSchema),
    recentEvents: z.array(recentEventSchema),
  }),
});

export const compactClientSettingsWatch = defineSubscription({
  name: "compact.client-settings",
  input: z.object({}),
  event: z.object({
    showCompactMessage: z.boolean(),
  }),
});

export const autoCompactWindowSchema = z.object({
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  notice: noticeDataSchema.optional(),
});

export const compactAutoWindowsWatch = defineSubscription({
  name: "compact.auto-windows",
  input: z.object({}),
  event: z.object({
    byAgent: z.record(z.string(), z.array(autoCompactWindowSchema)),
  }),
});
