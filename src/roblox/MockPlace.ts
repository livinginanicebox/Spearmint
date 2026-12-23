import { SpearmintError } from "../errors.js";
import type { InstanceDetail, InstanceSummary, InstanceTreeNode } from "../bridge/types.js";

export interface InstanceNode {
  name: string;
  className: string;
  properties: Record<string, unknown>;
  children: InstanceNode[];
  /** Luau source for Script / LocalScript / ModuleScript nodes. */
  source?: string;
}

export const SCRIPT_CLASSES = ["Script", "LocalScript", "ModuleScript"] as const;

export function isScriptClass(className: string): boolean {
  return (SCRIPT_CLASSES as readonly string[]).includes(className);
}

const CLASS_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const PROPERTY_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function validateClassName(className: string): void {
  if (!CLASS_NAME_PATTERN.test(className)) {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `Invalid className "${className}". Class names must be identifiers such as "Part" or "Script".`
    );
  }
}

export function validateInstanceName(name: string): void {
  if (name.length === 0 || name.includes(".") || name.includes("/")) {
    throw new SpearmintError(
      "INVALID_ARGUMENT",
      `Invalid instance name "${name}". Names must be non-empty and must not contain "." or "/".`
    );
  }
}

export function validatePropertyName(property: string): void {
  if (!PROPERTY_NAME_PATTERN.test(property)) {
    throw new SpearmintError("INVALID_ARGUMENT", `Invalid property name "${property}".`);
  }
}

/**
 * Splits a dotted (or slashed) instance path into segments and drops the
 * leading "game" segment, because the root DataModel always addresses the
 * place itself. `game.Workspace.Baseplate`, `Workspace.Baseplate` and
 * `Workspace/Baseplate` therefore all resolve the same way.
 */
export function parsePath(path: string): string[] {
  if (typeof path !== "string" || path.trim() === "") {
    throw new SpearmintError("INVALID_PATH", "Path must be a non-empty string.");
  }
  const segments = path
    .trim()
    .split(/[./]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length > 0 && segments[0] === "game") {
    segments.shift();
  }
  return segments;
}

function node(
  name: string,
  className: string,
  properties: Record<string, unknown> = {},
  children: InstanceNode[] = [],
  source?: string
): InstanceNode {
  const result: InstanceNode = { name, className, properties, children };
  if (source !== undefined) {
    result.source = source;
  }
  return result;
}

export function createSeedPlace(): InstanceNode {
  return node("game", "DataModel", { PlaceId: 0 }, [
    node("Workspace", "Workspace", {}, [
      node("Baseplate", "Part", {
        Size: { __type: "Vector3", x: 512, y: 16, z: 512 },
        Position: { __type: "Vector3", x: 0, y: -8, z: 0 },
        Anchored: true,
        Material: "Plastic",
        Color: { __type: "Color3", r: 0.35, g: 0.35, b: 0.35 }
      }),
      node("SpawnLocation", "SpawnLocation", {
        Position: { __type: "Vector3", x: 0, y: 0.5, z: 0 },
        Anchored: true,
        Neutral: true
      }),
      node("Part", "Part", {
        Position: { __type: "Vector3", x: 4, y: 3, z: 0 },
        Size: { __type: "Vector3", x: 4, y: 4, z: 4 },
        Anchored: false,
        Material: "Plastic"
      })
    ]),
    node("Lighting", "Lighting", { GlobalShadows: true, Technology: "Voxel" }),
    node("ReplicatedStorage", "ReplicatedStorage", {}, [
      node(
        "SharedConfig",
        "ModuleScript",
        {},
        [],
        [
          "-- SharedConfig (mock ModuleScript)",
          "local SharedConfig = {",
          '    Greeting = "Hello from Spearmint mock place",',
          "    MaxPlayers = 12,",
          "}",
          "",
          "return SharedConfig",
          ""
        ].join("\n")
      )
    ]),
    node("ServerScriptService", "ServerScriptService", {}, [
      node(
        "WelcomeServer",
        "Script",
        { Disabled: false },
        [],
        [
          "-- WelcomeServer (mock Script)",
          'print("Welcome to the Spearmint mock place!")',
          ""
        ].join("\n")
      )
    ]),
    node("ServerStorage", "ServerStorage"),
    node("StarterGui", "StarterGui", {}, [
      node("SampleGui", "ScreenGui", { Enabled: true }, [
        node("Frame", "Frame", {
          Size: { __type: "UDim2", scaleX: 0, offsetX: 200, scaleY: 0, offsetY: 100 }
        })
      ])
    ]),
    node("StarterPlayer", "StarterPlayer", {}, [
      node("StarterPlayerScripts", "StarterPlayerScripts", {}, [
        node(
          "ClientBootstrap",
          "LocalScript",
          {},
          [],
          ['-- ClientBootstrap (mock LocalScript)', 'print("Client bootstrap running")', ""].join("\n")
        )
      ])
    ]),
    node("StarterPack", "StarterPack"),
    node("SoundService", "SoundService"),
    node("Teams", "Teams")
  ]);
}

