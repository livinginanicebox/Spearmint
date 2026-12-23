# Spearmint

Spearmint is a [Model Context Protocol (MCP)](https://modelcontextprotocol.io)
server that lets an MCP client (Claude Desktop, Cursor, VS Code, another
agent, …) inspect and edit a Roblox place.

```
 MCP client (stdio, JSON-RPC)
        │
        ▼
 ┌──────────────────────┐   HTTP long-poll   ┌──────────────────────────────┐
 │  Spearmint MCP server │ ◄─────────────────► │ Roblox Studio plugin        │
 │  (this package)        │  /poll /result     │ plugin/SpearmintBridge.…lua │
 │                       │  /console          │  runs in Roblox Studio      │
 │  • MCP tools/resources │                   └──────────────────────────────┘
 │  • local bridge server │                   …or, with no plugin connected,
 │  • mock Roblox place   │                   the built-in mock place in memory.
 └──────────────────────┘
```

When no Studio plugin is connected (or when you force mock mode), every
tool works against a **built-in mock place** — a small in-memory DataModel
seeded with the standard services — so the server is useful, and fully
testable, without Roblox open. The mock never pretends to run Luau: see
[Limitations](#limitations).

## Features

- **17 MCP tools** for status, Luau execution, console output, hierarchy
  inspection/search, property edits, instance create/move/delete, and
  script read/write (full table below).
- **MCP resources** (`spearmint://status`, `spearmint://console`,
  `spearmint://place/hierarchy`, `spearmint://place/services`,
  `spearmint://place/scripts`, and a `spearmint://instance/{path}` template)
  plus an `inspect_roblox_place` prompt.
- **Real Roblox Studio bridge**: a Luau plugin long-polls a loopback HTTP
  server and executes the same command set in the open place, with typed
  value encoding for `Vector3`, `Color3`, `UDim2`, `CFrame`, `BrickColor`,
  `EnumItem`, and `Instance` values.
- **Mock bridge** implementing the identical command protocol in memory,
  used for development, CI, and demos.
- **Remote-agent mode**: a cloud AI agent (e.g. Arena's agentic coding
  mode) can run the server in its sandbox and reach your Studio through an
  ngrok tunnel (`npm run tunnel`) — see
  [Using Spearmint from a cloud agent](#using-spearmint-from-a-cloud-agent-arena--ngrok)
  and [`AGENT-INSTRUCTIONS.md`](AGENT-INSTRUCTIONS.md).
- **Safety defaults**: bridge binds to `127.0.0.1` only; a shared token is
  **mandatory** whenever the bridge is publicly reachable (ngrok/public
  URL or a non-loopback bind — the server refuses to start without one);
  command timeouts, bounded console buffer, structured errors
  (`{ code, message }`) returned as MCP tool results instead of crashes.

## Requirements

- Node.js ≥ 18 (Node 20+ recommended)
- For the live bridge only: Roblox Studio with the Spearmint plugin installed

## Quick start

```sh
npm install
npm run build
```

### 1. Register the MCP server with your client

Spearmint speaks MCP over stdio. Point your client at the built entrypoint.
Example (Claude Desktop / generic MCP client config):

```json
{
  "mcpServers": {
    "spearmint": {
      "command": "node",
      "args": ["/absolute/path/to/Spearmint/dist/index.js"],
      "env": {
        "SPEARMINT_MODE": "auto"
      }
    }
  }
}
```

### 2. (Optional) Connect Roblox Studio

1. Copy [`plugin/SpearmintBridge.server.lua`](plugin/SpearmintBridge.server.lua)
   into your Studio plugins folder
   (`%LOCALAPPDATA%\Roblox\Plugins` on Windows,
   `~/Library/Roblox/Plugins` on macOS). See
   [`plugin/README.md`](plugin/README.md) for details.
2. Open Roblox Studio. The plugin auto-connects; the **Spearmint** toolbar
   button toggles the connection.
3. Call `spearmint_status`. In `auto` mode it reports `activeMode: "roblox"`
   once the plugin has polled; before that (or with `SPEARMINT_MODE=mock`)
   tools operate on the mock place.

### 3. (Optional) Use Spearmint from a cloud agent (Arena + ngrok)

An agentic coding assistant running in a cloud sandbox (Arena's agentic
mode, another agent host, a CI runner, …) can drive your live place even
though Studio is on your machine: the agent runs the MCP server + bridge in
its sandbox, and [ngrok](https://ngrok.com) exposes just the bridge port so
your plugin can poll it.

1. Install ngrok on the **agent's** machine/sandbox and authenticate once
   with your own free account (`ngrok config add-authtoken <token>` — never
   commit that token or `ngrok.yml`).
2. The agent starts the server with a fresh bridge token, e.g.
   `SPEARMINT_BRIDGE_TOKEN=$(openssl rand -hex 24) npm start`, then runs
   `npm run tunnel`, which prints the public URL.
3. You paste that URL and token into the plugin's `CONFIG.bridgeUrl` /
   `CONFIG.token`, reinstall the plugin in Studio, and enable the
   **Spearmint** button. `spearmint_status` should then report
   `remoteAgentMode: true`, `publicBridgeUrl: <ngrok url>`, and (once the
   plugin polls) `activeMode: "roblox"`.
4. Free ngrok URLs change on every restart — repeat step 3 each session
   (or use a paid reserved domain via `SPEARMINT_NGROK_DOMAIN`).

**Security:** whoever holds the tunnel URL *and* the token can execute
Luau in your Studio session. The server enforces a token in this mode, but
share the URL/token only with your agent session, and prefer a fresh token
per session.

For the copy-paste agent instruction prompt and the full session playbook,
see [`AGENT-INSTRUCTIONS.md`](AGENT-INSTRUCTIONS.md).

## Scripts

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies. |
| `npm run build` | Compile TypeScript to `dist/`. |
| `npm start` | Run the production build (`node dist/index.js`). |
| `npm run dev` | Run with `tsx watch` for development (auto-restarts on changes). |
| `npm test` | Run the Vitest suite (55 tests: mock place, mock bridge, HTTP bridge protocol, config/token guards, ngrok tunnel helpers, and a full in-memory MCP integration test). |
| `npm run smoke` | Spawn the built server over stdio and verify initialize → tools/list → mock tool call → resource read. Run `npm run build` first. |
| `npm run tunnel` | Start an ngrok tunnel for the bridge port and print the public URL to paste into the plugin (`CONFIG.bridgeUrl`). Requires `SPEARMINT_BRIDGE_TOKEN` and a built `dist/`. |
| `npm run tunnel:check` | Validate tunnel config (token set, valid port, ngrok installed) without opening it. |
| `npm run lint` | ESLint over the TypeScript sources and scripts. |
| `npm run typecheck` | `tsc --noEmit` for both the build and test configs. |

## Configuration

All configuration is via environment variables (MCP clients pass them in
the server's `env` block). See [`.env.example`](.env.example).

| Variable | Default | Meaning |
| --- | --- | --- |
| `SPEARMINT_MODE` | `auto` | `auto` = live plugin when connected, else mock place. `mock` = always mock. `roblox` = always the plugin (tools error with `NOT_CONNECTED` until it connects). |
| `SPEARMINT_BRIDGE_HOST` | `127.0.0.1` | Bridge bind address. Keep on loopback. |
| `SPEARMINT_BRIDGE_PORT` | `47321` | Bridge port. `0` picks an ephemeral port (handy for tests). |
| `SPEARMINT_BRIDGE_TOKEN` | *(unset)* | Shared secret; the plugin must send `Authorization: Bearer <token>` (or `X-Spearmint-Token`). Set the same value as `CONFIG.token` in the plugin file. **Required** when `SPEARMINT_PUBLIC_URL` is set or the bridge host is not loopback (server refuses to start otherwise), and required by `npm run tunnel`. |
| `SPEARMINT_PUBLIC_URL` | *(unset)* | Public bridge URL from `npm run tunnel` (remote-agent mode). Reported by `spearmint_status` as `publicBridgeUrl` / `remoteAgentMode`. Requires `SPEARMINT_BRIDGE_TOKEN`. |
| `SPEARMINT_NGROK_DOMAIN` | *(unset)* | Reserved ngrok domain (paid plans) for `npm run tunnel`, so the public URL survives restarts. |
| `SPEARMINT_COMMAND_TIMEOUT_MS` | `10000` | How long a tool call waits for the plugin to answer. |
| `SPEARMINT_POLL_TIMEOUT_MS` | `25000` | Long-poll hold window (must stay under HttpService's ~30 s request limit). |
| `SPEARMINT_LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error`. Logs always go to **stderr**; stdout is reserved for MCP traffic. |

## MCP tools

Paths are dotted instance paths such as `game.Workspace.Baseplate`
(the leading `game.` is optional; `/` works too).

| Tool | Purpose |
| --- | --- |
| `spearmint_status` | Bridge mode, connected plugin clients, queue stats. Call first when something does not connect. |
| `roblox_execute_luau` `{code}` | Run Luau in the active place; returns captured output and the first return value. Against the mock, only `print`/`warn` with literal arguments and a trailing literal `return` are simulated — everything else is listed in `ignoredStatements`. |
| `roblox_get_console` `{limit?, level?}` | Recent console entries captured from the plugin and the mock. |
| `roblox_clear_console` | Clear Spearmint's captured console buffer (not Studio's Output window). |
| `roblox_list_services` | Top-level services under `game`. |
| `roblox_get_hierarchy` `{rootPath?, maxDepth?}` | Nested instance tree with classes and key properties. |
| `roblox_list_children` `{path}` | Direct children of an instance. |
| `roblox_get_instance` `{path}` | One instance's class, properties, children, and script source preview. |
| `roblox_search_instances` `{query, className?, rootPath?, limit?}` | Case-insensitive name-substring search, optional exact class filter. |
| `roblox_set_property` `{path, property, value}` | Set a property. `Name` renames; `Source` replaces a script's source. Typed values use the `__type` encoding described in [`plugin/README.md`](plugin/README.md). |
| `roblox_create_instance` `{className, parentPath?, name?, properties?}` | Create an instance (sibling names must be unique). |
| `roblox_delete_instance` `{path}` | Destroy an instance and its subtree (not the `game` root). |
| `roblox_move_instance` `{path, newParentPath}` | Reparent an instance. |
| `roblox_list_scripts` `{rootPath?}` | Every `Script`/`LocalScript`/`ModuleScript` under a root. |
| `roblox_read_script` `{path}` | Full Luau `Source` of a script. |
| `roblox_write_script` `{path, source}` | Replace a script's `Source` wholesale — read first if you need the old code. |
| `spearmint_playtest` `{action}` | `start`/`stop`/`status`. Mock: toggles a simulated flag. Live plugin: reports `supported: false` (see Limitations). |

### Resources & prompt

- `spearmint://status`, `spearmint://console`, `spearmint://place/hierarchy`,
  `spearmint://place/services`, `spearmint://place/scripts` — JSON snapshots.
- `spearmint://instance/{path}` — one instance's detail, e.g.
  `spearmint://instance/game.Workspace.Baseplate`.
- Prompt: `inspect_roblox_place` — walks the model through surveying a place.

## Project structure

```
src/
  index.ts                 entrypoint: starts bridge + MCP stdio server
  config.ts  errors.ts  logger.ts  version.ts
  bridge/
    types.ts               bridge wire protocol (command union, envelopes)
    BridgeServer.ts        HTTP long-poll server (/poll /result /console /command…)
    BridgeRouter.ts        picks live plugin vs mock place per command
    MockBridge.ts          command dispatch against the mock place (+ Luau subset simulator)
    ConsoleBuffer.ts       bounded ring buffer of console entries
  roblox/
    MockPlace.ts           in-memory instance tree, path resolution, seeding
  remote/
    ngrok.ts               ngrok tunnel helpers (args, tunnel picking, validation)
  mcp/
    createServer.ts        builds the McpServer, registers a prompt
    tools.ts               all MCP tools
    resources.ts           all MCP resources
plugin/
  SpearmintBridge.server.lua   Roblox Studio plugin (Luau)
  README.md                    plugin install + protocol + value encoding
examples/
  WelcomeServer.server.lua     sample Script (mirrors the mock seed)
scripts/
  smoke-test.mjs           stdio smoke test against dist/index.js
  ngrok-tunnel.mjs         `npm run tunnel`: ngrok latest URL → plugin config banner
AGENT-INSTRUCTIONS.md      copy-paste prompt + playbook for cloud AI agents (Arena etc.)
tests/                     Vitest suites
```

## Bridge protocol (for plugin authors)

- `GET /health` → `{ ok, service, version, clients, queuedCommands, pendingCommands, … }`
- `GET /poll?clientId=…&version=…&placeId=…&placeName=…` → long-poll; `200`
  with a command envelope `{ id, command, issuedAt }`, or `204` on timeout.
- `POST /result` `{ clientId, id, ok, result?, error? }` → resolves the
  matching tool call.
- `POST /console` `{ clientId?, level, message, source? }` → appends to the
  buffer served by `roblox_get_console`.
- `POST /command` `{ command, timeoutMs? }` → enqueue a command over HTTP
  and await its result (used by tests and local tooling).
- `GET /clients` → connected plugin clients.

If `SPEARMINT_BRIDGE_TOKEN` is set, every endpoint requires it — and in
remote-agent mode (public URL or non-loopback bind) the server refuses to
start without one. The plugin also sends `ngrok-skip-browser-warning` so
free ngrok tunnels answer the API instead of an interstitial page.

## Limitations

- **The mock does not execute Luau.** It simulates `print`/`warn` calls with
  literal arguments and a trailing literal `return`; anything else is
  reported in `ignoredStatements`. Mock playtest is a state flag, not a
  running game. This is deliberate: silently pretending to run code would
  be worse than reporting what was skipped.
- **Live execution needs Roblox Studio.** The plugin runs in Studio's plugin
  security context only; there is no headless/live-server execution path.
  Depending on how a published plugin is distributed, HTTP access may need
  to be enabled for the place (`Game Settings → Security`).
- **Playtest control is reported as unsupported** against a live place —
  the plugin API available to this build does not expose it. Use Studio's
  Play/Stop buttons.
- **`execute_luau` output capture in Studio is best-effort** (the plugin
  temporarily wraps `print`/`warn`/`error` in its own environment; other
  output channels still land in Studio's Output window).
- **Property coverage**: reads enumerate a broad candidate list per class;
  writes accept JSON primitives plus the documented `__type` encodings.
  Exotic datatypes (e.g. `NumberRange`, `Rect`, `Faces`) come back as
  strings via `tostring` on the plugin side.
- **Paths**: sibling instance names must be unique in the mock place (and
  are assumed unique in a real place) so dotted paths are unambiguous.
  Roblox itself allows duplicate sibling names; such places would resolve
  to the first match.
- **Latency**: live commands ride the next long-poll cycle (typically well
  under a second; worst case bounded by the poll/command timeouts).
- **Security**: the bridge is a code-execution channel into your Studio
  session. It binds to loopback by default — keep it there, set a token if
  you ever widen the bind, and do not expose it to a network you do not
  fully trust.
- **Remote-agent (ngrok) mode**: the tunnel URL + bridge token together
  grant Luau execution in your Studio session to anyone who holds them.
  A token is enforced by the server in this mode, free ngrok URLs rotate
  every restart (paste the new one into the plugin each session), and
  free-tier ngrok may throttle long-polling. The agent's server and the
  tunnel must both stay running for the session; if either dies, live
  tools time out and `auto` mode's mock fallback is visible in
  `spearmint_status` — it never silently pretends edits were live.

## Development

```sh
npm install
npm run dev      # tsx watch src/index.ts (SPEARMINT_MODE=mock by default via auto fallback)
npm test         # Vitest suite
npm run lint
npm run typecheck
npm run build && npm run smoke
```

`tests/bridge-server.test.ts` simulates a plugin over real HTTP (poll →
result, error propagation, timeouts, token auth), and
`tests/mcp-integration.test.ts` drives the MCP server through the SDK's
in-memory transport against the mock bridge. The Luau plugin itself is not
executed by CI — it requires Roblox Studio — but it implements exactly the
protocol those tests exercise.
