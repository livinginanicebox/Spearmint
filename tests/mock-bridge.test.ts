import { beforeEach, describe, expect, it } from "vitest";
import { ConsoleBuffer } from "../src/bridge/ConsoleBuffer.js";
import { MockBridge, simulateLuau } from "../src/bridge/MockBridge.js";
import { SpearmintError } from "../src/errors.js";

describe("simulateLuau", () => {
  it("captures print and warn with literal arguments", () => {
    const result = simulateLuau('print("hello", 42)\nwarn("careful")');
    expect(result.output).toEqual([
      { level: "log", message: "hello 42" },
      { level: "warn", message: "careful" }
    ]);
    expect(result.ignoredStatements).toEqual([]);
    expect(result.simulated).toBe(true);
  });

  it("handles a trailing literal return", () => {
    const result = simulateLuau('print("x")\nreturn "done"');
    expect(result.returnValue).toBe("done");
  });

  it("reports non-literal statements as ignored instead of running them", () => {
    const result = simulateLuau("local part = game.Workspace.Part\npart:Destroy()");
    expect(result.output).toEqual([]);
    expect(result.ignoredStatements).toHaveLength(2);
  });

  it("surfaces error() as a bridge error", () => {
    expect(() => simulateLuau('error("boom")')).toThrowError(/boom/);
  });
});

describe("MockBridge", () => {
  let consoleBuffer: ConsoleBuffer;
  let bridge: MockBridge;

  beforeEach(() => {
    consoleBuffer = new ConsoleBuffer();
    bridge = new MockBridge({ consoleBuffer });
  });

  it("answers ping", async () => {
    const result = (await bridge.execute({ kind: "ping" })) as { ok: boolean; mode: string };
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("mock");
  });

  it("executes simulated Luau and records console output", async () => {
    const result = await bridge.execute({ kind: "execute_luau", code: 'print("from mock")' });
    expect(result).toMatchObject({ simulated: true });
    const entries = consoleBuffer.list();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.message).toBe("from mock");
  });

  it("reads and writes script source", async () => {
    const read = (await bridge.execute({
      kind: "read_script",
      path: "game.ReplicatedStorage.SharedConfig"
    })) as { className: string; source: string };
    expect(read.className).toBe("ModuleScript");
    expect(read.source).toContain("SharedConfig");

    await bridge.execute({
      kind: "write_script",
      path: "game.ReplicatedStorage.SharedConfig",
      source: "return { Answer = 42 }\n"
    });
    const reread = (await bridge.execute({
      kind: "read_script",
      path: "game.ReplicatedStorage.SharedConfig"
    })) as { source: string };
    expect(reread.source).toContain("Answer = 42");
  });

  it("rejects reading a non-script as a script", async () => {
    await expect(bridge.execute({ kind: "read_script", path: "game.Workspace.Baseplate" })).rejects.toThrowError(
      SpearmintError
    );
  });

  it("creates instances with properties and script sources from the Source property", async () => {
    const created = (await bridge.execute({
      kind: "create_instance",
      className: "Script",
      parentPath: "game.ServerScriptService",
      name: "Greeter",
      properties: { Source: 'print("hi")' }
    })) as { path: string; className: string };
    expect(created.path).toBe("game.ServerScriptService.Greeter");

    const read = (await bridge.execute({
      kind: "read_script",
      path: "game.ServerScriptService.Greeter"
    })) as { source: string };
    expect(read.source).toBe('print("hi")');
  });

  it("sets properties including typed values", async () => {
    const result = (await bridge.execute({
      kind: "set_property",
      path: "game.Workspace.Part",
      property: "Anchored",
      value: true
    })) as { property: string; value: unknown };
    expect(result.property).toBe("Anchored");
    expect(result.value).toBe(true);
  });

  it("toggles mock playtest state", async () => {
    const started = (await bridge.execute({ kind: "playtest", action: "start" })) as { state: string };
    expect(started.state).toBe("running");
    const stopped = (await bridge.execute({ kind: "playtest", action: "stop" })) as { state: string };
    expect(stopped.state).toBe("stopped");
  });

  it("returns hierarchy and instance details", async () => {
    const hierarchy = (await bridge.execute({
      kind: "get_hierarchy",
      rootPath: "game.Workspace",
      maxDepth: 1
    })) as { name: string; children: { name: string }[] };
    expect(hierarchy.name).toBe("Workspace");
    expect(hierarchy.children.map((child) => child.name)).toContain("Baseplate");
  });
});
