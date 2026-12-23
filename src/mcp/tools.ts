import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toSpearmintError } from "../errors.js";
import type { BridgeRouter } from "../bridge/BridgeRouter.js";
import type { ConsoleLevel } from "../bridge/ConsoleBuffer.js";

function jsonResult(data: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }]
  };
}

function errorResult(err: unknown): CallToolResult {
  const error = toSpearmintError(err);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: error.toJSON() }, null, 2) }]
  };
}

async function handle(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return jsonResult(await fn());
  } catch (err) {
    return errorResult(err);
  }
}

const pathSchema = z
  .string()
  .min(1)
  .describe('Dotted instance path, e.g. "game.Workspace.Baseplate" (the leading "game." is optional).');

const luaCodeSchema = z.string().min(1).describe("Luau source code to execute in the place.");

const valueSchema = z
  .unknown()
  .describe(
    "JSON value to assign. Primitives are assigned directly; typed values use " +
      '{"__type":"Vector3","x":1,"y":2,"z":3}, {"__type":"Vector2","x":1,"y":2}, ' +
      '{"__type":"Color3","r":1,"g":0.5,"b":0}, {"__type":"UDim2","scaleX":0,"offsetX":100,"scaleY":0,"offsetY":50}, ' +
      'or {"__type":"CFrame","position":{"__type":"Vector3",...}} style objects understood by the plugin.'
  );

