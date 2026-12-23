# Spearmint Roblox Studio plugin

`SpearmintBridge.server.lua` is the in-Studio half of Spearmint. It long-polls
the local Spearmint MCP server over HTTP, executes each command against the
place open in Roblox Studio, and posts the result back.

## Install

1. Find your Studio plugins folder:
   - **Windows:** `%LOCALAPPDATA%\Roblox\Plugins`
   - **macOS:** `~/Library/Roblox/Plugins`
2. Copy `SpearmintBridge.server.lua` into that folder.
3. (Restart Studio, or reopen the place.) A **Spearmint** toolbar button
   appears. The plugin auto-connects on load; the button toggles the
   connection. A lit button means the bridge loop is running.
4. Configure the MCP server (see the main README). The defaults on both
   sides are `http://127.0.0.1:47321` with no token, so they agree out of
   the box.
5. If you set `SPEARMINT_BRIDGE_TOKEN` on the server, set the same value in
   the `CONFIG.token` field at the top of the plugin file and reinstall it.

## Remote-agent mode (cloud agent + ngrok)

When an AI agent (e.g. Arena) runs the Spearmint server in a cloud sandbox,
the plugin no longer polls `127.0.0.1` — it polls the public ngrok URL the
agent's `npm run tunnel` prints, e.g.:

```lua
local CONFIG = {
	bridgeUrl = "https://abc123.ngrok-free.app",
	token = "<the session's SPEARMINT_BRIDGE_TOKEN>",
	pluginVersion = "0.2.0",
}
```

Set those two values, replace the plugin file in your plugins folder, and
re-enable the **Spearmint** button. The plugin sends
`Authorization: Bearer <token>` plus `ngrok-skip-browser-warning: true`
(so free ngrok tunnels answer the API instead of a browser interstitial).
The server requires the token in this mode. Free ngrok URLs change every
restart, so re-paste the new URL each session. Full playbook:
[`../AGENT-INSTRUCTIONS.md`](../AGENT-INSTRUCTIONS.md).

## How it talks to the server

| Endpoint | Used for |
| --- | --- |
| `GET /poll?clientId=…` | Long-poll for the next command (held up to ~25 s). |
| `POST /result` | Deliver `{ id, ok, result \| error }` for a command. |
| `POST /console` | Forward `print`/`warn` captured during `execute_luau`. |
| `GET /health` | Liveness probe (browser/curl debugging). |

Commands mirror the MCP tools one-to-one: `ping`, `execute_luau`,
`get_hierarchy`, `get_instance`, `list_children`, `list_services`,
`search_instances`, `set_property`, `create_instance`, `delete_instance`,
`move_instance`, `read_script`, `write_script`, `list_scripts`, `playtest`.

## Property value encoding

Roblox datatypes that JSON cannot represent are encoded as tagged objects,
both directions:

```json
{ "__type": "Vector3", "x": 1, "y": 2, "z": 3 }
{ "__type": "Vector2", "x": 1, "y": 2 }
{ "__type": "Color3", "r": 1, "g": 0.5, "b": 0 }
{ "__type": "UDim2", "scaleX": 0, "offsetX": 200, "scaleY": 0, "offsetY": 100 }
{ "__type": "CFrame", "components": [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0] }
{ "__type": "BrickColor", "name": "Really red" }
{ "__type": "EnumItem", "value": "Enum.Material.Plastic" }
{ "__type": "Instance", "path": "game.Workspace.Baseplate" }
```

Plain JSON primitives (`string`, `number`, `boolean`) are assigned as-is.
Property reads enumerate a broad candidate list per instance and skip
anything the class does not support.

## Limitations

- **Studio only.** The plugin refuses to run outside Roblox Studio's plugin
  security context. Published/shared plugins may additionally need HTTP
  access enabled for the place (`Game Settings → Security → Allow HTTP
  Requests`) depending on how they are distributed; a local plugins-folder
  install in Studio does not need publishing.
- **`execute_luau` output capture is best-effort.** The plugin temporarily
  replaces `print`/`warn`/`error` in its own environment while the chunk
  runs. Output produced through other channels (e.g. C++-side engine logs)
  still appears in Studio's Output window but may not reach
  `roblox_get_console`.
- **Playtest control is not implemented.** The plugin API available to this
  build does not expose starting/stopping a playtest, so
  `spearmint_playtest` reports `supported: false` against a real place.
  Use Studio's Play/Stop buttons.
- **Polling latency.** Commands are delivered on the next long-poll cycle,
  so expect up to a few hundred milliseconds of latency. `HttpService`
  requests time out around 30 s, which is why the poll window is 25 s.
- **`Source` reads/writes** work from the plugin context in Studio; they
  would not be available to a regular server/client `Script`.
