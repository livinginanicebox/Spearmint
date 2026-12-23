# Instructions for AI agents (Arena and other agentic coding assistants)

Spearmint is built to be driven by an AI agent, including a **cloud agent**
that runs in a sandbox (such as Arena's agentic mode) while Roblox Studio
runs on the user's own machine. In that setup the agent runs the MCP server
and bridge, exposes the bridge with an **ngrok tunnel, and the Studio
plugin polls the bridge through the public URL.

Use this file two ways:

1. **Copy the instruction prompt below** into your agent/session instructions
   so the agent knows the operating rules.
2. **Give the agent the kickoff one-liner** at the bottom after the tunnel
   and plugin are connected.

## How remote-agent mode works

```
┌─ Cloud agent sandbox (e.g. Arena) ────────────────┐
│ Spearmint MCP server (stdio, agent drives it)      │
│   └─ embedded bridge HTTP server :47321            │
│        ▲                                           │
│        │ ngrok tunnel (npm run tunnel)             │
└────────┼───────────────────────────────────────────┘
         │ https://<random>.ngrok-free.app  (public)
┌────────┼───────────────────────────────────────────┐
│ Your machine                                        │
│ Roblox Studio + Spearmint plugin ───────────────────┘
│   (plugin CONFIG.bridgeUrl = ngrok URL, CONFIG.token = bridge token)
└─────────────────────────────────────────────────────┘
```

Only the bridge port is tunneled. MCP itself stays local to the agent
session — the agent runs the server in its sandbox and calls the tools;
the plugin just needs to reach the bridge.

## User setup (one time, then ~30 seconds per session)

1. Install ngrok and authenticate once with your own (free) account:
   - Install: <https://ngrok.com/download> (macOS: `brew install ngrok/ngrok`,
     Windows: `winget install ngrok`)
   - `ngrok config add-authtoken <your-token>` — never commit this token or
     your `ngrok.yml`.
2. Install the plugin per [`plugin/README.md`](plugin/README.md), initially
   with the loopback defaults.
3. Each session: the agent starts the server + tunnel and tells you the
   ngrok URL and bridge token. Paste them into the plugin's
   `CONFIG.bridgeUrl` / `CONFIG.token`, reinstall the plugin file in Studio,
   and enable the **Spearmint** button. Free ngrok URLs change on restart —
   that paste step repeats every session (a paid reserved domain via
   `SPEARMINT_NGROK_DOMAIN` avoids it).

## Agent session setup (what the agent does)

In the agent's sandbox:

```sh
npm install
npm run build

# 1. Generate a bridge token for this session and keep it out of git:
export SPEARMINT_BRIDGE_TOKEN="$(node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")"

# 2. Start the server in the background (mock until the plugin connects):
SPEARMINT_MODE=auto npm start &

# 3. Open the tunnel and relay the printed URL + token to the user:
npm run tunnel        # or: npm run tunnel:check  to validate first

# 4. Once the user confirms the plugin is enabled, verify with
#    spearmint_status: remoteAgentMode=true AND activeMode="roblox".
#    Then set SPEARMINT_PUBLIC_URL=<ngrok url> on the server process
#    (restart it if needed) so status reporting matches reality.
```

Safety properties the server enforces for you:

- `SPEARMINT_PUBLIC_URL` set **or** a non-loopback `SPEARMINT_BRIDGE_HOST`
  **without** `SPEARMINT_BRIDGE_TOKEN` → the server refuses to start.
- `npm run tunnel` likewise refuses to tunnel without a token.
- The bridge executes Luau in the user's Studio session. Treat every
  mutating tool call as a production change to the user's place.

## Instruction prompt — copy this to your agent

```
You are connected to my Roblox place through Spearmint (an MCP server).
A local bridge plus the ngrok tunnel may be running — check first.

Rules:
1. ALWAYS call spearmint_status before doing anything else. Report back
   which mode is active. If activeMode is "mock", say so plainly: changes
   affect only the mock place, NOT my real Roblox place, and Luau is not
   really executed there.
2. If activeMode is "roblox", you are editing my live place. Be careful:
   - Read before you write: use roblox_read_script / roblox_get_instance
     before changing anything, and show me the script you intend to replace.
   - Never call roblox_delete_instance, roblox_move_instance, or
     roblox_write_script on a live place without my explicit confirmation
     in this conversation.
   - After every change, re-read the instance/script to verify it landed,
     and check roblox_get_console for errors.
3. Explore before acting: roblox_get_hierarchy, roblox_list_scripts,
   roblox_search_instances. Prefer small, named, reversible edits.
4. Paths are dotted, e.g. game.ServerScriptService.MyScript
   (the leading "game." is optional).
5. If a tool returns NOT_CONNECTED or TIMEOUT, stop and tell me exactly
   what to check: Spearmint server running, ngrok tunnel up, plugin
   enabled in Studio (lit Spearmint button), and bridgeUrl/token in the
   plugin matching the ngrok URL and SPEARMINT_BRIDGE_TOKEN. Do not
   silently fall back to the mock and pretend edits were live.
6. Summarize every change you made at the end, including exact paths.
```

## Kickoff one-liner (user → agent, after pasting the prompt above)

> Use the Spearmint repo: install, build, and start the server, then start
> the bridge tunnel with `npm run tunnel` and give me the ngrok URL and
> plugin config to paste into Roblox Studio. Once `spearmint_status` shows
> `activeMode: roblox`, follow AGENT-INSTRUCTIONS.md and [your task — e.g.
> "inspect my place and fix whatever is erroring in the console"].

## Limitations in remote-agent mode

- The tunnel and the agent's server process must keep running for the whole
  session; if either dies, live tools time out (mock fallback in `auto`
  mode is reported via `spearmint_status`, never silently).
- Free ngrok URLs rotate per restart and ngrok rate-limits free tiers;
  long-polling may occasionally be throttled.
- Whoever holds the tunnel URL **and** the bridge token can execute Luau in
  your Studio session. Share neither publicly; a fresh token per session is
  cheap insurance.
- The plugin must be reinstalled (file replaced) in Studio whenever the URL
  or token changes — there is no hot-reload from the agent side.
