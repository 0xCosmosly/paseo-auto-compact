import { describe, expect, it } from "vitest";
import {
  evaluateArchive,
  evaluateIdle,
  hasOpenAgentTab,
  isOptedOut,
  parentAgentIdFromLabels,
  resolveTtlMinutes,
  triggerAgeMs,
  type CompactFacts,
  type CompactRule,
} from "../server/idle-policy";

const NOW = Date.parse("2026-12-31T12:00:00.000Z");

const rule: CompactRule = {
  enabled: true,
  dryRun: false,
  minContextTokens: 100_000,
  marginMinutes: 10,
  minIdleMinutes: 10,
  maxIdleMinutes: 180,
  cooldownMinutes: 60,
  requireCacheHit: true,
  archiveSubagents: true,
  archiveAfterMinutes: 1_440,
};

function facts(overrides: Partial<CompactFacts> = {}): CompactFacts {
  return {
    provider: "opencode",
    model: "opencode-go/deepseek-v4.1-flash",
    status: "idle",
    background: false,
    pendingPermissions: 0,
    backgroundWork: 0,
    waitingOn: 0,
    nextTurnPending: false,
    labels: {},
    lastActivityAt: new Date(NOW - 50 * 60_000).toISOString(),
    lastMeaningfulActivityAt: new Date(NOW - 50 * 60_000).toISOString(),
    contextUsed: 180_000,
    cachedInputTokens: 120_000,
    holds: [],
    scheduled: false,
    lastRequestedAt: null,
    recentCompactionAt: null,
    parentPresent: false,
    parentStatus: null,
    parentBusy: false,
    optOut: false,
    now: NOW,
    ...overrides,
  };
}

describe("resolveTtlMinutes", () => {
  const table = { claude: 60, "opencode/opencode-go/deepseek-v4.1-flash": 30, pi: 60 };

  it("prefers provider/model over provider", () => {
    expect(resolveTtlMinutes(table, "opencode", "opencode-go/deepseek-v4.1-flash")).toBe(30);
    expect(resolveTtlMinutes(table, "claude", "claude-opus-5-6")).toBe(60);
  });

  it("returns null for undeclared provider/model or provider", () => {
    expect(resolveTtlMinutes({ claude: 60 }, "opencode", "opencode-go/deepseek-v4.1-flash")).toBeNull();
    expect(resolveTtlMinutes({ claude: 60 }, "antigravity", "gemini-4-neon")).toBeNull();
    expect(resolveTtlMinutes({ claude: 60 }, "pi", "llama-swap/qwen")).toBeNull();
  });

  it("provider rule applies only to providers explicitly declared", () => {
    expect(resolveTtlMinutes({ claude: 60 }, "claude", "claude-sonnet")).toBe(60);
    expect(resolveTtlMinutes({ claude: 60 }, "opencode", "llama-swap/qwen")).toBeNull();
  });
});

describe("triggerAgeMs", () => {
  it("fires margin minutes before a long TTL", () => {
    expect(triggerAgeMs(rule, 60) / 60_000).toBe(50);
    expect(triggerAgeMs(rule, 30) / 60_000).toBe(20);
  });

  it("never fires before minIdleMinutes for a short TTL", () => {
    expect(triggerAgeMs(rule, 5) / 60_000).toBe(10);
  });
});

