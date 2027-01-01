import { describe, expect, it } from "vitest";
import {
  describeIdleState,
  describeLastCompaction,
  describeQuota,
  hasActionableState,
  humanizeReason,
  summarizeHolds,
} from "../shared/diagnostics";
import type { IdleSummary } from "../shared/idle-contracts";

const baseIdle: IdleSummary = {
  agentId: "a1",
  title: "Chat",
  role: "root",
  parentAgentId: null,
  parentTitle: null,
  provider: "claude",
  model: "claude-opus",
  status: "idle",
  background: false,
  contextUsed: 150_000,
  cachedInputTokens: 120_000,
  minContextTokens: 100_000,
  ttlMinutes: 60,
  marginMinutes: 10,
  triggerAgeMinutes: 50,
  idleMinutes: 30,
  nextCompactAt: "2026-12-31T16:20:00.000Z",
  archiveAfterMinutes: 1440,
  archiveAt: null,
  decision: {
    kind: "wait",
    reason: "ttl",
    at: "2026-12-31T16:00:00.000Z",
    fireAt: "2026-12-31T16:20:00.000Z",
  },
  blockers: [],
  recentCompactionAt: null,
  lastRequestedAt: null,
  lastConfirmedCompactAt: null,
  contextBefore: null,
  contextAfter: null,
  lastArchiveAt: null,
  dryRun: false,
  logPath: "/tmp/log",
  children: [],
};

describe("diagnostic presentation helpers", () => {
  it("describes idle TTL wait, skip blockers, and compact due", () => {
    const now = Date.parse("2026-12-31T16:10:00.000Z");
    expect(describeIdleState(baseIdle, now)).toMatchObject({
      label: "Idle compact in 10m",
      detail: "TTL 60m · fires at 50m idle",
    });
    expect(
      describeIdleState(
        {
          ...baseIdle,
          decision: { ...baseIdle.decision, kind: "skip", reason: "quota-hold", fireAt: null },
          blockers: ["quota-hold"],
        },
        now,
      ),
    ).toMatchObject({
      label: "Idle skipped: Provider quota exhausted",
      detail: "Provider quota exhausted",
    });
    expect(
      describeIdleState(
        {
          ...baseIdle,
          decision: { ...baseIdle.decision, kind: "compact", reason: null, fireAt: null },
        },
        now,
      ).label,
    ).toBe("Idle compact due");
    expect(describeIdleState(null, now).label).toBe("No idle state yet");
  });

  it("summarizes holds and only badges actionable states", () => {
    const holds = [{ owner: "quota-command", reason: "quota-hold", scope: "compact" }];
    expect(summarizeHolds(holds)).toBe("quota-command: Provider quota exhausted");
    expect(humanizeReason("status:running")).toBe("Chat status: running");
    expect(hasActionableState({ holds, idle: baseIdle })).toMatchObject({
      badge: "Provider quota exhausted",
      tone: "danger",
    });
    expect(hasActionableState({ holds: [], idle: baseIdle })).toBeNull();
    expect(
      hasActionableState({
        holds: [],
        idle: {
          ...baseIdle,
          decision: { ...baseIdle.decision, kind: "skip", reason: "no-ttl-rule", fireAt: null },
        },
      }),
    ).toBeNull();
  });

  it("describes quota snapshots", () => {
    expect(describeQuota(null, false).label).toBe("Quota check disabled");
    expect(
      describeQuota(
        {
          ok: true,
          command: "quota-command --json",
          checkedAt: 1,
          error: null,
          exhausted: [],
          overPace: ["opencode"],
          statuses: { opencode: "over_pace" },
        },
        true,
      ),
    ).toMatchObject({ tone: "warning", label: "Over pace (advisory): opencode" });
    expect(
      describeQuota(
        {
          ok: false,
          command: "x",
          checkedAt: 1,
          error: "boom",
          exhausted: [],
          overPace: [],
          statuses: {},
        },
        true,
      ),
    ).toMatchObject({ tone: "warning", label: "Quota unavailable", detail: "boom" });
  });

  it("describes last compaction source and next-turn semantics", () => {
    const now = 10_000_000;
    expect(
      describeLastCompaction(
        { at: now - 120_000, source: "idle", before: 352_000, after: 352_000, appliesOnNextTurn: true },
        now,
      ),
    ).toEqual({ label: "2m ago · idle TTL", detail: "352k · applies on next turn" });
    expect(
      describeLastCompaction(
        { at: now - 120_000, source: "threshold", before: 400_000, after: 40_000, appliesOnNextTurn: false },
        now,
      ),
    ).toEqual({ label: "2m ago · threshold", detail: "400k → 40k" });
    expect(describeLastCompaction(null, now).label).toBe("No auto-compactions recorded.");
  });
});
