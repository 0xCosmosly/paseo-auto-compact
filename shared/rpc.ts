import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { idleSummarySchema } from "./idle-contracts";

export const holdSchema = z.object({
  owner: z.string(),
  reason: z.string(),
  scope: z.enum(["all", "compact", "archive"]),
});

export type HoldData = z.infer<typeof holdSchema>;

export const quotaSnapshotSchema = z.object({
  ok: z.boolean(),
  command: z.string(),
  checkedAt: z.number(),
  error: z.string().nullable(),
  exhausted: z.array(z.string()),
  overPace: z.array(z.string()),
  statuses: z.record(z.string(), z.string()),
});

export type QuotaSnapshotData = z.infer<typeof quotaSnapshotSchema>;

export const testQuotaRpc = defineRpc({
  name: "compact.quota.test",
  input: z.object({ command: z.string().optional() }),
  output: quotaSnapshotSchema,
});

export const lastCompactionSchema = z.object({
  at: z.number().nullable(),
  source: z.enum(["threshold", "idle"]).nullable(),
  before: z.number().nullable(),
  after: z.number().nullable(),
  appliesOnNextTurn: z.boolean(),
});

export type LastCompactionData = z.infer<typeof lastCompactionSchema>;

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
  workspaceId: z.string().nullable(),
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
  holds: z.array(holdSchema),
  idle: idleSummarySchema.nullable(),
  lastCompaction: lastCompactionSchema.nullable(),
});

export const recentEventSchema = z.object({
  at: z.number(),
  agentId: z.string(),
  agentTitle: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  action: z.enum(["compacted", "idle-compacted", "archived", "skipped", "error"]),
  source: z.enum(["threshold", "idle", "archive"]).optional(),
  reason: z.string(),
  usedTokens: z.number(),
  threshold: z.number().nullable(),
});

export const compactStatusOutputSchema = z.object({
  enabled: z.boolean(),
  agents: z.array(agentDiagnosticSchema),
  recentEvents: z.array(recentEventSchema),
  quota: quotaSnapshotSchema.nullable(),
  holdProviders: z.array(z.string()),
});

export type CompactStatus = z.infer<typeof compactStatusOutputSchema>;
export type AgentDiagnostic = z.infer<typeof agentDiagnosticSchema>;
export type RecentEvent = z.infer<typeof recentEventSchema>;

export const compactStatusRpc = defineRpc({
  name: "compact.status",
  input: z.object({
    agentId: z.string().optional(),
    probeCommands: z.boolean().default(true),
    refresh: z.boolean().default(false),
  }),
  output: compactStatusOutputSchema,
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
