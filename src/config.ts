import { SpearmintError } from "./errors.js";
import type { LogLevel } from "./logger.js";

export type SpearmintMode = "auto" | "mock" | "roblox";

export interface SpearmintConfig {
  mode: SpearmintMode;
  bridgeHost: string;
  bridgePort: number;
  bridgeToken?: string;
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
  commandTimeoutMs: 10_000,
  pollTimeoutMs: 25_000,
  logLevel: "info",
  maxConsoleEntries: 500
};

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
  return {
    mode: parseMode(env.SPEARMINT_MODE),
    bridgeHost: env.SPEARMINT_BRIDGE_HOST?.trim() || DEFAULT_CONFIG.bridgeHost,
    bridgePort,
    bridgeToken: token && token.length > 0 ? token : undefined,
    commandTimeoutMs,
    pollTimeoutMs,
    logLevel: parseLogLevel(env.SPEARMINT_LOG_LEVEL),
    maxConsoleEntries: DEFAULT_CONFIG.maxConsoleEntries
  };
}
