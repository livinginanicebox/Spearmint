import { SpearmintError } from "./errors.js";
import type { LogLevel } from "./logger.js";

export type SpearmintMode = "auto" | "mock" | "roblox";

export interface SpearmintConfig {
  mode: SpearmintMode;
  bridgeHost: string;
  bridgePort: number;
  bridgeToken?: string;
  /**
   * Public URL at which the bridge is reachable (typically the ngrok
   * tunnel URL a cloud/agent session is serving the plugin from).
   * Informational for status reporting — setting it means the bridge is
   * internet-facing, so a bridge token becomes mandatory.
   */
  publicUrl?: string;
  commandTimeoutMs: number;
  pollTimeoutMs: number;
  logLevel: LogLevel;
  maxConsoleEntries: number;
}

export const DEFAULT_CONFIG: SpearmintConfig = {
  mode: "auto",
  bridgeHost: "127.0.0.1",
  bridgePort: 47321,
  bridgeToken: undefined,
  publicUrl: undefined,
  commandTimeoutMs: 10_000,
  pollTimeoutMs: 25_000,
  logLevel: "info",
  maxConsoleEntries: 500
};

/** True for loopback bind addresses that are not reachable from the internet. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized === "[::1]" ||
    normalized.startsWith("127.")
  );
}

function parsePublicUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `SPEARMINT_PUBLIC_URL must be a valid URL (e.g. https://abc123.ngrok-free.app), got "${trimmed}"`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `SPEARMINT_PUBLIC_URL must use http or https, got "${trimmed}"`
    );
  }
  return trimmed.replace(/\/+$/, "");
}

function parseIntEnv(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new SpearmintError("INVALID_ARGUMENT", `${name} must be an integer, got "${raw}"`);
  }
  return value;
}

function parseMode(raw: string | undefined): SpearmintMode {
  if (raw === undefined || raw === "") {
    return DEFAULT_CONFIG.mode;
  }
  if (raw === "auto" || raw === "mock" || raw === "roblox") {
    return raw;
  }
  throw new SpearmintError(
    "INVALID_ARGUMENT",
    `SPEARMINT_MODE must be "auto", "mock", or "roblox", got "${raw}"`
  );
}

function parseLogLevel(raw: string | undefined): LogLevel {
  if (raw === undefined || raw === "") {
    return DEFAULT_CONFIG.logLevel;
  }
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  throw new SpearmintError(
    "INVALID_ARGUMENT",
    `SPEARMINT_LOG_LEVEL must be "debug", "info", "warn", or "error", got "${raw}"`
  );
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SpearmintConfig {
  const bridgePort = parseIntEnv("SPEARMINT_BRIDGE_PORT", env.SPEARMINT_BRIDGE_PORT, DEFAULT_CONFIG.bridgePort);
  if (bridgePort < 0 || bridgePort > 65_535) {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `SPEARMINT_BRIDGE_PORT must be between 0 and 65535, got ${bridgePort}`
    );
  }

  const commandTimeoutMs = parseIntEnv(
    "SPEARMINT_COMMAND_TIMEOUT_MS",
    env.SPEARMINT_COMMAND_TIMEOUT_MS,
    DEFAULT_CONFIG.commandTimeoutMs
  );
  if (commandTimeoutMs <= 0) {
    throw new SpearmintError("INVALID_ARGUMENT", "SPEARMINT_COMMAND_TIMEOUT_MS must be positive");
  }

  const pollTimeoutMs = parseIntEnv(
    "SPEARMINT_POLL_TIMEOUT_MS",
    env.SPEARMINT_POLL_TIMEOUT_MS,
    DEFAULT_CONFIG.pollTimeoutMs
  );
  if (pollTimeoutMs <= 0) {
    throw new SpearmintError("INVALID_ARGUMENT", "SPEARMINT_POLL_TIMEOUT_MS must be positive");
  }

  const token = env.SPEARMINT_BRIDGE_TOKEN;
  const bridgeToken = token && token.length > 0 ? token : undefined;
  const bridgeHost = env.SPEARMINT_BRIDGE_HOST?.trim() || DEFAULT_CONFIG.bridgeHost;
  const publicUrl = parsePublicUrl(env.SPEARMINT_PUBLIC_URL);

  // The bridge executes Luau in Roblox Studio. The moment it is reachable
  // from the public internet — via an ngrok tunnel (SPEARMINT_PUBLIC_URL)
  // or a non-loopback bind — an unauthenticated bridge is a remote
  // code-execution endpoint, so refuse to run without a token.
  if (!bridgeToken && publicUrl) {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      "SPEARMINT_BRIDGE_TOKEN is required when SPEARMINT_PUBLIC_URL is set: a publicly reachable bridge must not run unauthenticated. Generate one (e.g. `openssl rand -hex 24`) and set the same value in the plugin's CONFIG.token."
    );
  }
  if (!bridgeToken && !isLoopbackHost(bridgeHost)) {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `SPEARMINT_BRIDGE_TOKEN is required when SPEARMINT_BRIDGE_HOST (${bridgeHost}) is not a loopback address.`
    );
  }

  return {
    mode: parseMode(env.SPEARMINT_MODE),
    bridgeHost,
    bridgePort,
    bridgeToken,
    publicUrl,
    commandTimeoutMs,
    pollTimeoutMs,
    logLevel: parseLogLevel(env.SPEARMINT_LOG_LEVEL),
    maxConsoleEntries: DEFAULT_CONFIG.maxConsoleEntries
  };
}