describe("evaluateIdle", () => {
  it("waits before the trigger window", () => {
    const decision = evaluateIdle(
      facts({ lastActivityAt: new Date(NOW - 30 * 60_000).toISOString() }),
      rule,
      60,
    );
    expect(decision.kind).toBe("wait");
    if (decision.kind === "wait") expect(decision.delayMs).toBe(20 * 60_000);
  });

  it("compacts inside the window with a large warm context", () => {
    const decision = evaluateIdle(facts(), rule, 60);
    expect(decision).toEqual({ kind: "compact", triggerAgeMs: 50 * 60_000, contextUsed: 180_000 });
  });

  it("skips a session whose window already went stale", () => {
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 200 * 60_000).toISOString(),
          lastMeaningfulActivityAt: new Date(NOW - 200 * 60_000).toISOString(),
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "stale" });
  });

  it("uses meaningful activity, not a maintenance compaction turn, for stale", () => {
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 1 * 60_000).toISOString(),
          lastMeaningfulActivityAt: new Date(NOW - 200 * 60_000).toISOString(),
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "stale" });
  });

  it("skips a small context", () => {
    expect(evaluateIdle(facts({ contextUsed: 40_000 }), rule, 60)).toEqual({
      kind: "skip",
      reason: "low-context",
    });
  });

  it("skips when the last turn had no cache reads", () => {
    expect(evaluateIdle(facts({ cachedInputTokens: 0 }), rule, 60)).toEqual({
      kind: "skip",
      reason: "no-cache-hit",
    });
    expect(
      evaluateIdle(facts({ cachedInputTokens: 0 }), { ...rule, requireCacheHit: false }, 60).kind,
    ).toBe("compact");
  });

  it("skips guarded, scheduled, held, busy, waiting or pending agents", () => {
    expect(
      evaluateIdle(
        facts({
          holds: [{ owner: "other-plugin", reason: "guard-bound", scope: "all" }],
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "guard-bound" });
    expect(evaluateIdle(facts({ scheduled: true }), rule, 60)).toEqual({ kind: "skip", reason: "scheduled" });
    expect(
      evaluateIdle(
        facts({
          holds: [{ owner: "quota-command", reason: "quota-hold", scope: "compact" }],
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "quota-hold" });
    expect(evaluateIdle(facts({ pendingPermissions: 1 }), rule, 60)).toEqual({
      kind: "skip",
      reason: "pending-permission",
    });
    expect(evaluateIdle(facts({ backgroundWork: 1 }), rule, 60)).toEqual({
      kind: "skip",
      reason: "background-work",
    });
    expect(evaluateIdle(facts({ waitingOn: 1 }), rule, 60)).toEqual({
      kind: "skip",
      reason: "waiting-on",
    });
    expect(evaluateIdle(facts({ nextTurnPending: true }), rule, 60)).toEqual({
      kind: "skip",
      reason: "next-turn-pending",
    });
    expect(evaluateIdle(facts({ status: "running" }), rule, 60)).toEqual({
      kind: "skip",
      reason: "status:running",
    });
  });

  it("waits out the post-compaction cooldown and recent provider compaction instead of stranding", () => {
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 5 * 60_000).toISOString(),
          lastMeaningfulActivityAt: new Date(NOW - 5 * 60_000).toISOString(),
          lastRequestedAt: NOW - 10 * 60_000,
        }),
        rule,
        60,
      ),
    ).toEqual({
      kind: "wait",
      fireAtMs: NOW + 50 * 60_000,
      delayMs: 50 * 60_000,
      triggerAgeMs: 50 * 60_000,
      reason: "cooldown",
    });
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 4 * 60_000).toISOString(),
          lastMeaningfulActivityAt: new Date(NOW - 4 * 60_000).toISOString(),
          recentCompactionAt: new Date(NOW - 5 * 60_000).toISOString(),
        }),
        rule,
        60,
      ),
    ).toEqual({
      kind: "wait",
      fireAtMs: NOW + 55 * 60_000,
      delayMs: 55 * 60_000,
      triggerAgeMs: 50 * 60_000,
      reason: "recent-compaction",
    });
  });

  it("does not compact again until new meaningful activity follows a compaction", () => {
    const lastMeaningful = new Date(NOW - 120 * 60_000).toISOString();
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 70 * 60_000).toISOString(),
          lastMeaningfulActivityAt: lastMeaningful,
          lastRequestedAt: NOW - 70 * 60_000,
          recentCompactionAt: new Date(NOW - 69 * 60_000).toISOString(),
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "no-new-activity" });

    // A threshold/provider compaction after the last meaningful turn also re-arms only on new activity.
    expect(
      evaluateIdle(
        facts({
          lastActivityAt: new Date(NOW - 70 * 60_000).toISOString(),
          lastMeaningfulActivityAt: lastMeaningful,
          recentCompactionAt: new Date(NOW - 50 * 60_000).toISOString(),
        }),
        rule,
        60,
      ),
    ).toEqual({ kind: "skip", reason: "no-new-activity" });

    // New meaningful activity after the compaction re-arms the idle TTL.
    const rearmed = evaluateIdle(
      facts({
        lastActivityAt: new Date(NOW - 30 * 60_000).toISOString(),
        lastMeaningfulActivityAt: new Date(NOW - 30 * 60_000).toISOString(),
        lastRequestedAt: NOW - 70 * 60_000,
        recentCompactionAt: new Date(NOW - 70 * 60_000).toISOString(),
      }),
      rule,
      60,
    );
    expect(rearmed.kind).toBe("wait");
    if (rearmed.kind === "wait") expect(rearmed.reason).toBe("ttl");
  });

  it("honors opt-out and fails closed without a TTL rule or with disabled settings", () => {
    expect(evaluateIdle(facts({ optOut: true }), rule, 60)).toEqual({ kind: "skip", reason: "opt-out" });
    expect(evaluateIdle(facts(), rule, null)).toEqual({ kind: "skip", reason: "no-ttl-rule" });
    expect(evaluateIdle(facts(), { ...rule, enabled: false }, 60)).toEqual({
      kind: "skip",
      reason: "disabled",
    });
  });

  it("skips an agent without context usage", () => {
    expect(evaluateIdle(facts({ contextUsed: null }), rule, 60)).toEqual({
      kind: "skip",
      reason: "no-context",
    });
  });
});

