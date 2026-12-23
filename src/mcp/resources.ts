import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toSpearmintError } from "../errors.js";
import type { BridgeRouter } from "../bridge/BridgeRouter.js";

function jsonResource(uri: string, data: unknown): {
  contents: { uri: string; mimeType: string; text: string }[];
} {
  return {
    contents: [
      {
        uri,
        mimeType: "application/json",
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

async function safeJson(
  uri: string,
  work: () => Promise<unknown> | unknown
): Promise<ReturnType<typeof jsonResource>> {
  try {
    return jsonResource(uri, await work());
  } catch (err) {
    // A failed resource read should still return readable content rather
    // than a transport-level error, so clients can display the reason.
    return jsonResource(uri, { error: toSpearmintError(err).toJSON() });
  }
}

export function registerResources(server: McpServer, router: BridgeRouter): void {
  server.registerResource(
    "spearmint_status",
    "spearmint://status",
    {
      title: "Spearmint status",
      description: "Bridge mode, connected Roblox Studio plugin clients, and queue stats.",
      mimeType: "application/json"
    },
    async (uri) => safeJson(uri.toString(), () => router.status())
  );

  server.registerResource(
    "spearmint_console",
    "spearmint://console",
    {
      title: "Spearmint console",
      description: "Most recent console entries captured from the mock bridge and the Roblox plugin.",
      mimeType: "application/json"
    },
    async (uri) => safeJson(uri.toString(), () => router.getConsole({ limit: 100 }))
  );

  server.registerResource(
    "place_hierarchy",
    "spearmint://place/hierarchy",
    {
      title: "Place hierarchy",
      description: "Nested instance tree of the active place (depth-limited).",
      mimeType: "application/json"
    },
    async (uri) =>
      safeJson(uri.toString(), () => router.execute({ kind: "get_hierarchy", maxDepth: 5 }))
  );

  server.registerResource(
    "place_services",
    "spearmint://place/services",
    {
      title: "Place services",
      description: "Top-level services under game.",
      mimeType: "application/json"
    },
    async (uri) => safeJson(uri.toString(), () => router.execute({ kind: "list_services" }))
  );

  server.registerResource(
    "place_scripts",
    "spearmint://place/scripts",
    {
      title: "Place scripts",
      description: "Every Script, LocalScript, and ModuleScript in the active place.",
      mimeType: "application/json"
    },
    async (uri) => safeJson(uri.toString(), () => router.execute({ kind: "list_scripts" }))
  );

  const instanceTemplate = new ResourceTemplate("spearmint://instance/{path}", { list: undefined });
  server.registerResource(
    "place_instance",
    instanceTemplate,
    {
      title: "Instance detail",
      description:
        'Detail for one instance, e.g. spearmint://instance/game.Workspace.Baseplate (dots are fine; URL-encode "/" if you use slashes).',
      mimeType: "application/json"
    },
    async (uri, variables) => {
      const rawPath = Array.isArray(variables.path) ? variables.path[0] : variables.path;
      const path = decodeURIComponent(String(rawPath ?? ""));
      return safeJson(uri.toString(), () => router.execute({ kind: "get_instance", path }));
    }
  );
}
