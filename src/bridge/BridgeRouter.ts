import { SpearmintError } from "../errors.js";
import type { SpearmintConfig } from "../config.js";
import { SPEARMINT_VERSION } from "../version.js";
import type { BridgeServer } from "./BridgeServer.js";
import type { ConsoleBuffer, ConsoleQuery } from "./ConsoleBuffer.js";
import type { MockBridge } from "./MockBridge.js";
import type { BridgeCommand } from "./types.js";

export type ActiveBridgeMode = "mock" | "roblox";

export interface BridgeStatus {
  server: string;
  version: string;
  configuredMode: SpearmintConfig["mode"];
  activeMode: ActiveBridgeMode;
  modeSource: string;
  /** True when a public (ngrok) bridge URL is configured — remote-agent mode. */
  remoteAgentMode: boolean;
  /** Public bridge URL (e.g. ngrok) the Studio plugin should poll, if any. */
  publicBridgeUrl: string | null;
  robloxConnected: boolean;
  connectedClients: ReturnType<BridgeServer["listClients"]>;
  bridge: {
    host: string;
    port: number | null;
    queuedCommands: number | null;
    pendingCommands: number | null;
  };
  commandTimeoutMs: number;
  timestamp: string;
}

/**
 * Decides, per command, whether to talk to the connected Roblox Studio
 * plugin or to the in-memory mock place.
 *
 * - `mock`   → always the mock place.
 * - `roblox` → always the plugin; throws NOT_CONNECTED when absent.
 * - `auto`   → the plugin when a client has polled recently, else the mock.
 */
export class BridgeRouter {
  private readonly config: SpearmintConfig;
  private readonly server: BridgeServer;
  private readonly mock: MockBridge;
  private readonly consoleBuffer: ConsoleBuffer;

  constructor(deps: {
    config: SpearmintConfig;
    server: BridgeServer;
    mock: MockBridge;
    consoleBuffer: ConsoleBuffer;
  }) {
    this.config = deps.config;
    this.server = deps.server;
    this.mock = deps.mock;
    this.consoleBuffer = deps.consoleBuffer;
  }

  get mockBridge(): MockBridge {
    return this.mock;
  }

  resolveActiveMode(): ActiveBridgeMode {
    if (this.config.mode === "mock") {
      return "mock";
    }
    if (this.config.mode === "roblox") {
      return "roblox";
    }
    return this.server.hasConnectedClients() ? "roblox" : "mock";
  }

  async execute(command: BridgeCommand): Promise<unknown> {
    const activeMode = this.resolveActiveMode();
    if (activeMode === "mock") {
      return this.mock.execute(command);
    }
    if (!this.server.hasConnectedClients()) {
      throw new SpearmintError(
        "NOT_CONNECTED",
        "SPEARMINT_MODE=roblox requires the Spearmint plugin running in Roblox Studio. " +
          "Open Studio, enable the Spearmint plugin, and check spearmint_status — or use SPEARMINT_MODE=auto/mock to work against the mock place."
      );
    }
    return this.server.enqueueCommand(command, this.config.commandTimeoutMs);
  }

  status(): BridgeStatus {
    const stats = this.server.stats();
    const address = this.server.boundAddress;
    const activeMode = this.resolveActiveMode();
    return {
      server: "spearmint",
      version: SPEARMINT_VERSION,
      configuredMode: this.config.mode,
      activeMode,
      modeSource:
        this.config.mode === "auto"
          ? activeMode === "roblox"
            ? "plugin connected"
            : "no plugin connected, using mock place"
          : `forced by SPEARMINT_MODE=${this.config.mode}`,
      remoteAgentMode: Boolean(this.config.publicUrl),
      publicBridgeUrl: this.config.publicUrl ?? null,
      robloxConnected: this.server.hasConnectedClients(),
      connectedClients: this.server.listClients(),
      bridge: {
        host: address?.host ?? this.config.bridgeHost,
        port: address?.port ?? null,
        queuedCommands: stats.queuedCommands,
        pendingCommands: stats.pendingCommands
      },
      commandTimeoutMs: this.config.commandTimeoutMs,
      timestamp: new Date().toISOString()
    };
  }

  getConsole(query: ConsoleQuery = {}): { count: number; entries: ReturnType<ConsoleBuffer["list"]> } {
    const entries = this.consoleBuffer.list(query);
    return { count: entries.length, entries };
  }

  clearConsole(): { cleared: number } {
    return { cleared: this.consoleBuffer.clear() };
  }
}
