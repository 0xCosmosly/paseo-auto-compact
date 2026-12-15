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
