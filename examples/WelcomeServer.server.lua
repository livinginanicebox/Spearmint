-- WelcomeServer — a small example Script for the Spearmint mock place.
-- The mock bridge seeds an equivalent Script at
-- game.ServerScriptService.WelcomeServer so the tools have something to
-- read before you connect Roblox Studio.

local Players = game:GetService("Players")

Players.PlayerAdded:Connect(function(player)
	print(`{player.Name} joined — welcome to the place!`)
end)
