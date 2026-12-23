/**
 * Pure helpers for the ngrok tunnel used in remote-agent mode.
 *
 * Remote-agent mode: the MCP server (and its embedded bridge) runs in a
 * cloud agent session (e.g. Arena), and ngrok exposes just the bridge
 * port so the Roblox Studio plugin on the user's machine can poll it.
 * `scripts/ngrok-tunnel.mjs` is a thin CLI over these helpers; keeping
 * the logic here makes it unit-testable without a real ngrok binary.
 */

export const NGROK_API_URL = "http://127.0.0.1:4040/api/tunnels";
export const DEFAULT_BRIDGE_PORT = 47321;

export interface NgrokTunnelInfo {
  name: string;
  proto: string;
  publicUrl: string;
  localAddr: string;
}

export interface TunnelConfigInput {
  port: number;
  token?: string;
  domain?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses the ngrok local API payload (`GET /api/tunnels`) defensively:
 * ngrok is an external process, so anything unexpected is skipped
 * rather than trusted.
 */
export function parseNgrokTunnels(payload: unknown): NgrokTunnelInfo[] {
  if (!isRecord(payload) || !Array.isArray(payload.tunnels)) {
    return [];
  }
  const tunnels: NgrokTunnelInfo[] = [];
  for (const entry of payload.tunnels) {
    if (!isRecord(entry)) {
      continue;
    }
    const config = isRecord(entry.config) ? entry.config : {};
    const publicUrl = typeof entry.public_url === "string" ? entry.public_url : "";
    const localAddr = typeof config.addr === "string" ? config.addr : "";
    if (publicUrl === "") {
      continue;
    }
    tunnels.push({
      name: typeof entry.name === "string" ? entry.name : "",
      proto: typeof entry.proto === "string" ? entry.proto : "",
      publicUrl,
      localAddr
    });
  }
  return tunnels;
}

function addrMatchesPort(localAddr: string, port: number): boolean {
  const trimmed = localAddr.trim();
  if (trimmed === String(port)) {
    return true;
  }
  // ngrok reports this as "localhost:47321" or "http://localhost:47321".
  const match = trimmed.match(/:(\d+)\/?$/);
  return match !== null && match[1] === String(port);
}

/**
 * Picks the tunnel for a given local port, preferring https tunnels
 * (what a free ngrok tunnel looks like) over plain http ones.
 */
export function pickTunnelForPort(tunnels: NgrokTunnelInfo[], port: number): NgrokTunnelInfo | null {
  const matching = tunnels.filter((tunnel) => addrMatchesPort(tunnel.localAddr, port));
  if (matching.length === 0) {
    return null;
  }
  return matching.find((tunnel) => tunnel.proto === "https") ?? matching[0] ?? null;
}

/** Argument vector for `ngrok http [--domain <domain>] <port>`. */
export function buildNgrokArgs(input: TunnelConfigInput): string[] {
  const args = ["http"];
  const domain = input.domain?.trim();
  if (domain) {
    args.push("--domain", domain);
  }
  args.push(String(input.port));
  return args;
}

/**
 * Validates tunnel preconditions. Returns a list of human-readable
 * problems (empty when OK). The token rule mirrors loadConfig(): a
 * publicly reachable bridge must never run unauthenticated.
 */
export function validateTunnelConfig(input: TunnelConfigInput): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65_535) {
    errors.push(
      `Invalid bridge port ${input.port}. Set SPEARMINT_BRIDGE_PORT to a port between 1 and 65535 (default ${DEFAULT_BRIDGE_PORT}).`
    );
  }
  if (!input.token || input.token.length === 0) {
    errors.push(
      "SPEARMINT_BRIDGE_TOKEN is not set. A tunneled (public) bridge must require a token — " +
        "generate one with `openssl rand -hex 24`, set it for the Spearmint server, " +
        "and put the same value in the plugin's CONFIG.token before starting the tunnel."
    );
  }
  return errors;
}

export const NGROK_INSTALL_HINTS = [
  "Install ngrok first:",
  "  macOS:   brew install ngrok/ngrok",
  "  Windows: winget install ngrok  (or choco install ngrok)",
  "  Linux:   download from https://ngrok.com/download, or snap install ngrok",
  "Then authenticate once (free account): ngrok config add-authtoken <your-token>",
  "Never commit your ngrok authtoken or ngrok.yml — keep them local."
].join("\n");
