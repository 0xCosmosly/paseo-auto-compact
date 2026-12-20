import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_AUTO_COMPACT_SETTINGS } from "../shared/settings";
import {
  formatTokensExact,
  formatTokensShort,
  parseLimitMap,
  parseTokenInput,
  resolveThreshold,
} from "../shared/threshold";
import {
  AUTO_COMPACT_DISABLED_METADATA_KEY,
  AUTO_COMPACT_THRESHOLD_METADATA_KEY,
  autoCompactLockedReason,
  getThreadThresholdOverride,
  hasThreadThresholdMetadata,
  isAutoCompactDisabledByThread,
} from "../shared/thread-toggle";

test("parseTokenInput parses numbers and k/m suffixes", () => {
  assert.equal(parseTokenInput("250k"), 250_000);
  assert.equal(parseTokenInput("1.5m"), 1_500_000);
  assert.equal(parseTokenInput("150000"), 150_000);
  assert.equal(parseTokenInput(200_000), 200_000);
  assert.equal(parseTokenInput("0"), null);
  assert.equal(parseTokenInput("abc"), null);
});

test("formatTokensShort and formatTokensExact format cleanly without round-trip drift", () => {
  assert.equal(formatTokensShort(250_000), "250k");
  assert.equal(formatTokensShort(1_000_000), "1M");
  assert.equal(formatTokensShort(1_500_000), "1.5M");

  for (const val of [125_500, 250_000, 1_250_000, 1_500_000, 2_000_000]) {
    assert.equal(parseTokenInput(formatTokensExact(val)), val);
  }
});

test("hasThreadThresholdMetadata detects stored values even when invalid", () => {
  assert.equal(hasThreadThresholdMetadata(null), false);
  assert.equal(hasThreadThresholdMetadata({}), false);
  assert.equal(
    hasThreadThresholdMetadata({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 180_000 }),
    true,
  );
  assert.equal(
    hasThreadThresholdMetadata({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 5_000 }),
    true,
  );
  assert.equal(
    hasThreadThresholdMetadata({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: "180k" }),
    true,
  );
  assert.equal(
    hasThreadThresholdMetadata({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: null }),
    false,
  );
});

test("parseLimitMap rejects duplicate keys and prototype-polluting keys", () => {
  const dup = parseLimitMap("opus=200k, Opus=250k");
  assert.equal(dup.ok, false);

  const proto = parseLimitMap("__proto__=200k");
  assert.equal(proto.ok, false);

  const valid = parseLimitMap("opus=250k, deepseek=90k");
  assert.deepEqual(valid, { ok: true, value: { opus: 250_000, deepseek: 90_000 } });
});

test("resolveThreshold caps 1M windows at maxThresholdCap", () => {
  const res = resolveThreshold(DEFAULT_AUTO_COMPACT_SETTINGS, {
    provider: "antigravity",
    model: "gemini-4-hydrogen",
    contextWindowMaxTokens: 1_000_000,
  });
  assert.equal(res.threshold, 250_000);
  assert.equal(res.source, "window");
});

test("resolveThreshold scales smaller windows by windowPercent", () => {
  const res = resolveThreshold(DEFAULT_AUTO_COMPACT_SETTINGS, {
    provider: "omp",
    model: "deepseek-v4.1-flash-fast",
    contextWindowMaxTokens: 128_000,
  });
  assert.equal(res.threshold, 89_600);
  assert.equal(res.source, "window");
});

test("resolveThreshold falls back to defaultThreshold when window is unknown", () => {
  const res = resolveThreshold(DEFAULT_AUTO_COMPACT_SETTINGS, {
    provider: "opencode",
    model: null,
    contextWindowMaxTokens: null,
  });
  assert.equal(res.threshold, 150_000);
  assert.equal(res.source, "default");
});

