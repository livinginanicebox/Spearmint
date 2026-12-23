import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BridgeRouter } from "../src/bridge/BridgeRouter.js";
import { BridgeServer } from "../src/bridge/BridgeServer.js";
import { ConsoleBuffer } from "../src/bridge/ConsoleBuffer.js";
import { MockBridge } from "../src/bridge/MockBridge.js";
import { loadConfig } from "../src/config.js";
import { createSpearmintServer } from "../src/mcp/createServer.js";

const EXPECTED_TOOLS = [
  "spearmint_status",
  "roblox_execute_luau",
  "roblox_get_console",
  "roblox_clear_console",
  "roblox_list_services",
  "roblox_get_hierarchy",
  "roblox_list_children",
  "roblox_get_instance",
  "roblox_search_instances",
  "roblox_set_property",
  "roblox_create_instance",
  "roblox_delete_instance",
  "roblox_move_instance",
  "roblox_list_scripts",
  "roblox_read_script",
  "roblox_write_script",
  "spearmint_playtest"
];

interface Harness {
  client: Client;
  close: () => Promise<void>;
}

const harnesses: Harness[] = [];

async function connectClient(): Promise<Harness> {
  const config = loadConfig({ SPEARMINT_MODE: "mock", SPEARMINT_BRIDGE_PORT: "0" });
  const consoleBuffer = new ConsoleBuffer();
  const server = new BridgeServer({
    host: "127.0.0.1",
    port: 0,
    pollTimeoutMs: 200,
    defaultCommandTimeoutMs: 2_000,
    consoleBuffer
  });
  const router = new BridgeRouter({
    config,
    server,
    mock: new MockBridge({ consoleBuffer }),
    consoleBuffer
  });
  const mcpServer = createSpearmintServer(router);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "spearmint-test-client", version: "0.0.0" });
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  const harness: Harness = {
    client,
    close: async () => {
      await client.close();
      await mcpServer.close();
    }
  };
  harnesses.push(harness);
  return harness;
}

function parseToolText(result: unknown): Record<string, unknown> {
  const content = (result as { content: unknown }).content as { type: string; text: string }[];
  const first = content[0];
  if (!first || first.type !== "text") {
    throw new Error(`Expected a text tool result, got ${JSON.stringify(result)}`);
  }
  return JSON.parse(first.text) as Record<string, unknown>;
}

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.close();
  }
});

describe("Spearmint MCP server (in-memory transport, mock bridge)", () => {
  it("registers every expected tool", async () => {
    const { client } = await connectClient();
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const expected of EXPECTED_TOOLS) {
      expect(names, `missing tool ${expected}`).toContain(expected);
    }
  });

  it("lists resources and the prompt", async () => {
    const { client } = await connectClient();
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri);
    expect(uris).toContain("spearmint://status");
    expect(uris).toContain("spearmint://console");
    expect(uris).toContain("spearmint://place/hierarchy");

    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toContain("inspect_roblox_place");
  });

  it("reports mock status and executes simulated Luau end-to-end", async () => {
    const { client } = await connectClient();

    const status = parseToolText(await client.callTool({ name: "spearmint_status", arguments: {} }));
    expect(status["activeMode"]).toBe("mock");
    expect(status["remoteAgentMode"]).toBe(false);
    expect(status["publicBridgeUrl"]).toBeNull();

    const executed = parseToolText(
      await client.callTool({
        name: "roblox_execute_luau",
        arguments: { code: 'print("hello from test")' }
      })
    );
    expect(executed["simulated"]).toBe(true);
    expect(executed["output"]).toEqual([{ level: "log", message: "hello from test" }]);

    const consoleResult = parseToolText(await client.callTool({ name: "roblox_get_console", arguments: {} }));
    expect(consoleResult["count"]).toBe(1);
  });

  it("drives the mock place through create/inspect/search/write/delete tools", async () => {
    const { client } = await connectClient();

    const created = parseToolText(
      await client.callTool({
        name: "roblox_create_instance",
        arguments: {
          className: "Script",
          parentPath: "game.ServerScriptService",
          name: "TestScript",
          properties: { Source: 'print("seeded")' }
        }
      })
    );
    expect(created["path"]).toBe("game.ServerScriptService.TestScript");

    const read = parseToolText(
      await client.callTool({ name: "roblox_read_script", arguments: { path: "game.ServerScriptService.TestScript" } })
    );
    expect(read["source"]).toBe('print("seeded")');

    await client.callTool({
      name: "roblox_write_script",
      arguments: { path: "game.ServerScriptService.TestScript", source: 'print("updated")' }
    });
    const reread = parseToolText(
      await client.callTool({ name: "roblox_read_script", arguments: { path: "game.ServerScriptService.TestScript" } })
    );
    expect(reread["source"]).toBe('print("updated")');

    const search = parseToolText(
      await client.callTool({ name: "roblox_search_instances", arguments: { query: "TestScript" } })
    );
    expect(search["count"]).toBe(1);

    const deleted = parseToolText(
      await client.callTool({ name: "roblox_delete_instance", arguments: { path: "game.ServerScriptService.TestScript" } })
    );
    expect(deleted["deleted"]).toBe(true);
  });

  it("returns a structured error for a missing instance instead of crashing", async () => {
    const { client } = await connectClient();
    const result = await client.callTool({
      name: "roblox_get_instance",
      arguments: { path: "game.Workspace.DoesNotExist" }
    });
    expect(result.isError).toBe(true);
    const parsed = parseToolText(result);
    expect(parsed["error"]).toMatchObject({ code: "NOT_FOUND" });
  });

  it("reads resources from the router", async () => {
    const { client } = await connectClient();
    const status = await client.readResource({ uri: "spearmint://status" });
    const first = status.contents[0] as { text: string } | undefined;
    expect(first?.text).toBeDefined();
    expect(JSON.parse(first?.text ?? "{}")).toMatchObject({ activeMode: "mock" });

    const instance = await client.readResource({ uri: "spearmint://instance/game.Workspace.Baseplate" });
    const instanceText = (instance.contents[0] as { text: string }).text;
    expect(JSON.parse(instanceText)).toMatchObject({ name: "Baseplate", className: "Part" });
  });
});
