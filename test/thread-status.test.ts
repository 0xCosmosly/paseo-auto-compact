import assert from "node:assert/strict";
import test from "node:test";
import {
  describeNextCompaction,
  describeThresholdSource,
  formatCompactCapability,
  formatRelativeCompactTime,
  formatThreadThresholdLabel,
} from "../shared/thread-status";

const baseInput = {
  threshold: 250_000,
  usedTokens: 238_000,
  compactMode: "command" as const,
  awaitingShrinkFrom: null,
  cooldownUntil: null,
  retryDeltaTokens: 30_000,
  now: 1_000_000,
};

test("describes plugin threshold sources without repeating the native context meter", () => {
  assert.equal(describeThresholdSource("thread", "metadata:key"), "per-chat override");
  assert.equal(describeThresholdSource("label", "autocompact.threshold"), "thread label");
  assert.equal(describeThresholdSource("model", "opus-5"), "model rule “opus-5”");
  assert.equal(describeThresholdSource("provider", "claude"), "provider rule “claude”");
  assert.equal(describeThresholdSource("window", "70% of 1M, cap 250k"), "window rule");
  assert.equal(describeThresholdSource("default", null), "fallback rule");
  assert.equal(formatThreadThresholdLabel(250_000, "window", "70% of 1M, cap 250k"), "250k · window rule");
  assert.equal(formatThreadThresholdLabel(null, "off"), "Off");
});

test("describes headroom, trigger readiness, and loop guards", () => {
  assert.equal(describeNextCompaction(baseInput), "12k below trigger");
  assert.equal(
    describeNextCompaction({ ...baseInput, usedTokens: 260_000 }),
    "At trigger — compacts after the next idle turn.",
  );
  assert.equal(
    describeNextCompaction({ ...baseInput, usedTokens: 260_000, compactMode: "unsupported" }),
    "At trigger — provider does not advertise /compact.",
  );
  assert.equal(
    describeNextCompaction({
      ...baseInput,
      usedTokens: 260_000,
      cooldownUntil: baseInput.now + 5 * 60_000,
    }),
    "Cooling down · 5m left",
  );
  assert.equal(
    describeNextCompaction({
      ...baseInput,
      usedTokens: 280_000,
      awaitingShrinkFrom: 260_000,
      retryDeltaTokens: 30_000,
    }),
    "Waiting for growth before retrying · 10k to go",
  );
  assert.equal(
    describeNextCompaction({ ...baseInput, threshold: null }),
    "Auto-compact is off for this chat.",
  );
  assert.equal(
    describeNextCompaction({ ...baseInput, usedTokens: null }),
    "No token usage reported yet.",
  );
});

test("describes /compact capability and last auto-compaction", () => {
  assert.deepEqual(formatCompactCapability("command", null), {
    label: "/compact ready",
    detail: null,
  });
  assert.equal(formatCompactCapability("forced", null).label, "/compact forced");
  assert.deepEqual(formatCompactCapability("unsupported", null), {
    label: "No /compact advertised",
    detail: "Auto-compact will skip this chat.",
  });
  assert.deepEqual(formatCompactCapability("unsupported", "boom"), {
    label: "Couldn't check /compact",
    detail: "boom",
  });
  assert.equal(formatRelativeCompactTime(null, 1_000_000), "No auto-compactions recorded.");
  assert.equal(formatRelativeCompactTime(1_000_000 - 30_000, 1_000_000), "Just now");
  assert.equal(formatRelativeCompactTime(1_000_000 - 14 * 60_000, 1_000_000), "14m ago");
  assert.equal(formatRelativeCompactTime(1_000_000 - 2 * 60 * 60_000, 1_000_000), "2h ago");
});