test("resolveThreshold disables chats toggled off in the composer", () => {
  const cfg = {
    ...DEFAULT_AUTO_COMPACT_SETTINGS,
    modelLimits: { opus: 220_000 },
  };
  const metadata = { [AUTO_COMPACT_DISABLED_METADATA_KEY]: true };
  assert.equal(isAutoCompactDisabledByThread(metadata), true);
  assert.equal(isAutoCompactDisabledByThread({ [AUTO_COMPACT_DISABLED_METADATA_KEY]: false }), false);
  assert.equal(isAutoCompactDisabledByThread({}), false);

  const off = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    labels: { "autocompact.threshold": "180k" },
    metadata,
  });
  assert.equal(off.threshold, null);
  assert.equal(off.source, "off");
  assert.equal(off.matchedRule, `metadata:${AUTO_COMPACT_DISABLED_METADATA_KEY}`);

  const on = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    metadata: { [AUTO_COMPACT_DISABLED_METADATA_KEY]: null },
  });
  assert.equal(on.threshold, 220_000);
  assert.equal(on.source, "model");
});

test("per-chat threshold metadata overrides labels and model rules but not off states", () => {
  const cfg = {
    ...DEFAULT_AUTO_COMPACT_SETTINGS,
    modelLimits: { opus: 220_000 },
  };
  const metadata = { [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 180_000 };
  assert.equal(getThreadThresholdOverride(metadata), 180_000);
  assert.equal(getThreadThresholdOverride({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 5_000 }), null);
  assert.equal(getThreadThresholdOverride({ [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: "180k" }), null);

  const override = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    labels: { "autocompact.threshold": "200k" },
    metadata,
  });
  assert.equal(override.threshold, 180_000);
  assert.equal(override.source, "thread");
  assert.equal(override.matchedRule, `metadata:${AUTO_COMPACT_THRESHOLD_METADATA_KEY}`);

  const invalidOverride = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    labels: { "autocompact.threshold": "200k" },
    metadata: { [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 5_000 },
  });
  assert.equal(invalidOverride.threshold, 200_000);
  assert.equal(invalidOverride.source, "label");

  const disabled = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    metadata: {
      [AUTO_COMPACT_DISABLED_METADATA_KEY]: true,
      [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 180_000,
    },
  });
  assert.equal(disabled.threshold, null);
  assert.equal(disabled.source, "off");

  const labelOff = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
    labels: { autocompact: "off" },
    metadata,
  });
  assert.equal(labelOff.threshold, null);
  assert.equal(labelOff.source, "off");
});

test("autoCompactLockedReason reports global, excluded-provider, and label locks", () => {
  assert.match(
    autoCompactLockedReason({ enabled: false, provider: "claude", excludedProviders: [] }) ?? "",
    /off in Auto Compact settings/,
  );
  assert.match(
    autoCompactLockedReason({
      enabled: true,
      provider: "codex",
      excludedProviders: ["codex"],
    }) ?? "",
    /provider "codex" is excluded/,
  );
  assert.match(
    autoCompactLockedReason({
      enabled: true,
      provider: "claude",
      excludedProviders: [],
      labels: { autocompact: "off" },
    }) ?? "",
    /autocompact=off label/,
  );
  assert.equal(
    autoCompactLockedReason({ enabled: true, provider: "claude", excludedProviders: [] }),
    null,
  );
});

test("resolveThreshold respects precedence: off label > threshold label > longest model > provider", () => {
  const cfg = {
    ...DEFAULT_AUTO_COMPACT_SETTINGS,
    providerLimits: { claude: 190_000 },
    modelLimits: { opus: 220_000, "opus-5": 240_000 },
  };

  assert.equal(
    resolveThreshold(cfg, {
      provider: "claude",
      model: "claude-opus-5-5",
      labels: { autocompact: "off" },
    }).threshold,
    null,
  );

  assert.equal(
    resolveThreshold(cfg, {
      provider: "claude",
      model: "claude-opus-5-5",
      labels: { "autocompact.threshold": "180k" },
    }).threshold,
    180_000,
  );

  const modelMatch = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-opus-5-5",
  });
  assert.equal(modelMatch.threshold, 240_000);
  assert.equal(modelMatch.source, "model");
  assert.equal(modelMatch.matchedRule, "opus-5");

  const providerMatch = resolveThreshold(cfg, {
    provider: "claude",
    model: "claude-sonnet-5-5",
  });
  assert.equal(providerMatch.threshold, 190_000);
  assert.equal(providerMatch.source, "provider");
});
