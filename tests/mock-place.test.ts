import { beforeEach, describe, expect, it } from "vitest";
import { MockPlace, parsePath } from "../src/roblox/MockPlace.js";
import { SpearmintError } from "../src/errors.js";

describe("parsePath", () => {
  it("treats game.* and bare paths alike", () => {
    expect(parsePath("game.Workspace.Baseplate")).toEqual(["Workspace", "Baseplate"]);
    expect(parsePath("Workspace.Baseplate")).toEqual(["Workspace", "Baseplate"]);
    expect(parsePath("Workspace/Baseplate")).toEqual(["Workspace", "Baseplate"]);
    expect(parsePath("game")).toEqual([]);
  });

  it("rejects empty paths", () => {
    expect(() => parsePath("  ")).toThrowError(SpearmintError);
  });
});

describe("MockPlace", () => {
  let place: MockPlace;

  beforeEach(() => {
    place = new MockPlace();
  });

  it("seeds the standard services", () => {
    const names = place.listServices().map((service) => service.name);
    expect(names).toContain("Workspace");
    expect(names).toContain("ServerScriptService");
    expect(names).toContain("ReplicatedStorage");
  });

  it("resolves nested paths and reports canonical paths", () => {
    const baseplate = place.resolvePath("game.Workspace.Baseplate");
    expect(baseplate.className).toBe("Part");
    expect(place.pathOf(baseplate)).toBe("game.Workspace.Baseplate");
    expect(place.pathOf(place.root)).toBe("game");
  });

  it("throws NOT_FOUND for missing instances", () => {
    try {
      place.resolvePath("game.Workspace.Nope");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SpearmintError);
      expect((err as SpearmintError).code).toBe("NOT_FOUND");
    }
  });

  it("creates, renames, moves, and deletes instances", () => {
    const created = place.createInstance("Folder", "game.Workspace", "Loot", { Transparency: 0 });
    expect(place.pathOf(created)).toBe("game.Workspace.Loot");

    place.setProperty(created, "Name", "Treasure");
    expect(place.pathOf(created)).toBe("game.Workspace.Treasure");

    place.moveInstance("game.Workspace.Treasure", "game.ServerStorage");
    expect(place.pathOf(created)).toBe("game.ServerStorage.Treasure");

    const removed = place.deleteInstance("game.ServerStorage.Treasure");
    expect(removed.path).toBe("game.ServerStorage.Treasure");
    expect(place.tryResolvePath("game.ServerStorage.Treasure")).toBeUndefined();
  });

  it("rejects duplicate sibling names and moving into a subtree", () => {
    expect(() => place.createInstance("Part", "game.Workspace", "Baseplate", undefined)).toThrowError(/already has/);
    expect(() => place.moveInstance("game.Workspace", "game.Workspace.Baseplate")).toThrowError(
      /itself or one of its own/
    );
  });

  it("searches by name substring and class", () => {
    const hits = place.search("base");
    expect(hits.map((hit) => hit.path)).toEqual(["game.Workspace.Baseplate"]);
    expect(place.search("", { className: "Script" }).map((hit) => hit.name)).toEqual(["WelcomeServer"]);
  });

  it("finds scripts and reads their source", () => {
    const scripts = place.findScripts();
    expect(scripts.map((script) => script.className).sort()).toEqual([
      "LocalScript",
      "ModuleScript",
      "Script"
    ]);
    const welcome = place.resolvePath("game.ServerScriptService.WelcomeServer");
    expect(welcome.source).toContain('print("Welcome');
  });

  it("refuses to rename the root into a child name collision and forbids ClassName edits", () => {
    expect(() => place.setProperty(place.root, "ClassName", "Folder")).toThrowError(/read-only/);
    expect(() => place.setProperty(place.root, "Name", "DataModel")).toThrowError(/cannot be renamed/);
  });
});
