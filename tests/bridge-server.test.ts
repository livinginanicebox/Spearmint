import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeServer } from "../src/bridge/BridgeServer.js";
import { ConsoleBuffer } from "../src/bridge/ConsoleBuffer.js";

interface StartedBridge {
  server: BridgeServer;
  consoleBuffer: ConsoleBuffer;
  baseUrl: string;
}

const running: StartedBridge[] = [];

async function startBridge(options: { token?: string } = {}): Promise<StartedBridge> {
  const consoleBuffer = new ConsoleBuffer();
  const server = new BridgeServer({
    host: "127.0.0.1",
    port: 0,
    token: options.token,
    pollTimeoutMs: 200,
    defaultCommandTimeoutMs: 2_000,
    consoleBuffer
  });
  const bound = await server.start();
  const started: StartedBridge = { server, consoleBuffer, baseUrl: `http://127.0.0.1:${bound.port}` };
  running.push(started);
  return started;
}

/** Simulates one long-poll cycle of the Roblox Studio plugin. */
async function pollOnce(
  baseUrl: string,
  clientId: string,
  headers: Record<string, string> = {}
): Promise<{ id: string; command: { kind: string } } | null> {
  const res = await fetch(`${baseUrl}/poll?clientId=${clientId}&version=test-1.0`, { headers });
  if (res.status === 204) {
    return null;
  }
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; command: { kind: string } };
}

afterEach(async () => {
  while (running.length > 0) {
    await running.pop()?.server.stop();
  }
});

describe("BridgeServer", () => {
  beforeEach(async () => {
    while (running.length > 0) {
      await running.pop()?.server.stop();
    }
  });

  it("delivers an enqueued command to a polling plugin and resolves with its result", async () => {
    const { server, baseUrl } = await startBridge();

    const resultPromise = server.enqueueCommand({ kind: "ping" });
    const envelope = await pollOnce(baseUrl, "test-client-1");
    expect(envelope).not.toBeNull();
    expect(envelope?.command.kind).toBe("ping");
    expect(server.hasConnectedClients()).toBe(true);
    expect(server.listClients()[0]?.clientId).toBe("test-client-1");

    const postRes = await fetch(`${baseUrl}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "test-client-1", id: envelope?.id, ok: true, result: { pong: true } })
    });
    expect(postRes.status).toBe(200);
    await expect(resultPromise).resolves.toEqual({ pong: true });
  });

  it("supports the external POST /command flow used by other local tooling", async () => {
    const { baseUrl } = await startBridge();

    const responder = (async () => {
      const envelope = await pollOnce(baseUrl, "test-client-2");
      if (!envelope) {
        throw new Error("expected a command envelope");
      }
      expect(envelope.command.kind).toBe("ping");
      await fetch(`${baseUrl}/result`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "test-client-2", id: envelope.id, ok: true, result: "pong" })
      });
    })();

    const res = await fetch(`${baseUrl}/command`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: { kind: "ping" } })
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true, result: "pong" });
    await responder;
  });

  it("propagates plugin errors to the caller", async () => {
    const { server, baseUrl } = await startBridge();
    const resultPromise = server.enqueueCommand({ kind: "execute_luau", code: "???" });
    // Attach the rejection assertion before posting the result so the
    // rejection is never momentarily unhandled.
    const assertion = expect(resultPromise).rejects.toThrowError(/Luau syntax error/);
    const envelope = await pollOnce(baseUrl, "test-client-3");
    await fetch(`${baseUrl}/result`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: "test-client-3",
        id: envelope?.id,
        ok: false,
        error: "Luau syntax error near line 1"
      })
    });
    await assertion;
  });

  it("times out when no plugin answers", async () => {
    const { server } = await startBridge();
    await expect(server.enqueueCommand({ kind: "ping" }, 60)).rejects.toThrowError(/did not answer/);
    expect(server.stats().pendingCommands).toBe(0);
    expect(server.stats().queuedCommands).toBe(0);
  });

  it("records console entries pushed by the plugin", async () => {
    const { baseUrl, consoleBuffer } = await startBridge();
    const res = await fetch(`${baseUrl}/console`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "test-client-4", level: "warn", message: "plugin says hi" })
    });
    expect(res.status).toBe(202);
    expect(consoleBuffer.list().map((entry) => entry.message)).toContain("plugin says hi");
  });

  it("rejects missing poll clientId and unknown routes", async () => {
    const { baseUrl } = await startBridge();
    expect((await fetch(`${baseUrl}/poll`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/nope`)).status).toBe(404);
  });

  it("enforces the bridge token when one is configured", async () => {
    const { baseUrl } = await startBridge({ token: "s3cret-token" });
    expect((await fetch(`${baseUrl}/health`)).status).toBe(401);

    const wrong = await fetch(`${baseUrl}/health`, { headers: { Authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);

    const right = await fetch(`${baseUrl}/health`, { headers: { Authorization: "Bearer s3cret-token" } });
    expect(right.status).toBe(200);
    const body = (await right.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("spearmint-bridge");
  });
});
