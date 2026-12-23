--[[
	Spearmint Bridge — Roblox Studio plugin

	Install: copy this file into your Roblox Studio plugins folder
	(see plugin/README.md), then use the "Spearmint" toolbar button in
	Studio to start/stop the bridge connection.

	The plugin long-polls the Spearmint MCP server (GET /poll),
	executes each command against the open place, and posts the
	outcome back (POST /result). No code runs until you press the
	Spearmint button and an MCP client sends a command.

	Remote-agent mode: when an agent (e.g. Arena) runs the server in
	the cloud, set bridgeUrl below to the public ngrok URL printed by
	`npm run tunnel` in that session, and token to the same
	SPEARMINT_BRIDGE_TOKEN the server was started with. See
	AGENT-INSTRUCTIONS.md in the Spearmint repo.
]]

local RunService = game:GetService("RunService")
local HttpService = game:GetService("HttpService")

if not RunService:IsStudio() then
	return
end

-- =====================================================================
-- Configuration — keep in sync with the Spearmint MCP server env vars:
--   SPEARMINT_BRIDGE_PORT (default 47321), or for remote-agent mode the
--   public ngrok URL from `npm run tunnel` (https://…ngrok-free.app)
--   SPEARMINT_BRIDGE_TOKEN (required for any public/ngrok URL; may be
--   left empty only for a loopback bridgeUrl with no server token)
-- =====================================================================
local CONFIG = {
	bridgeUrl = "http://127.0.0.1:47321",
	token = "",
	pluginVersion = "0.2.0",
}

local PLUGIN_NAME = "Spearmint"
local SCRIPT_CLASSES = {
	Script = true,
	LocalScript = true,
	ModuleScript = true,
}

-- Candidate properties enumerated by get_instance / get_hierarchy.
-- Reading a property that does not exist on a class errors, which we
-- catch per-property, so this list can safely be broad.
local PROPERTY_CANDIDATES = {
	"Anchored",
	"CanCollide",
	"CanQuery",
	"CanTouch",
	"Color",
	"Disabled",
	"Enabled",
	"GlobalShadows",
	"Locked",
	"Material",
	"Name",
	"Neutral",
	"Orientation",
	"Position",
	"PrimaryPart",
	"Size",
	"Source",
	"Text",
	"Transparency",
	"Technology",
	"Value",
	"Visible",
}

local clientId = HttpService:GenerateGUID(false)
local enabled = false
local loopRunning = false

-- =====================================================================
-- Small helpers
-- =====================================================================

local function authHeaders()
	-- ngrok-skip-browser-warning keeps free ngrok tunnels from answering
	-- browser-warning interstitial pages instead of the bridge API.
	-- It is harmless when bridgeUrl is a plain loopback address.
	local headers = { ["ngrok-skip-browser-warning"] = "true" }
	if CONFIG.token ~= "" then
		headers["Authorization"] = "Bearer " .. CONFIG.token
	end
	return headers
end

local function request(options)
	-- Merge, don't replace: callers set Content-Type for POST bodies.
	local headers = authHeaders()
	if type(options.Headers) == "table" then
		for key, value in pairs(options.Headers) do
			headers[key] = value
		end
	end
	options.Headers = headers
	return HttpService:RequestAsync(options)
end

local function parsePath(path)
	local segments = {}
	if type(path) ~= "string" then
		return segments
	end
	for segment in string.gmatch(path, "[^./]+") do
		table.insert(segments, segment)
	end
	if segments[1] == "game" then
		table.remove(segments, 1)
	end
	return segments
end

local function instancePath(instance)
	local names = {}
	local current = instance
	while current ~= nil and current ~= game do
		table.insert(names, 1, current.Name)
		current = current.Parent
	end
	return "game" .. (table.concat(names, ".") ~= "" and "." .. table.concat(names, ".") or "")
end

local function resolvePath(path)
	local segments = parsePath(path)
	local current = game
	for _, segment in ipairs(segments) do
		local child = current:FindFirstChild(segment)
		if child == nil then
			error("No instance found at \"" .. tostring(path) .. "\" (missing \"" .. segment .. "\")")
		end
		current = child
	end
	return current
end

local function isDescendantOf(candidate, ancestor)
	local current = candidate.Parent
	while current ~= nil do
		if current == ancestor then
			return true
		end
		current = current.Parent
	end
	return false
end

-- =====================================================================
-- Value encoding (Roblox datatype -> JSON-friendly table)
-- =====================================================================

local function encodeValue(value)
	local valueType = typeof(value)
	if valueType == "Vector3" then
		return { __type = "Vector3", x = value.X, y = value.Y, z = value.Z }
	elseif valueType == "Vector2" then
		return { __type = "Vector2", x = value.X, y = value.Y }
	elseif valueType == "Color3" then
		return { __type = "Color3", r = value.R, g = value.G, b = value.B }
	elseif valueType == "UDim2" then
		return {
			__type = "UDim2",
			scaleX = value.X.Scale,
			offsetX = value.X.Offset,
			scaleY = value.Y.Scale,
			offsetY = value.Y.Offset,
		}
	elseif valueType == "CFrame" then
		return { __type = "CFrame", components = { value:GetComponents() } }
	elseif valueType == "BrickColor" then
		return { __type = "BrickColor", name = value.Name }
	elseif valueType == "EnumItem" then
		return { __type = "EnumItem", value = tostring(value) }
	elseif valueType == "Instance" then
		return { __type = "Instance", path = instancePath(value) }
	elseif valueType == "boolean" or valueType == "number" or valueType == "string" then
		return value
	elseif valueType == "nil" then
		return nil
	else
		return tostring(value)
	end
end

local function decodeValue(value)
	if type(value) ~= "table" then
		return value
	end
	local kind = value.__type
	if kind == "Vector3" then
		return Vector3.new(value.x or 0, value.y or 0, value.z or 0)
	elseif kind == "Vector2" then
		return Vector2.new(value.x or 0, value.y or 0)
	elseif kind == "Color3" then
		return Color3.new(value.r or 0, value.g or 0, value.b or 0)
	elseif kind == "UDim2" then
		return UDim2.new(value.scaleX or 0, value.offsetX or 0, value.scaleY or 0, value.offsetY or 0)
	elseif kind == "CFrame" then
		local components = value.components
		if type(components) == "table" and #components >= 3 then
			return CFrame.new(table.unpack(components))
		end
		return CFrame.new()
	elseif kind == "BrickColor" then
		return BrickColor.new(value.name or "Medium stone grey")
	elseif kind == "EnumItem" then
		local text = tostring(value.value or "")
		local parts = {}
		for part in string.gmatch(text, "[^%.]+") do
			table.insert(parts, part)
		end
		local enumTypeName = parts[#parts - 1]
		local itemName = parts[#parts]
		if enumTypeName ~= nil and itemName ~= nil then
			local enumType = (Enum :: any)[enumTypeName]
			if enumType ~= nil then
				local ok, item = pcall(function()
					return enumType[itemName]
				end)
				if ok then
					return item
				end
			end
		end
		return value.value
	elseif kind == "Instance" then
		return resolvePath(value.path)
	else
		return value
	end
end

local function assignProperty(instance, property, rawValue)
	if property == "ClassName" then
		error("ClassName is read-only and cannot be changed")
	end
	-- Source is handled by the script commands, but assigning it here is
	-- fine too; scripts accept Source writes from plugins.
	instance[property] = decodeValue(rawValue)
end

local function readProperties(instance)
	local properties = {}
	for _, property in ipairs(PROPERTY_CANDIDATES) do
		if property ~= "Source" then
			local ok, value = pcall(function()
				return instance[property]
			end)
			if ok and value ~= nil then
				if typeof(value) == "Instance" then
					properties[property] = { __type = "Instance", path = instancePath(value) }
				else
					properties[property] = encodeValue(value)
				end
			end
		end
	end
	return properties
end

local function summarize(instance)
	return {
		name = instance.Name,
		className = instance.ClassName,
		path = instancePath(instance),
	}
end

local function detail(instance)
	local children = {}
	for _, child in ipairs(instance:GetChildren()) do
		table.insert(children, summarize(child))
	end
	local result = {
		name = instance.Name,
		className = instance.ClassName,
		path = instancePath(instance),
		properties = readProperties(instance),
		children = children,
		childCount = #children,
		sourcePreview = nil,
	}
	if SCRIPT_CLASSES[instance.ClassName] then
		local ok, source = pcall(function()
			return instance.Source
		end)
		if ok and type(source) == "string" then
			if string.len(source) > 500 then
				result.sourcePreview = string.sub(source, 1, 500) .. "…"
			else
				result.sourcePreview = source
			end
		end
	end
	return result
end

local function serializeTree(instance, maxDepth, depth)
	local node = {
		name = instance.Name,
		className = instance.ClassName,
		path = instancePath(instance),
		properties = readProperties(instance),
		children = {},
		childCount = #instance:GetChildren(),
	}
	if depth < maxDepth then
		for _, child in ipairs(instance:GetChildren()) do
			table.insert(node.children, serializeTree(child, maxDepth, depth + 1))
		end
	end
	return node
end

local function walk(instance, visit)
	visit(instance)
	for _, child in ipairs(instance:GetChildren()) do
		walk(child, visit)
	end
end

-- =====================================================================
-- Console forwarding
-- =====================================================================

local function pushConsole(level, message)
	task.spawn(function()
		pcall(function()
			request({
				Url = CONFIG.bridgeUrl .. "/console",
				Method = "POST",
				Headers = { ["Content-Type"] = "application/json" },
				Body = HttpService:JSONEncode({
					clientId = clientId,
					level = level,
					message = message,
					source = "plugin:execute_luau",
				}),
			})
		end)
	end)
end

-- =====================================================================
-- Command handlers (mirror the BridgeCommand union on the server)
-- =====================================================================

local handlers = {}

handlers.ping = function(_command)
	return {
		ok = true,
		mode = "roblox",
		pluginVersion = CONFIG.pluginVersion,
		placeName = game.Name,
		placeId = game.PlaceId,
		timestamp = os.date("!%Y-%m-%dT%H:%M:%SZ"),
	}
end

handlers.execute_luau = function(command)
	local code = command.code
	if type(code) ~= "string" or code == "" then
		error("execute_luau requires a non-empty code string")
	end
	if loadstring == nil then
		error("This Studio plugin context does not expose loadstring, so execute_luau is unavailable")
	end
	local chunk, compileError = loadstring(code, "SpearmintExecute")
	if chunk == nil then
		error("Luau compile error: " .. tostring(compileError))
	end

	-- Best-effort output capture: temporarily replace the plugin's
	-- print/warn/error globals, which the loaded chunk shares. Output
	-- produced through other means still appears in Studio's Output.
	local captured = {}
	local originalPrint, originalWarn, originalError = print, warn, error
	local function capture(level)
		return function(...)
			local parts = {}
			local args = { ... }
			for index = 1, select("#", ...) do
				table.insert(parts, tostring(args[index]))
			end
			table.insert(captured, { level = level, message = table.concat(parts, " ") })
		end
	end
	print = capture("log")
	warn = capture("warn")
	error = function(message, _level)
		table.insert(captured, { level = "error", message = tostring(message) })
		-- Re-raise with the original error so pcall below reports it.
		originalError(message, 0)
	end

	local results = { pcall(chunk) }

	print, warn, error = originalPrint, originalWarn, originalError

	local ok = results[1]
	if not ok then
		for _, entry in ipairs(captured) do
			pushConsole(entry.level, entry.message)
		end
		error("Luau runtime error: " .. tostring(results[2]))
	end

	for _, entry in ipairs(captured) do
		pushConsole(entry.level, entry.message)
	end

	return {
		output = captured,
		returnValue = encodeValue(results[2]),
		returnCount = #results - 1,
	}
end

handlers.get_hierarchy = function(command)
	local root = command.rootPath ~= nil and resolvePath(command.rootPath) or game
	local maxDepth = command.maxDepth or 3
	if maxDepth > 20 then
		maxDepth = 20
	end
	return serializeTree(root, maxDepth, 0)
end

handlers.get_instance = function(command)
	return detail(resolvePath(command.path))
end

handlers.list_children = function(command)
	local instance = resolvePath(command.path)
	local result = {}
	for _, child in ipairs(instance:GetChildren()) do
		table.insert(result, summarize(child))
	end
	return result
end

handlers.list_services = function(command)
	local result = {}
	for _, child in ipairs(game:GetChildren()) do
		table.insert(result, summarize(child))
	end
	return result
end

handlers.search_instances = function(command)
	local query = string.lower(tostring(command.query or ""))
	local start = command.rootPath ~= nil and resolvePath(command.rootPath) or game
	local limit = command.limit or 100
	local results = {}
	walk(start, function(instance)
		if #results >= limit or instance == game then
			return
		end
		local matchesName = string.find(string.lower(instance.Name), query, 1, true) ~= nil
		local matchesClass = command.className == nil or instance.ClassName == command.className
		if matchesName and matchesClass then
			table.insert(results, summarize(instance))
		end
	end)
	return { query = command.query, count = #results, results = results }
end

handlers.set_property = function(command)
	local instance = resolvePath(command.path)
	assignProperty(instance, command.property, command.value)
	return {
		path = instancePath(instance),
		property = command.property,
		value = encodeValue(decodeValue(command.value)),
		instance = detail(instance),
	}
end

handlers.create_instance = function(command)
	local className = command.className
	if type(className) ~= "string" or className == "" then
		error("create_instance requires a className")
	end
	local parent = command.parentPath ~= nil and resolvePath(command.parentPath) or game

	local ok, instance = pcall(function()
		return Instance.new(className)
	end)
	if not ok or instance == nil then
		error("Could not create instance of class \"" .. tostring(className) .. "\": " .. tostring(instance))
	end

	if type(command.name) == "string" and command.name ~= "" then
		instance.Name = command.name
	end

	if type(command.properties) == "table" then
		for property, value in pairs(command.properties) do
			local propertyOk, propertyError = pcall(assignProperty, instance, property, value)
			if not propertyOk then
				instance:Destroy()
				error("Failed to set property \"" .. tostring(property) .. "\": " .. tostring(propertyError))
			end
		end
	end

	instance.Parent = parent
	return detail(instance)
end

handlers.delete_instance = function(command)
	local instance = resolvePath(command.path)
	if instance == game then
		error("The game DataModel root cannot be deleted")
	end
	local summary = summarize(instance)
	instance:Destroy()
	summary.deleted = true
	return summary
end

handlers.move_instance = function(command)
	local instance = resolvePath(command.path)
	local newParent = resolvePath(command.newParentPath)
	if instance == game then
		error("The game DataModel root cannot be moved")
	end
	if newParent == instance or isDescendantOf(newParent, instance) then
		error("Cannot move an instance into itself or one of its own descendants")
	end
	instance.Parent = newParent
	return detail(instance)
end

handlers.read_script = function(command)
	local instance = resolvePath(command.path)
	if not SCRIPT_CLASSES[instance.ClassName] then
		error("\"" .. tostring(command.path) .. "\" is a " .. instance.ClassName .. ", not a script")
	end
	return {
		path = instancePath(instance),
		name = instance.Name,
		className = instance.ClassName,
		source = instance.Source,
	}
end

handlers.write_script = function(command)
	local instance = resolvePath(command.path)
	if not SCRIPT_CLASSES[instance.ClassName] then
		error("\"" .. tostring(command.path) .. "\" is a " .. instance.ClassName .. ", not a script")
	end
	if type(command.source) ~= "string" then
		error("write_script requires a source string")
	end
	instance.Source = command.source
	return {
		path = instancePath(instance),
		name = instance.Name,
		className = instance.ClassName,
		bytes = string.len(command.source),
	}
end

handlers.list_scripts = function(command)
	local start = command.rootPath ~= nil and resolvePath(command.rootPath) or game
	local results = {}
	walk(start, function(instance)
		if SCRIPT_CLASSES[instance.ClassName] then
			table.insert(results, summarize(instance))
		end
	end)
	return { count = #results, scripts = results }
end

handlers.playtest = function(command)
	if command.action == "status" then
		return {
			action = "status",
			state = "unknown",
			supported = false,
			mode = "roblox",
			note = "The Roblox plugin API does not expose playtest control to this plugin build; start and stop playtests from the Studio Test tab.",
		}
	end
	error("Playtest control (\"" .. tostring(command.action) .. "\") is not available through the Roblox plugin API in this build; use Studio's Play/Stop buttons")
	return nil
end

local function handleCommand(command)
	if type(command) ~= "table" or type(command.kind) ~= "string" then
		error("Command envelope is missing a kind")
	end
	local handler = handlers[command.kind]
	if handler == nil then
		error("Unknown bridge command kind: " .. tostring(command.kind))
	end
	return handler(command)
end

-- =====================================================================
-- Poll loop
-- =====================================================================

local function pollOnce()
	local query = "?clientId="
		.. clientId
		.. "&version="
		.. CONFIG.pluginVersion
		.. "&placeId="
		.. tostring(game.PlaceId)
		.. "&placeName="
		.. HttpService:UrlEncode(game.Name)

	local response = request({
		Url = CONFIG.bridgeUrl .. "/poll" .. query,
		Method = "GET",
	})

	if response.StatusCode == 204 then
		return -- long-poll window elapsed with no command; poll again
	end
	if response.StatusCode ~= 200 then
		error("Bridge poll failed with HTTP " .. tostring(response.StatusCode))
	end

	local envelope = HttpService:JSONDecode(response.Body)
	local ok, result = pcall(handleCommand, envelope.command)

	local body = {
		clientId = clientId,
		id = envelope.id,
		ok = ok,
	}
	if ok then
		body.result = result
	else
		body.error = tostring(result)
	end

	local postResponse = request({
		Url = CONFIG.bridgeUrl .. "/result",
		Method = "POST",
		Headers = { ["Content-Type"] = "application/json" },
		Body = HttpService:JSONEncode(body),
	})
	if postResponse.StatusCode ~= 200 then
		warn(
			"[Spearmint] Bridge rejected the result for command "
				.. tostring(envelope.id)
				.. " (HTTP "
				.. tostring(postResponse.StatusCode)
				.. ")"
		)
	end
end

local function startLoop()
	if loopRunning then
		return
	end
	loopRunning = true
	task.spawn(function()
		while enabled do
			local ok, err = pcall(pollOnce)
			if not ok then
				warn("[Spearmint] Bridge connection error: " .. tostring(err) .. " (retrying in 2s)")
				task.wait(2)
			end
		end
		loopRunning = false
	end)
end

-- =====================================================================
-- Toolbar button + lifecycle
-- =====================================================================

local toolbar = plugin:CreateToolbar(PLUGIN_NAME)
local button = toolbar:CreateButton("SpearmintBridge", "Spearmint", "", "Start/stop the Spearmint bridge connection")
button.ClickableWhenViewportHidden = true

local function setEnabled(value)
	enabled = value
	button:SetActive(enabled)
	if enabled then
		startLoop()
	end
end

button.Click:Connect(function()
	setEnabled(not enabled)
end)

plugin.Unloading:Connect(function()
	setEnabled(false)
end)

-- Auto-connect when Studio loads the plugin; the button toggles it.
setEnabled(true)
