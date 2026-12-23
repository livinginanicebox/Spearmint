#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { BridgeRouter } from "./bridge/BridgeRouter.js";
import { BridgeServer } from "./bridge/BridgeServer.js";
import { ConsoleBuffer } from "./bridge/ConsoleBuffer.js";
import { MockBridge } from "./bridge/MockBridge.js";
import { loadConfig } from "./config.js";
import { toSpearmintError } from "./errors.js";
import { logger, setLogLevel } from "./logger.js";
import { createSpearmintServer } from "./mcp/createServer.js";
import { SPEARMINT_VERSION } from "./version.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  setLogLevel(config.logLevel);

  const consoleBuffer = new ConsoleBuffer(config.maxConsoleEntries);
  const mockBridge = new MockBridge({ consoleBuffer });
  const bridgeServer = new BridgeServer({
    host: config.bridgeHost,
    port: config.bridgePort,
    token: config.bridgeToken,
    pollTimeoutMs: config.pollTimeoutMs,
    defaultCommandTimeoutMs: config.commandTimeoutMs,
    consoleBuffer
  });
  const router = new BridgeRouter({
    config,
    server: bridgeServer,
    mock: mockBridge,
    consoleBuffer
  });

  let boundPort: number;
  try {
    const bound = await bridgeServer.start();
    boundPort = bound.port;
  } catch (err) {
    const error = toSpearmintError(err);
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    logger.error(
      code === "EADDRINUSE"
        ? `Spearmint bridge port ${config.bridgePort} is already in use. Another Spearmint server may be running, or set SPEARMINT_BRIDGE_PORT to a free port.`
        : `Failed to start Spearmint bridge: ${error.message}`,
      { code: error.code }
    );
    process.exit(1);
  }

  const server = createSpearmintServer(router);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info("Spearmint MCP server ready", {
    version: SPEARMINT_VERSION,
    mode: config.mode,
    bridgeHost: config.bridgeHost,
    bridgePort: boundPort,
    bridgeTokenConfigured: Boolean(config.bridgeToken),
    publicBridgeUrl: config.publicUrl ?? null,
    remoteAgentMode: Boolean(config.publicUrl)
  });

  if (config.publicUrl) {
    logger.warn(
      "Remote-agent mode: bridge is reachable at a public URL. Point the Studio plugin's CONFIG.bridgeUrl at it; the bridge token is enforced."
    );
  }

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info("Shutting down Spearmint", { signal });
    void (async () => {
      try {
        await server.close();
      } catch (err) {
        logger.warn("Error closing MCP server", { error: toSpearmintError(err).message });
      }
      try {
        await bridgeServer.stop();
      } catch (err) {
        logger.warn("Error stopping bridge", { error: toSpearmintError(err).message });
      }
      process.exit(0);
    })();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  const error = toSpearmintError(err);
  // stderr only — stdout belongs to the MCP transport.
  process.stderr.write(`[spearmint] Fatal: ${error.code} ${error.message}\n`);
  process.exit(1);
});