interface LocatedNode {
  target: InstanceNode;
  parent: InstanceNode | null;
}

/** In-memory instance tree used by the mock bridge. */
export class MockPlace {
  readonly root: InstanceNode;

  constructor(root: InstanceNode = createSeedPlace()) {
    this.root = root;
  }

  resolvePath(path: string): InstanceNode {
    return this.locate(path).target;
  }

  tryResolvePath(path: string): InstanceNode | undefined {
    try {
      return this.resolvePath(path);
    } catch {
      return undefined;
    }
  }

  /** Canonical dotted path for a node, e.g. "game.Workspace.Baseplate". */
  pathOf(target: InstanceNode): string | undefined {
    const segments: string[] = [];
    const visit = (current: InstanceNode, trail: string[]): boolean => {
      if (current === target) {
        segments.push(...trail);
        return true;
      }
      for (const child of current.children) {
        if (visit(child, [...trail, child.name])) {
          return true;
        }
      }
      return false;
    };
    return visit(this.root, []) ? `game${segments.map((s) => `.${s}`).join("")}` : undefined;
  }

  listServices(): InstanceSummary[] {
    return this.root.children.map((child) => this.summarize(child));
  }

  serializeTree(start: InstanceNode, maxDepth: number): InstanceTreeNode {
    const build = (current: InstanceNode, depth: number): InstanceTreeNode => {
      const summary = this.summarize(current);
      const treeNode: InstanceTreeNode = {
        ...summary,
        properties: { ...current.properties },
        children: [],
        childCount: current.children.length
      };
      if (depth < maxDepth) {
        treeNode.children = current.children.map((child) => build(child, depth + 1));
      }
      return treeNode;
    };
    return build(start, 0);
  }

  detail(target: InstanceNode): InstanceDetail {
    const result: InstanceDetail = {
      ...this.summarize(target),
      properties: { ...target.properties },
      children: target.children.map((child) => this.summarize(child)),
      childCount: target.children.length,
      sourcePreview: null
    };
    if (target.source !== undefined) {
      result.sourcePreview = target.source.length > 500 ? `${target.source.slice(0, 500)}…` : target.source;
    }
    return result;
  }

  summarize(target: InstanceNode): InstanceSummary {
    return {
      name: target.name,
      className: target.className,
      path: this.pathOf(target) ?? `game.${target.name}`
    };
  }

  search(
    query: string,
    options: { className?: string; rootPath?: string; limit?: number } = {}
  ): InstanceSummary[] {
    const needle = query.toLowerCase();
    const start = options.rootPath ? this.resolvePath(options.rootPath) : this.root;
    const limit = options.limit ?? 100;
    const results: InstanceSummary[] = [];
    const visit = (current: InstanceNode): void => {
      if (results.length >= limit) {
        return;
      }
      const matchesName = current.name.toLowerCase().includes(needle);
      const matchesClass = !options.className || current.className === options.className;
      if (current !== this.root && matchesName && matchesClass) {
        results.push(this.summarize(current));
      }
      for (const child of current.children) {
        visit(child);
        if (results.length >= limit) {
          return;
        }
      }
    };
    visit(start);
    return results;
  }

  findScripts(rootPath?: string): InstanceSummary[] {
    const start = rootPath ? this.resolvePath(rootPath) : this.root;
    const results: InstanceSummary[] = [];
    const visit = (current: InstanceNode): void => {
      if (isScriptClass(current.className)) {
        results.push(this.summarize(current));
      }
      for (const child of current.children) {
        visit(child);
      }
    };
    visit(start);
    return results;
  }

