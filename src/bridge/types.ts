/**
 * Wire protocol between the MCP server and the Roblox Studio plugin.
 *
 * The plugin long-polls `GET /poll`, receives one envelope at a time,
 * executes it in Studio, and posts the outcome to `POST /result`.
 * The same command union is dispatched against the in-memory mock
 * place when no plugin is connected (or when mock mode is forced).
 */

export type BridgeCommand =
  | { kind: "ping" }
  | { kind: "execute_luau"; code: string }
  | { kind: "get_hierarchy"; rootPath?: string; maxDepth?: number }
  | { kind: "get_instance"; path: string }
  | { kind: "list_children"; path: string }
  | { kind: "list_services" }
  | { kind: "search_instances"; query: string; className?: string; rootPath?: string; limit?: number }
  | { kind: "set_property"; path: string; property: string; value: unknown }
  | { kind: "create_instance"; className: string; parentPath?: string; name?: string; properties?: Record<string, unknown> }
  | { kind: "delete_instance"; path: string }
  | { kind: "move_instance"; path: string; newParentPath: string }
  | { kind: "read_script"; path: string }
  | { kind: "write_script"; path: string; source: string }
  | { kind: "list_scripts"; rootPath?: string }
  | { kind: "playtest"; action: "start" | "stop" | "status" };

export interface BridgeCommandEnvelope {
  id: string;
  command: BridgeCommand;
  issuedAt: string;
}

export interface BridgeResultEnvelope {
  clientId: string;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface BridgeClientInfo {
  clientId: string;
  connectedAt: string;
  lastSeenAt: string;
  pluginVersion?: string;
  placeId?: string;
  placeName?: string;
}

export interface InstanceSummary {
  name: string;
  className: string;
  path: string;
}

export interface InstanceTreeNode extends InstanceSummary {
  properties: Record<string, unknown>;
  children: InstanceTreeNode[];
  childCount: number;
}

export interface InstanceDetail extends InstanceSummary {
  properties: Record<string, unknown>;
  children: InstanceSummary[];
  childCount: number;
  sourcePreview?: string | null;
}
