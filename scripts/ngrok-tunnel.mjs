#!/usr/bin/env node
/**
 * Starts an ngrok tunnel exposing the Spearmint bridge port, for
 * remote-agent mode: the MCP server + bridge run in a cloud agent
 * session (e.g. Arena), and the Roblox Studio plugin on the user's
 * machine polls the bridge through the public ngrok URL.
 *
 * Usage:
 *   SPEARMINT_BRIDGE_TOKEN=<secret> npm run tunnel
 *   SPEARMINT_BRIDGE_TOKEN=<secret> npm run tunnel:check   (validate only)
 *
 * Optional env: SPEARMINT_BRIDGE_PORT (default 47321),
 * SPEARMINT_NGROK_DOMAIN (reserved ngrok domain, paid plans).
 *
 * Requires the TypeScript build (`npm run build`) because the tunnel
 * helpers live in src/remote/ngrok.ts.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const helpersPath = join(repoRoot, "dist", "remote", "ngrok.js");

if (!existsSync(helpersPath)) {
  console.error("FAIL: dist/remote/ngrok.js not found. Run `npm run build` first.");
  process.exit(1);
}

const { buildNgrokArgs, parseNgrokTunnels, pickTunnelForPort, validateTunnelConfig, NGROK_API_URL, NGROK_INSTALL_HINTS } =
  await import(helpersPath);

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const showHelp = args.includes("--help") || args.includes("-h");

if (showHelp) {
  console.log(
    [
      "Usage: npm run tunnel [-- --check]",
      "",
      "Starts `ngrok http` for the Spearmint bridge port and prints the",
      "public URL to paste into the Roblox plugin's CONFIG.bridgeUrl.",
      "",
      "Environment:",
      "  SPEARMINT_BRIDGE_TOKEN  (required) shared secret, must match plugin CONFIG.token",
      "  SPEARMINT_BRIDGE_PORT   bridge port to expose (default 47321)",
      "  SPEARMINT_NGROK_DOMAIN  reserved ngrok domain (paid plans), optional",
      "  --check                 validate config + ngrok presence, then exit"
    ].join("\n")
  );
  process.exit(0);
}

const portRaw = process.env.SPEARMINT_BRIDGE_PORT;
const port = portRaw === undefined || portRaw === "" ? 47321 : Number(portRaw);
const token = process.env.SPEARMINT_BRIDGE_TOKEN || undefined;
const domain = process.env.SPEARMINT_NGROK_DOMAIN || undefined;

const problems = validateTunnelConfig({ port, token, domain });
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`FAIL: ${problem}`);
  }
  process.exit(1);
}

// ----Is ngrok installed and runnable?---------------------------------------
const versionProbe = spawnSync("ngrok", ["version"], { encoding: "utf8" });
if (versionProbe.error) {
  console.error(`FAIL: could not run ngrok (${versionProbe.error.message}).`);
  console.error(NGROK_INSTALL_HINTS);
  process.exit(1);
}
if (versionProbe.status !== 0) {
  console.error("FAIL: `ngrok version` exited non-zero. Reinstall ngrok:\n" + NGROK_INSTALL_HINTS);
  process.exit(1);
}
console.log(`ngrok found: ${(versionProbe.stdout || "").trim()}`);

if (checkOnly) {
  console.log(`PASS: tunnel config OK (port=${port}, token=set, domain=${domain ?? "(none)"}).`);
  console.log("Run `npm run tunnel` (without --check) to open the tunnel.");
  process.exit(0);
}

// ---Start the tunnel---------------------------------------------------------
const ngrokArgs = buildNgrokArgs({ port, domain });
console.log(`Starting: ngrok ${ngrokArgs.join(" ")}`);

const child = spawn("ngrok", ngrokArgs, { stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (chunk) => process.stdout.write(`[ngrok] ${chunk}`));
child.stderr.on("data", (chunk) => process.stderr.write(`[ngrok] ${chunk}`));

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  child.kill("SIGTERM");
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
child.on("exit", (code) => {
  if (!shuttingDown) {
    console.error(`ngrok exited unexpectedly (code ${code}).`);
    process.exit(code ?? 1);
  }
});

async function waitForTunnelUrl(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(NGROK_API_URL);
      if (res.ok) {
        const payload = await res.json();
        const tunnel = pickTunnelForPort(parseNgrokTunnels(payload), port);
        if (tunnel) {
          return tunnel;
        }
      }
    } catch {
      // ngrok local API not up yet.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
  return null;
}

const tunnel = await waitForTunnelUrl();
if (!tunnel) {
  console.error("FAIL: tunnel URL never appeared via the ngrok local API. Check the ngrok output above (authtoken? port?).");
  shutdown(1);
}

console.log(
  [
    "",
    "====================================================================",
    " Spearmint tunnel ready",
    "====================================================================",
    ` Public bridge URL:  ${tunnel.publicUrl}`,
    "",
    " In Roblox Studio, set these at the top of SpearmintBridge.server.lua",
    " (and reinstall the plugin), then enable the Spearmint button:",
    "",
    `   bridgeUrl = "${tunnel.publicUrl}",`,
    '   token = "<the same SPEARMINT_BRIDGE_TOKEN value>",',
    "",
    " Then ask the agent to call spearmint_status — it should report",
    ' remoteAgentMode: true and, once the plugin polls, activeMode: "roblox".',
    "",
    " Also set SPEARMINT_PUBLIC_URL=<url above> for the Spearmint server",
    " process so its status reporting matches reality.",
    "",
    " Health check (needs the token):",
    `   curl -H "Authorization: Bearer <token>" ${tunnel.publicUrl}/health`,
    "",
    " Press Ctrl+C to close the tunnel. Free ngrok URLs change on every",
    " restart — paste the new URL into the plugin each session.",
    "====================================================================",
    ""
  ].join("\n")
);