  createInstance(
    className: string,
    parentPath: string | undefined,
    name: string | undefined,
    properties: Record<string, unknown> | undefined
  ): InstanceNode {
    validateClassName(className);
    const instanceName = name ?? className;
    validateInstanceName(instanceName);
    const parent = parentPath ? this.resolvePath(parentPath) : this.root;
    if (parent.children.some((child) => child.name === instanceName)) {
      throw new SpearmintError(
        "INVALID_ARGUMENT",
        `Parent ${this.pathOf(parent)} already has a child named "${instanceName}". Instance names must be unique among siblings in the mock place so paths stay unambiguous.`
      );
    }
    const created = node(instanceName, className, { ...(properties ?? {}) });
    if (isScriptClass(className)) {
      created.source = typeof created.properties.Source === "string" ? (created.properties.Source as string) : "";
      delete created.properties.Source;
    }
    parent.children.push(created);
    return created;
  }

  deleteInstance(path: string): InstanceSummary {
    const { target, parent } = this.locate(path);
    if (parent === null) {
      throw new SpearmintError("INVALID_ARGUMENT", "The game DataModel root cannot be deleted.");
    }
    const summary = this.summarize(target);
    parent.children = parent.children.filter((child) => child !== target);
    return summary;
  }

  moveInstance(path: string, newParentPath: string): InstanceNode {
    const { target, parent } = this.locate(path);
    if (parent === null) {
      throw new SpearmintError("INVALID_ARGUMENT", "The game DataModel root cannot be moved.");
    }
    const newParent = this.resolvePath(newParentPath);
    if (newParent === target || this.isDescendantOf(newParent, target)) {
      throw new SpearmintError(
        "INVALID_ARGUMENT",
        `Cannot move ${path} into itself or one of its own descendants.`
      );
    }
    if (newParent.children.some((child) => child !== target && child.name === target.name)) {
      throw new SpearmintError(
        "INVALID_ARGUMENT",
        `New parent ${this.pathOf(newParent)} already has a child named "${target.name}".`
      );
    }
    parent.children = parent.children.filter((child) => child !== target);
    newParent.children.push(target);
    return target;
  }

  setProperty(target: InstanceNode, property: string, value: unknown): void {
    validatePropertyName(property);
    if (property === "Source" && isScriptClass(target.className)) {
      if (typeof value !== "string") {
        throw new SpearmintError("INVALID_ARGUMENT", `Source of ${target.className} must be a string.`);
      }
      target.source = value;
      return;
    }
    if (property === "Name") {
      if (typeof value !== "string") {
        throw new SpearmintError("INVALID_ARGUMENT", "Name must be a string.");
      }
      validateInstanceName(value);
      const located = this.locate(this.pathOf(target) ?? "");
      if (located.parent === null) {
        throw new SpearmintError("INVALID_ARGUMENT", "The game DataModel root cannot be renamed.");
      }
      const siblings = located.parent;
      if (siblings && siblings.children.some((child) => child !== target && child.name === value)) {
        throw new SpearmintError("INVALID_ARGUMENT", `A sibling named "${value}" already exists.`);
      }
      target.name = value;
      return;
    }
    if (property === "ClassName") {
      throw new SpearmintError("INVALID_ARGUMENT", "ClassName is read-only and cannot be changed.");
    }
    target.properties[property] = value;
  }

  private isDescendantOf(candidate: InstanceNode, ancestor: InstanceNode): boolean {
    return ancestor.children.some(
      (child) => child === candidate || this.isDescendantOf(candidate, child)
    );
  }

  private locate(path: string): LocatedNode {
    const segments = parsePath(path);
    let current = this.root;
    let parent: InstanceNode | null = null;
    for (const segment of segments) {
      const next = current.children.find((child) => child.name === segment);
      if (!next) {
        throw new SpearmintError(
          "NOT_FOUND",
          `No instance found at "${path}" (missing "${segment}" under "${this.pathOf(current)}").`
        );
      }
      parent = current;
      current = next;
    }
    return { target: current, parent };
  }
}
