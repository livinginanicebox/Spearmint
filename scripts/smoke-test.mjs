#!/usr/bin/env node
/**
 * Smoke test: spawn the built Spearmint server (dist/index.js) over stdio,
 * speak raw JSON-RPC to it, and verify initialize, tools/list, a mock-bridge
 * tool call round-trip, and a resource read. Requires `npm run build` first
 * (run via `npm run smoke` after building, or `npm run build && npm run smoke`).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const entrypoint = join(repoRoot, "dist", "index.js");

if (!existsSync(entrypoint)) {
  console.error("FAIL: dist/index.js not found. Run `npm run build` first.");
  process.exit(1);
}

const child = spawn(process.execPath, [entrypoint], {
  cwd: repoRoot,
  env: {
    ...process.env,
    SPEARMINT_MODE: "mock",
    SPEARMINT_BRIDGE_PORT: "0",
    SPEARMINT_LOG_LEVEL: "warn"
  },
  stdio: ["pipe", "pipe", "pipe"]
});

let stderrBuffer = "";
child.stderr.on("data", (chunk) => {
  stderrBuffer += chunk.toString();
});

let stdoutBuffer = "";
const pending = new Map();

child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk.toString();
  let newlineIndex;
  while ((newlineIndex = stdoutBuffer.indexOf("\n")) >= 0) {
    const line = stdoutBuffer.slice(0, newlineIndex).trim();
    stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.error(`FAIL: server wrote non-JSON to stdout: ${line}`);
      process.exit(1);
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve } = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    }
  }
});

function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function request(id, method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for ${method} (id=${id}). Server stderr:\n${stderrBuffer}`));
    }, 10_000);
    pending.set(id, {
      resolve: (message) => {
        clearTimeout(timer);
        resolve(message);
      }
    });
    send({ jsonrpc: "2.0", id, method, params });
  });
}

function check(label, condition, detail) {
  if (!condition) {
    console.error(`FAIL: ${label}${detail ? ` — ${detail}` : ""}`);
    cleanup(1);
  }
  console.log(`PASS: ${label}`);
}

function toolText(result) {
  const text = result?.content?.[0]?.text;
  return text ? JSON.parse(text) : null;
}

function cleanup(code) {
  child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}

try {
  const init = await request(1, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "spearmint-smoke-test", version: "0.0.0" }
  });
  check("initialize returns serverInfo spearmint", init.result?.serverInfo?.name === "spearmint", JSON.stringify(init.result));
  send({ jsonrpc: "2.0", method: "notifications/initialized" });

  const ping = await request(2, "ping", {});
  check("ping responds", ping.result !== undefined, JSON.stringify(ping));

  const tools = await request(3, "tools/list", {});
  const toolNames = (tools.result?.tools ?? []).map((tool) => tool.name);
  check("tools/list includes spearmint_status", toolNames.includes("spearmint_status"), toolNames.join(","));
  check("tools/list includes roblox_execute_luau", toolNames.includes("roblox_execute_luau"), toolNames.join(","));

  const status = await request(4, "tools/call", { name: "spearmint_status", arguments: {} });
  const statusBody = toolText(status.result);
  check("spearmint_status reports mock mode", statusBody?.activeMode === "mock", JSON.stringify(statusBody));

  const executed = await request(5, "tools/call", {
    name: "roblox_execute_luau",
    arguments: { code: 'print("smoke ok")' }
  });
  const executedBody = toolText(executed.result);
  check(
    "roblox_execute_luau round-trips through the mock bridge",
    executedBody?.output?.[0]?.message === "smoke ok",
    JSON.stringify(executedBody)
  );

  const resource = await request(6, "resources/read", { uri: "spearmint://status" });
  const resourceText = resource.result?.contents?.[0]?.text;
  check(
    "resources/read spearmint://status works",
    resourceText !== undefined && JSON.parse(resourceText).server === "spearmint",
    JSON.stringify(resource.result)
  );

  console.log("\nSmoke test passed: MCP stdio + mock bridge communication verified.");
  cleanup(0);
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  cleanup(1);
}
