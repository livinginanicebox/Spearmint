import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { SpearmintError } from "../errors.js";
import { logger } from "../logger.js";
import type { ConsoleBuffer } from "./ConsoleBuffer.js";
import { isConsoleLevel } from "./ConsoleBuffer.js";
import type {
  BridgeClientInfo,
  BridgeCommand,
  BridgeCommandEnvelope,
  BridgeResultEnvelope
} from "./types.js";
import { SPEARMINT_VERSION } from "../version.js";

export interface BridgeServerOptions {
  host: string;
  port: number;
  token?: string;
  pollTimeoutMs: number;
  defaultCommandTimeoutMs: number;
  consoleBuffer: ConsoleBuffer;
}

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: SpearmintError) => void;
  timer: NodeJS.Timeout;
  kind: string;
}

interface PollWaiter {
  resolve: (envelope: BridgeCommandEnvelope | null) => void;
  timer: NodeJS.Timeout;
  settled: boolean;
}

interface InternalClient extends BridgeClientInfo {
  pollCount: number;
}

const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** A plugin that has not polled or posted a result for this long is stale. */
const CLIENT_STALE_MS = 60_000;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload)
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new SpearmintError("INVALID_ARGUMENT", "Request body too large.");
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (raw.trim() === "") {
    return {};
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new SpearmintError("INVALID_ARGUMENT", "Request body must be valid JSON.");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * HTTP bridge between this process and the Roblox Studio plugin.
 *
 * The plugin long-polls `GET /poll`, executes the returned command in
 * Studio, and posts the outcome to `POST /result`. Tool calls enqueue a
 * command and await its matching result. Everything is bound to
 * loopback by default; set a token if you ever widen the bind address.
 */
export class BridgeServer {
  private readonly options: BridgeServerOptions;
  private server: Server | undefined;
  private readonly queue: BridgeCommandEnvelope[] = [];
  private readonly waiters: PollWaiter[] = [];
  private readonly pending = new Map<string, PendingCommand>();
  private readonly clients = new Map<string, InternalClient>();
  private address: { host: string; port: number } | undefined;

  constructor(options: BridgeServerOptions) {
    this.options = options;
  }

  get boundAddress(): { host: string; port: number } | undefined {
    return this.address;
  }

  async start(): Promise<{ host: string; port: number }> {
    if (this.server) {
      throw new SpearmintError("INTERNAL", "BridgeServer is already started.");
    }
    const server = createServer((req, res) => {
      this.handleRequest(req, res).catch((err: unknown) => {
        const spearmintError =
          err instanceof SpearmintError ? err : new SpearmintError("INTERNAL", "Bridge request failed.");
        if (!res.headersSent && !res.writableEnded && !res.destroyed) {
          try {
            sendJson(res, spearmintError.code === "INVALID_ARGUMENT" ? 400 : 500, {
              error: spearmintError.toJSON()
            });
          } catch {
            // Client already disconnected; nothing left to report to.
          }
        }
        logger.error("Bridge request failed", { error: spearmintError.message });
      });
    });
    this.server = server;

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const onError = (err: Error): void => rejectPromise(err);
      server.once("error", onError);
      server.listen(this.options.port, this.options.host, () => {
        server.removeListener("error", onError);
        resolvePromise();
      });
    });

    const bound = server.address();
    if (bound === null || typeof bound === "string") {
      throw new SpearmintError("INTERNAL", "Bridge server did not bind to a TCP port.");
    }
    this.address = { host: this.options.host, port: bound.port };
    logger.info("Spearmint bridge listening", { ...this.address });
    return this.address;
  }

  async stop(): Promise<void> {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.settled = true;
      waiter.resolve(null);
    }
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(
        new SpearmintError("NOT_CONNECTED", `Bridge stopped before command ${id} (${pending.kind}) completed.`)
      );
    }
    this.pending.clear();
    this.queue.length = 0;
    this.clients.clear();

    const server = this.server;
    this.server = undefined;
    this.address = undefined;
    if (!server) {
      return;
    }
    await new Promise<void>((resolvePromise) => {
      server.close(() => resolvePromise());
      server.closeAllConnections?.();
    });
  }

  hasConnectedClients(): boolean {
    return this.listClients().length > 0;
  }

  listClients(): BridgeClientInfo[] {
    this.pruneStaleClients();
    return [...this.clients.values()].map((client) => ({
      clientId: client.clientId,
      connectedAt: client.connectedAt,
      lastSeenAt: client.lastSeenAt,
      pluginVersion: client.pluginVersion,
      placeId: client.placeId,
      placeName: client.placeName
    }));
  }

  stats(): { queuedCommands: number; pendingCommands: number; waitingPolls: number; connectedClients: number } {
    this.pruneStaleClients();
    return {
      queuedCommands: this.queue.length,
      pendingCommands: this.pending.size,
      waitingPolls: this.waiters.length,
      connectedClients: this.clients.size
    };
  }

  /** Enqueue a command for the next plugin poll and await its result. */
  enqueueCommand(
    command: BridgeCommand,
    timeoutMs: number = this.options.defaultCommandTimeoutMs
  ): Promise<unknown> {
    const envelope: BridgeCommandEnvelope = {
      id: randomUUID(),
      command,
      issuedAt: new Date().toISOString()
    };
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(envelope.id);
        const queuedIndex = this.queue.findIndex((item) => item.id === envelope.id);
        if (queuedIndex >= 0) {
          this.queue.splice(queuedIndex, 1);
        }
        rejectPromise(
          new SpearmintError(
            "TIMEOUT",
            `Roblox plugin did not answer the "${command.kind}" command within ${timeoutMs}ms. Is Studio running with the Spearmint plugin enabled?`
          )
        );
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(envelope.id, { resolve: resolvePromise, reject: rejectPromise, timer, kind: command.kind });
      this.queue.push(envelope);
      this.wakeNextWaiter();
    });
  }

  private pruneStaleClients(): void {
    const cutoff = Date.now() - CLIENT_STALE_MS;
    for (const [clientId, client] of this.clients) {
      if (new Date(client.lastSeenAt).getTime() < cutoff) {
        this.clients.delete(clientId);
      }
    }
  }

  private touchClient(info: Partial<BridgeClientInfo> & { clientId: string }): InternalClient {
    const existing = this.clients.get(info.clientId);
    const now = new Date().toISOString();
    const client: InternalClient = {
      clientId: info.clientId,
      connectedAt: existing?.connectedAt ?? now,
      lastSeenAt: now,
      pluginVersion: info.pluginVersion ?? existing?.pluginVersion,
      placeId: info.placeId ?? existing?.placeId,
      placeName: info.placeName ?? existing?.placeName,
      pollCount: (existing?.pollCount ?? 0) + 1
    };
    this.clients.set(info.clientId, client);
    return client;
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const expected = this.options.token;
    if (!expected) {
      return true;
    }
    const authorization = req.headers.authorization;
    if (authorization && authorization.startsWith("Bearer ")) {
      return tokenMatches(authorization.slice("Bearer ".length).trim(), expected);
    }
    const headerToken = req.headers["x-spearmint-token"];
    if (typeof headerToken === "string") {
      return tokenMatches(headerToken, expected);
    }
    return false;
  }

  private wakeNextWaiter(): void {
    const envelope = this.queue.shift();
    if (!envelope) {
      return;
    }
    const waiter = this.waiters.shift();
    if (!waiter) {
      this.queue.unshift(envelope);
      return;
    }
    clearTimeout(waiter.timer);
    waiter.settled = true;
    waiter.resolve(envelope);
  }

  private waitForCommand(timeoutMs: number): Promise<BridgeCommandEnvelope | null> {
    const immediate = this.queue.shift();
    if (immediate) {
      return Promise.resolve(immediate);
    }
    return new Promise<BridgeCommandEnvelope | null>((resolvePromise) => {
      const waiter: PollWaiter = {
        resolve: resolvePromise,
        settled: false,
        timer: setTimeout(() => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
          }
          resolvePromise(null);
        }, timeoutMs)
      };
      waiter.timer.unref?.();
      this.waiters.push(waiter);
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    if (!this.isAuthorized(req)) {
      sendJson(res, 401, { error: { code: "UNAUTHORIZED", message: "Missing or invalid bridge token." } });
      return;
    }

    if (req.method === "GET" && path === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: "spearmint-bridge",
        version: SPEARMINT_VERSION,
        ...this.stats(),
        clients: this.listClients(),
        timestamp: new Date().toISOString()
      });
      return;
    }

    if (req.method === "GET" && path === "/clients") {
      sendJson(res, 200, { clients: this.listClients() });
      return;
    }

    if (req.method === "GET" && path === "/poll") {
      await this.handlePoll(req, res, url);
      return;
    }

    if (req.method === "POST" && path === "/result") {
      await this.handleResult(req, res);
      return;
    }

    if (req.method === "POST" && path === "/console") {
      await this.handleConsole(req, res);
      return;
    }

    if (req.method === "POST" && path === "/command") {
      await this.handleExternalCommand(req, res);
      return;
    }

    sendJson(res, 404, { error: { code: "NOT_FOUND", message: `No bridge route for ${req.method} ${path}` } });
  }

  private async handlePoll(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const clientId = url.searchParams.get("clientId");
    if (!clientId) {
      sendJson(res, 400, {
        error: { code: "INVALID_ARGUMENT", message: "Poll requires a clientId query parameter." }
      });
      return;
    }
    const timeoutParam = url.searchParams.get("timeoutMs");
    const requestedTimeout = timeoutParam ? Number(timeoutParam) : this.options.pollTimeoutMs;
    const timeoutMs = Number.isFinite(requestedTimeout)
      ? Math.min(Math.max(requestedTimeout, 100), 120_000)
      : this.options.pollTimeoutMs;

    this.touchClient({
      clientId,
      pluginVersion: url.searchParams.get("version") ?? undefined,
      placeId: url.searchParams.get("placeId") ?? undefined,
      placeName: url.searchParams.get("placeName") ?? undefined
    });

    // If the client disconnects mid-poll, drop the waiter so stop()/enqueue
    // do not try to answer a dead socket.
    res.on("close", () => {
      // Waiter cleanup happens implicitly when its timer fires; completing
      // a closed response is a no-op in Node. Nothing else is required.
    });

    const envelope = await this.waitForCommand(timeoutMs);
    if (res.writableEnded) {
      return;
    }
    if (!envelope) {
      res.writeHead(204);
      res.end();
      return;
    }
    this.touchClient({ clientId });
    sendJson(res, 200, envelope);
    void req;
  }

  private async handleResult(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    if (!isRecord(body) || typeof body.id !== "string") {
      sendJson(res, 400, {
        error: { code: "INVALID_ARGUMENT", message: "Result requires an { id } envelope." }
      });
      return;
    }
    const result: BridgeResultEnvelope = {
      clientId: typeof body.clientId === "string" ? body.clientId : "unknown",
      id: body.id,
      ok: body.ok !== false,
      result: body.result,
      error: typeof body.error === "string" ? body.error : undefined
    };
    if (result.clientId !== "unknown") {
      this.touchClient({ clientId: result.clientId });
    }

    const pending = this.pending.get(result.id);
    if (!pending) {
      sendJson(res, 404, {
        error: { code: "NOT_FOUND", message: `No pending command with id ${result.id} (it may have timed out).` }
      });
      return;
    }
    this.pending.delete(result.id);
    clearTimeout(pending.timer);
    if (result.ok) {
      pending.resolve(result.result ?? null);
    } else {
      pending.reject(
        new SpearmintError("BRIDGE_ERROR", result.error ?? `Plugin reported failure for "${pending.kind}".`)
      );
    }
    sendJson(res, 200, { accepted: true, id: result.id });
  }

  private async handleConsole(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    if (!isRecord(body) || typeof body.message !== "string") {
      sendJson(res, 400, {
        error: { code: "INVALID_ARGUMENT", message: "Console entries require a { message } string." }
      });
      return;
    }
    const level = isConsoleLevel(body.level) ? body.level : "output";
    this.options.consoleBuffer.push({
      level,
      message: body.message,
      source: typeof body.source === "string" ? body.source : typeof body.clientId === "string" ? `plugin:${body.clientId}` : "plugin"
    });
    sendJson(res, 202, { accepted: true });
  }

  private async handleExternalCommand(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    if (!isRecord(body) || !isRecord(body.command) || typeof body.command.kind !== "string") {
      sendJson(res, 400, {
        error: { code: "INVALID_ARGUMENT", message: "Expected a body like { command: { kind: \"ping\" } }." }
      });
      return;
    }
    const timeoutMs =
      typeof body.timeoutMs === "number" && body.timeoutMs > 0
        ? Math.min(body.timeoutMs, 120_000)
        : this.options.defaultCommandTimeoutMs;
    try {
      const result = await this.enqueueCommand(body.command as BridgeCommand, timeoutMs);
      sendJson(res, 200, { ok: true, result });
    } catch (err) {
      const error = err instanceof SpearmintError ? err : new SpearmintError("INTERNAL", "Command failed.");
      sendJson(res, error.code === "TIMEOUT" ? 504 : 502, { ok: false, error: error.toJSON() });
    }
  }
}
