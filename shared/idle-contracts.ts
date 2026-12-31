import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const idleChildSummarySchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  idleMinutes: z.number().nullable(),
  decision: z.enum(["wait", "compact", "archive", "skip"]),
  reason: z.string().nullable(),
  nextAt: z.string().nullable(),
  contextUsed: z.number().nullable(),
  lastConfirmedCompactAt: z.string().nullable(),
});

export const idleSummarySchema = z.object({
  agentId: z.string(),
  title: z.string().nullable(),
  role: z.enum(["root", "subagent"]),
  parentAgentId: z.string().nullable(),
  parentTitle: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.string(),
  background: z.boolean(),
  contextUsed: z.number().nullable(),
  cachedInputTokens: z.number().nullable(),
  minContextTokens: z.number(),
  ttlMinutes: z.number().nullable(),
  marginMinutes: z.number(),
  triggerAgeMinutes: z.number().nullable(),
  idleMinutes: z.number().nullable(),
  nextCompactAt: z.string().nullable(),
  archiveAfterMinutes: z.number(),
  archiveAt: z.string().nullable(),
  decision: z.object({
    kind: z.enum(["wait", "compact", "archive", "skip"]),
    reason: z.string().nullable(),
    at: z.string(),
    fireAt: z.string().nullable(),
  }),
  blockers: z.array(z.string()),
  recentCompactionAt: z.string().nullable(),
  lastRequestedAt: z.string().nullable(),
  lastConfirmedCompactAt: z.string().nullable(),
  contextBefore: z.number().nullable(),
  contextAfter: z.number().nullable(),
  lastArchiveAt: z.string().nullable(),
  dryRun: z.boolean(),
  logPath: z.string(),
  children: z.array(idleChildSummarySchema),
});

export type IdleSummary = z.infer<typeof idleSummarySchema>;
export type IdleChildSummary = z.infer<typeof idleChildSummarySchema>;

export const idleAuditSchema = z.object({
  agentId: z.string(),
  action: z.enum(["compact", "archive"]),
  at: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  ttlMinutes: z.number().nullable(),
  contextBefore: z.number().nullable(),
  contextAfter: z.number().nullable(),
  note: z.string().nullable(),
});

export type IdleAudit = z.infer<typeof idleAuditSchema>;

export const idleStateRpc = defineRpc({
  name: "compact.idle.state",
  input: z.object({ agentId: z.string().min(1) }),
  output: z.object({
    summary: idleSummarySchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const idleCardRpc = defineRpc({
  name: "compact.idle.card",
  input: z.object({ agentId: z.string().min(1) }),
  output: z.object({ appended: z.boolean(), error: z.string().nullable() }),
});

export const idleVisibleWatch = defineSubscription({
  name: "compact.idle.visible.watch",
  input: z.object({}),
  event: z.object({ agentIds: z.array(z.string()) }),
});
