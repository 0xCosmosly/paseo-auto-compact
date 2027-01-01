import { describe, expect, it } from "vitest";
import { DEFAULT_AUTO_COMPACT_SETTINGS } from "../shared/settings";
import {
  draftFromSettings,
  effectiveTriggerMinutes,
  parseRulesSafe,
  previewTtlRules,
  validateDraft,
} from "../shared/settings-draft";

describe("settings draft", () => {
  it("round-trips settings and validates cleanly", () => {
    const values = {
      ...DEFAULT_AUTO_COMPACT_SETTINGS,
      maxThresholdCap: 1_000_000,
      providerLimits: { claude: 367_000 },
      modelLimits: { "opencode-go": 367_000 },
      ttlMinutes: { claude: 60, "opencode/opencode-go/deepseek-v4.1-flash": 30 },
      marginMinutes: 10,
      minIdleMinutes: 10,
      maxIdleMinutes: 180,
    };
    const draft = draftFromSettings(values);
    const validation = validateDraft(draft, values);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.value).toEqual(values);
  });

  it("reports inline errors for invalid rows and scalars", () => {
    const draft = draftFromSettings(DEFAULT_AUTO_COMPACT_SETTINGS);
    draft.ttlMinutes = [{ key: "claude", value: "0" }];
    draft.providerLimits = [
      { key: "claude", value: "367k" },
      { key: "CLAUDE", value: "200k" },
    ];
    draft.marginMinutes = "abc";
    const validation = validateDraft(draft, DEFAULT_AUTO_COMPACT_SETTINGS);
    expect(validation.ok).toBe(false);
    expect(validation.errors.ttlMinutes).toEqual({
      key: "errRuleTtlRange",
      params: { key: "claude" },
    });
    expect(validation.errors.providerLimits).toEqual({
      key: "errRuleDuplicate",
      params: { key: "CLAUDE" },
    });
    expect(validation.errors.marginMinutes).toEqual({ key: "errMarginMinutes" });
  });

  it("ignores blank rule rows and rejects missing values", () => {
    expect(parseRulesSafe([{ key: "", value: "" }], "minutes")).toEqual({ ok: true, value: {} });
    const missing = parseRulesSafe([{ key: "claude", value: "" }], "minutes");
    expect(missing).toEqual({
      ok: false,
      error: { key: "errRuleValueRequired", params: { row: 1, key: "claude" } },
    });
  });

  it("computes TTL trigger previews and warnings", () => {
    expect(effectiveTriggerMinutes(30, 10, 10)).toBe(20);
    expect(effectiveTriggerMinutes(15, 10, 10)).toBe(10);
    const rows = previewTtlRules({
      ttlMinutes: { claude: 60, short: 8, stale: 300 },
      marginMinutes: 10,
      minIdleMinutes: 10,
      maxIdleMinutes: 180,
    });
    expect(rows.find((row) => row.key === "claude")).toMatchObject({
      triggerMinutes: 50,
      warning: null,
    });
    expect(rows.find((row) => row.key === "short")).toMatchObject({
      triggerMinutes: 10,
      warning: "ttl-below-margin",
    });
    expect(rows.find((row) => row.key === "stale")).toMatchObject({
      triggerMinutes: 290,
      warning: "stale-before-trigger",
    });
  });
});
