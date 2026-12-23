import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SPEARMINT_PACKAGE_NAME, SPEARMINT_VERSION } from "../version.js";
import type { BridgeRouter } from "../bridge/BridgeRouter.js";
import { registerResources } from "./resources.js";
import { registerTools } from "./tools.js";

function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "inspect_roblox_place",
    {
      title: "Inspect a Roblox place",
      description:
        "Guides the model through surveying a Roblox place with Spearmint: status, hierarchy, scripts, and console.",
      argsSchema: {
        focus: z
          .string()
          .optional()
          .describe("Optional area to focus on, such as a service name or a question about the place.")
      }
    },
    async ({ focus }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Inspect the Roblox place connected through Spearmint.",
              focus ? `Focus area: ${focus}` : "",
              "",
              "Steps:",
              "1. Call spearmint_status to learn whether you are talking to the mock place or a live Roblox Studio plugin.",
              "2. Call roblox_get_hierarchy (maxDepth 3-5) and roblox_list_scripts to map the place.",
              "3. Read any script that looks relevant with roblox_read_script.",
              "4. Check roblox_get_console and spearmint://console for recent output or errors.",
              "5. Summarise the place structure, the scripts that exist, and anything that looks broken or unfinished.",
              "Do not modify the place unless I ask you to."
            ]
              .filter((line) => line !== "")
              .join("\n")
          }
        }
      ]
    })
  );
}

export function createSpearmintServer(router: BridgeRouter): McpServer {
  const server = new McpServer(
    { name: SPEARMINT_PACKAGE_NAME, version: SPEARMINT_VERSION },
    { capabilities: { logging: {} } }
  );
  registerTools(server, router);
  registerResources(server, router);
  registerPrompts(server);
  return server;
}