describe("archive policy for managed Paseo subagents", () => {
  const childFacts = (overrides: Partial<CompactFacts> = {}) =>
    facts({
      provider: "pi",
      model: "llama-swap/local",
      labels: { "paseo.parent-agent-id": "parent-1" },
      lastMeaningfulActivityAt: new Date(NOW - 25 * 60 * 60_000).toISOString(),
      lastActivityAt: new Date(NOW - 25 * 60 * 60_000).toISOString(),
      parentPresent: true,
      parentStatus: "idle",
      ...overrides,
    });

  it("archives a stale finished child after the threshold", () => {
    expect(evaluateArchive(childFacts(), rule)).toEqual({
      kind: "archive",
      archiveAtMs: Date.parse("2026-12-31T11:00:00.000Z"),
    });
  });

  it("waits before the archive threshold", () => {
    const decision = evaluateArchive(
      childFacts({ lastMeaningfulActivityAt: new Date(NOW - 23 * 60 * 60_000).toISOString() }),
      rule,
    );
    expect(decision.kind).toBe("wait");
    if (decision.kind === "wait") expect(decision.delayMs).toBe(60 * 60_000);
  });

  it("never archives roots or disabled/opted-out children", () => {
    expect(evaluateArchive(childFacts({ labels: {} }), rule)).toEqual({
      kind: "skip",
      reason: "not-subagent",
    });
    expect(evaluateArchive(childFacts(), { ...rule, archiveSubagents: false })).toEqual({
      kind: "skip",
      reason: "archive-disabled",
    });
    expect(evaluateArchive(childFacts({ optOut: true }), rule)).toEqual({
      kind: "skip",
      reason: "opt-out",
    });
  });

  it("protects open tabs, pending work, guards, schedules and active parents", () => {
    expect(
      evaluateArchive(
        childFacts({ labels: { "paseo.parent-agent-id": "parent-1", "paseo.open-agent-tab.1": "true" } }),
        rule,
      ),
    ).toEqual({ kind: "skip", reason: "open-tab" });
    expect(evaluateArchive(childFacts({ waitingOn: 1 }), rule)).toEqual({
      kind: "skip",
      reason: "waiting-on",
    });
    expect(evaluateArchive(childFacts({ nextTurnPending: true }), rule)).toEqual({
      kind: "skip",
      reason: "next-turn-pending",
    });
    expect(
      evaluateArchive(childFacts({ parentPresent: true, parentStatus: "idle", parentBusy: true }), rule),
    ).toEqual({ kind: "skip", reason: "parent-busy" });
    expect(evaluateArchive(childFacts({ backgroundWork: 2 }), rule)).toEqual({
      kind: "skip",
      reason: "background-work",
    });
    expect(
      evaluateArchive(
        childFacts({
          holds: [{ owner: "other-plugin", reason: "guard-bound", scope: "all" }],
        }),
        rule,
      ),
    ).toEqual({
      kind: "skip",
      reason: "guard-bound",
    });
    expect(evaluateArchive(childFacts({ scheduled: true }), rule)).toEqual({
      kind: "skip",
      reason: "scheduled",
    });
    expect(evaluateArchive(childFacts({ parentPresent: false }), rule)).toEqual({
      kind: "skip",
      reason: "parent-missing",
    });
    expect(evaluateArchive(childFacts({ parentStatus: "running" }), rule)).toEqual({
      kind: "skip",
      reason: "parent-active",
    });
  });

  it("allows closed or errored finished children", () => {
    expect(evaluateArchive(childFacts({ status: "closed" }), rule).kind).toBe("archive");
    expect(evaluateArchive(childFacts({ status: "error" }), rule).kind).toBe("archive");
    expect(evaluateArchive(childFacts({ status: "running" }), rule)).toEqual({
      kind: "skip",
      reason: "status:running",
    });
  });

  it("parses parent/open-tab/opt-out labels", () => {
    expect(parentAgentIdFromLabels({ "paseo.parent-agent-id": "p1" })).toBe("p1");
    expect(parentAgentIdFromLabels(null)).toBeNull();
    expect(hasOpenAgentTab({ "paseo.open-agent-tab.1": "true" })).toBe(true);
    expect(hasOpenAgentTab({ "paseo.open-agent-tab.1": "false" })).toBe(false);
    expect(isOptedOut({ "idle-compact": "off" })).toBe(true);
  });
});
