import { describe, expect, it } from "vitest";
import {
  AUTO_COMPACT_HOLD_METADATA_KEY,
  NATIVE_COMPACTION_HOLD_METADATA_KEY,
  blockingHold,
  createHoldRegistry,
  metadataHolds,
  type CompactionHoldProvider,
} from "../server/holds";

const facts = {
  agentId: "agent-a",
  provider: "opencode",
  model: "opencode-go/deepseek-v4.1-flash",
  labels: {},
};

describe("metadata holds", () => {
  it("reads owner maps and scopes from the plugin and forward-compatible keys", () => {
    const holds = metadataHolds({
      [AUTO_COMPACT_HOLD_METADATA_KEY]: {
        "other-plugin": { reason: "guard-bound", scope: "all" },
        "other-owner": { reason: "quota-pause", scope: "compact" },
        disabled: false,
      },
      [NATIVE_COMPACTION_HOLD_METADATA_KEY]: {
        "native-owner": { reason: "native-hold", scope: "archive" },
      },
    });
    expect(holds).toEqual([
      { owner: "other-plugin", reason: "guard-bound", scope: "all" },
      { owner: "other-owner", reason: "quota-pause", scope: "compact" },
      { owner: "native-owner", reason: "native-hold", scope: "archive" },
    ]);
  });

  it("accepts simple string/boolean values and a single descriptor", () => {
    expect(metadataHolds({ [AUTO_COMPACT_HOLD_METADATA_KEY]: "paused" })).toEqual([
      { owner: "metadata", reason: "paused", scope: "all" },
    ]);
    expect(metadataHolds({ [AUTO_COMPACT_HOLD_METADATA_KEY]: true })).toEqual([
      { owner: "metadata", reason: `held:${AUTO_COMPACT_HOLD_METADATA_KEY}`, scope: "all" },
    ]);
    expect(
      metadataHolds({
        [AUTO_COMPACT_HOLD_METADATA_KEY]: {
          owner: "external",
          reason: "manual",
          scope: "compact",
        },
      }),
    ).toEqual([{ owner: "external", reason: "manual", scope: "compact" }]);
    expect(metadataHolds(null)).toEqual([]);
  });
});

describe("hold registry", () => {
  it("composes metadata and providers, dedupes, and respects scope", async () => {
    const registry = createHoldRegistry([
      {
        id: "low-priority",
        priority: 10,
        evaluate: () => [{ owner: "quota", reason: "quota-hold", scope: "compact" }],
      },
      {
        id: "high-priority",
        priority: 100,
        evaluate: () => ({ owner: "other-plugin", reason: "guard-bound", scope: "all" }),
      },
    ]);
    const holds = await registry.evaluate({
      ...facts,
      metadata: {
        [AUTO_COMPACT_HOLD_METADATA_KEY]: {
          "other-plugin": { reason: "guard-bound", scope: "all" },
        },
      },
    });
    expect(holds.map((hold) => hold.owner)).toEqual(["other-plugin", "quota"]);
    expect(blockingHold(holds, "compact")?.reason).toBe("guard-bound");
    expect(blockingHold(holds, "archive")?.reason).toBe("guard-bound");
    expect(
      blockingHold(
        [{ owner: "quota", reason: "quota-hold", scope: "compact" }],
        "archive",
      ),
    ).toBeNull();
  });

  it("isolates throwing or timed-out providers (fail open)", async () => {
    const errors: string[] = [];
    const registry = createHoldRegistry(
      [
        {
          id: "broken",
          evaluate: () => {
            throw new Error("boom");
          },
        },
        {
          id: "slow",
          evaluate: () => new Promise(() => {}),
        } satisfies CompactionHoldProvider,
        {
          id: "working",
          evaluate: () => [{ owner: "working", reason: "working-hold", scope: "all" }],
        },
      ],
      { timeoutMs: 20, onError: (id) => errors.push(id) },
    );
    const holds = await registry.evaluate(facts);
    expect(holds).toEqual([{ owner: "working", reason: "working-hold", scope: "all" }]);
    expect(errors).toEqual(["broken", "slow"]);
  });
});