export function registerTools(server: McpServer, router: BridgeRouter): void {
  server.registerTool(
    "spearmint_status",
    {
      title: "Spearmint status",
      description:
        "Report Spearmint bridge status: configured/active mode (mock place vs connected Roblox Studio plugin), " +
        "connected plugin clients, bridge address, and pending commands. Call this first when a tool fails to connect.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => handle(async () => router.status())
  );

  server.registerTool(
    "roblox_execute_luau",
    {
      title: "Execute Luau",
      description:
        "Execute Luau code in the active place and return captured output plus the first return value. " +
        "Against a connected Roblox Studio plugin this runs real Luau in Studio. Against the mock bridge only " +
        "print(...)/warn(...) calls with literal arguments and a trailing literal return are simulated; " +
        "all other statements are reported in ignoredStatements.",
      inputSchema: { code: luaCodeSchema },
      annotations: { readOnlyHint: false, openWorldHint: false }
    },
    async ({ code }) => handle(() => router.execute({ kind: "execute_luau", code }))
  );

  server.registerTool(
    "roblox_get_console",
    {
      title: "Get console output",
      description:
        "Return recent console entries captured by Spearmint: output pushed by the Roblox plugin and " +
        "simulated print/warn calls from the mock bridge.",
      inputSchema: {
        limit: z.number().int().min(1).max(1000).optional().describe("Maximum entries to return (most recent last)."),
        level: z.enum(["log", "info", "warn", "error", "output"]).optional().describe("Only return entries of this level.")
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ limit, level }) =>
      handle(async () => router.getConsole({ limit, level: level as ConsoleLevel | undefined }))
  );

  server.registerTool(
    "roblox_clear_console",
    {
      title: "Clear console buffer",
      description: "Clear the Spearmint-captured console buffer. This does not clear the Roblox Studio output window.",
      inputSchema: {},
      annotations: { readOnlyHint: false, openWorldHint: false }
    },
    async () => handle(async () => router.clearConsole())
  );

  server.registerTool(
    "roblox_list_services",
    {
      title: "List services",
      description: "List the top-level services under game (Workspace, Lighting, ServerScriptService, ...).",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => handle(() => router.execute({ kind: "list_services" }))
  );

  server.registerTool(
    "roblox_get_hierarchy",
    {
      title: "Get place hierarchy",
      description:
        "Return the instance hierarchy starting at rootPath (default: the whole game DataModel) as a nested tree " +
        "of names, classes, key properties, and children, up to maxDepth levels deep.",
      inputSchema: {
        rootPath: pathSchema.optional(),
        maxDepth: z.number().int().min(0).max(20).optional().describe("Levels below rootPath to include (default 3).")
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ rootPath, maxDepth }) =>
      handle(() => router.execute({ kind: "get_hierarchy", rootPath, maxDepth }))
  );

  server.registerTool(
    "roblox_list_children",
    {
      title: "List children",
      description: "List the direct children (name, className, path) of the instance at path.",
      inputSchema: { path: pathSchema },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ path }) => handle(() => router.execute({ kind: "list_children", path }))
  );

  server.registerTool(
    "roblox_get_instance",
    {
      title: "Inspect instance",
      description:
        "Inspect one instance: its class, path, enumerated properties, direct children, and (for scripts) a source preview.",
      inputSchema: { path: pathSchema },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ path }) => handle(() => router.execute({ kind: "get_instance", path }))
  );

  server.registerTool(
    "roblox_search_instances",
    {
      title: "Search instances",
      description:
        "Search instances under rootPath whose name contains query (case-insensitive), optionally restricted to an exact className.",
      inputSchema: {
        query: z.string().min(1).describe("Substring to match against instance names."),
        className: z.string().min(1).optional().describe("Exact class name filter, e.g. \"Part\" or \"Script\"."),
        rootPath: pathSchema.optional(),
        limit: z.number().int().min(1).max(500).optional().describe("Maximum results (default 100).")
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ query, className, rootPath, limit }) =>
      handle(() => router.execute({ kind: "search_instances", query, className, rootPath, limit }))
  );

  server.registerTool(
    "roblox_set_property",
    {
      title: "Set instance property",
      description:
        "Set one property on the instance at path. Use property \"Name\" to rename, or \"Source\" on a script to " +
        "replace its Luau source. Typed values such as Vector3/Color3/UDim2 are encoded as " +
        "{\"__type\":\"Vector3\",\"x\":1,\"y\":2,\"z\":3} objects (see the value schema).",
      inputSchema: {
        path: pathSchema,
        property: z.string().min(1).describe('Property name, e.g. "Anchored", "Position", "Name", "Source".'),
        value: valueSchema
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async ({ path, property, value }) =>
      handle(() => router.execute({ kind: "set_property", path, property, value }))
  );

  server.registerTool(
    "roblox_create_instance",
    {
      title: "Create instance",
      description:
        "Create a new instance of className under parentPath (default: game). Optionally set its name and initial " +
        "properties. Sibling names must be unique so dotted paths stay unambiguous.",
      inputSchema: {
        className: z.string().min(1).describe('Roblox class name, e.g. "Part", "Script", "Folder".'),
        parentPath: pathSchema.optional(),
        name: z.string().min(1).optional().describe("Instance Name (defaults to the class name). Must not contain \".\" or \"/\"."),
        properties: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Initial properties to assign after creation, using the same value encoding as roblox_set_property.")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async ({ className, parentPath, name, properties }) =>
      handle(() => router.execute({ kind: "create_instance", className, parentPath, name, properties }))
  );

  server.registerTool(
    "roblox_delete_instance",
    {
      title: "Delete instance",
      description:
        "Delete the instance at path (and its subtree). The game DataModel root cannot be deleted. In a real " +
        "place this destroys the instance; there is no undo at the bridge level.",
      inputSchema: { path: pathSchema },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
    },
    async ({ path }) => handle(() => router.execute({ kind: "delete_instance", path }))
  );

  server.registerTool(
    "roblox_move_instance",
    {
      title: "Move instance",
      description:
        "Reparent the instance at path under newParentPath. Moving an instance into itself or its own subtree is rejected.",
      inputSchema: {
        path: pathSchema,
        newParentPath: pathSchema.describe("Destination parent path, e.g. \"game.Workspace\".")
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
    },
    async ({ path, newParentPath }) =>
      handle(() => router.execute({ kind: "move_instance", path, newParentPath }))
  );

  server.registerTool(
    "roblox_list_scripts",
    {
      title: "List scripts",
      description:
        "List every Script, LocalScript, and ModuleScript under rootPath (default: the whole place) with name, class, and path.",
      inputSchema: { rootPath: pathSchema.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ rootPath }) => handle(() => router.execute({ kind: "list_scripts", rootPath }))
  );

  server.registerTool(
    "roblox_read_script",
    {
      title: "Read script source",
      description: "Read the full Luau Source of the Script/LocalScript/ModuleScript at path.",
      inputSchema: { path: pathSchema },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async ({ path }) => handle(() => router.execute({ kind: "read_script", path }))
  );

  server.registerTool(
    "roblox_write_script",
    {
      title: "Write script source",
      description:
        "Replace the Luau Source of the Script/LocalScript/ModuleScript at path. This overwrites the previous " +
        "source entirely; read it first with roblox_read_script if you need to preserve it.",
      inputSchema: {
        path: pathSchema,
        source: z.string().describe("Complete new Luau source for the script.")
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
    },
    async ({ path, source }) => handle(() => router.execute({ kind: "write_script", path, source }))
  );

  server.registerTool(
    "spearmint_playtest",
    {
      title: "Control playtest",
      description:
        "Start, stop, or inspect a playtest. Against the mock bridge this only toggles a simulated state flag. " +
        "Against the live Roblox plugin it reports whether playtest control is available from the plugin API " +
        "(the current plugin build returns an unsupported result; use Studio's Play button).",
      inputSchema: {
        action: z.enum(["start", "stop", "status"]).describe("Playtest action to perform.")
      },
      annotations: { readOnlyHint: false, openWorldHint: false }
    },
    async ({ action }) => handle(() => router.execute({ kind: "playtest", action }))
  );
}
