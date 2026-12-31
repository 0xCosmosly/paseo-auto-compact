import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkQuota,
  createQuotaCommandHoldProvider,
} from "../server/adapters/quota-command";

async function fakeQuota(scriptBody: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "pac-quota-"));
  const script = path.join(dir, "quota.sh");
  await writeFile(script, `#!/usr/bin/env bash\n${scriptBody}\n`);
  await chmod(script, 0o755);
  return script;
}

describe("quota-command adapter", () => {
  it("exposes snapshot status, exhausted, and over_pace separately", async () => {
    const script = await fakeQuota(
      `printf '{"routing":{"hold":["opencode","claude","antigravity"],"statuses":{"opencode":"over_pace","claude":"exhausted","antigravity":"over_pace"}}}'`,
    );
    const snapshot = await checkQuota(`${script} --json`);
    expect(snapshot).toMatchObject({
      ok: true,
      exhausted: ["claude"],
      overPace: ["antigravity", "opencode"],
    });
    expect(snapshot.statuses.claude).toBe("exhausted");
  });

  it("reports invalid output and missing command as not ok", async () => {
    const bad = await fakeQuota(`printf 'not json'`);
    const snapshot = await checkQuota(`${bad} --json`);
    expect(snapshot.ok).toBe(false);
    expect(snapshot.error).toMatch(/invalid JSON/);
    const missing = await checkQuota("/definitely/missing --json");
    expect(missing.ok).toBe(false);
  });

  it("blocks exhausted providers, ignores over_pace by default, and can fail closed", async () => {
    const script = await fakeQuota(
      `printf '{"routing":{"hold":["opencode","claude"],"statuses":{"opencode":"over_pace","claude":"exhausted"}}}'`,
    );
    const facts = {
      agentId: "a1",
      provider: "opencode",
      model: null,
      metadata: {},
      labels: {},
    };
    const failing = createQuotaCommandHoldProvider({
      getCommand: async () => "/definitely/missing --json",
      cacheMs: 0,
    });
    expect(await failing.evaluate(facts)).toEqual([]);

    const failClosed = createQuotaCommandHoldProvider({
      getCommand: async () => "/definitely/missing --json",
      getPolicy: async () => ({ failClosed: true }),
      cacheMs: 0,
    });
    expect(await failClosed.evaluate(facts)).toEqual([
      { owner: "quota-command", reason: "quota-unavailable", scope: "compact" },
    ]);

    const strict = createQuotaCommandHoldProvider({
      getCommand: async () => `${script} --json`,
      getPolicy: async () => ({ blockOverPace: true }),
      cacheMs: 0,
    });
    expect(await strict.evaluate(facts)).toEqual([
      { owner: "quota-command", reason: "quota-over-pace", scope: "compact" },
    ]);
    expect(await strict.evaluate({ ...facts, provider: "claude" })).toEqual([
      { owner: "quota-command", reason: "quota-hold", scope: "compact" },
    ]);
  });
});
