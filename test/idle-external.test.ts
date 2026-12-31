import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { quotaHold } from "../server/adapters/quota-command";
import { scheduledAgentIds, scheduledAgentIdsFromPaseo } from "../server/external";

describe("external facts", () => {
  it("reads only active agent-targeted schedules", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "idle-compact-home-"));
    const dir = path.join(home, "schedules");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "active.json"),
      JSON.stringify({ status: "active", target: { type: "agent", agentId: "agent-a" } }),
    );
    await writeFile(
      path.join(dir, "done.json"),
      JSON.stringify({ status: "completed", target: { type: "agent", agentId: "agent-b" } }),
    );
    await writeFile(
      path.join(dir, "new.json"),
      JSON.stringify({ status: "active", target: { type: "new-agent" } }),
    );
    expect([...(await scheduledAgentIds(home))]).toEqual(["agent-a"]);
  });

  it("unions the runtime schedule API with the read-only file fallback", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "idle-compact-home-"));
    const dir = path.join(home, "schedules");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "heartbeat.json"),
      JSON.stringify({ status: "active", target: { type: "agent", agentId: "agent-file" } }),
    );
    const paseo = {
      schedules: {
        list: async () => [
          { status: "active", target: { type: "agent", agentId: "agent-api" } },
          { status: "paused", target: { type: "agent", agentId: "agent-paused" } },
        ],
      },
    };
    expect([...(await scheduledAgentIdsFromPaseo(paseo, home))].sort()).toEqual([
      "agent-api",
      "agent-file",
    ]);
  });

  it("parses routing.hold from the quota command and normalizes provider ids", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "idle-compact-bin-"));
    const script = path.join(dir, "quota.sh");
    await writeFile(
      script,
      '#!/usr/bin/env bash\nprintf \'{"routing":{"hold":["claude","opencode"," ANTIGRAVITY "]}}\'\n',
    );
    await chmod(script, 0o755);
    expect([...(await quotaHold(`${script} --json`))!].sort()).toEqual([
      "antigravity",
      "claude",
      "opencode",
    ]);
    expect(await quotaHold(path.join(dir, "missing") + " --json")).toBeNull();
  });

  it("ignores over_pace holds but keeps exhausted providers", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "idle-compact-bin-"));
    const script = path.join(dir, "quota-status.sh");
    await writeFile(
      script,
      '#!/usr/bin/env bash\nprintf \'{"routing":{"hold":["opencode","claude","antigravity"],"statuses":{"opencode":"over_pace","claude":"exhausted","antigravity":"over_pace"}}}\'\n',
    );
    await chmod(script, 0o755);
    expect([...(await quotaHold(`${script} --json`))!]).toEqual(["claude"]);
  });
});
