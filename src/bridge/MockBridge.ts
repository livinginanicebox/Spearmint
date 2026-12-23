import { SpearmintError } from "../errors.js";
import { isScriptClass, MockPlace, validatePropertyName } from "../roblox/MockPlace.js";
import type { ConsoleBuffer, ConsoleLevel } from "./ConsoleBuffer.js";
import type { BridgeCommand } from "./types.js";

export type MockPlaytestState = "stopped" | "running";

export interface MockLuauOutput {
  level: ConsoleLevel;
  message: string;
}

export interface MockLuauResult {
  mode: "mock";
  simulated: true;
  output: MockLuauOutput[];
  returnValue: unknown;
  ignoredStatements: string[];
  note: string;
}

const MOCK_LUAU_NOTE =
  "The mock bridge does not execute Luau. It recognises print(...)/warn(...) calls with literal arguments " +
  "and a trailing return of a literal; every other statement is reported in ignoredStatements. " +
  "Connect the Roblox Studio plugin (SPEARMINT_MODE=roblox or auto with the plugin running) to execute real Luau.";

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1);
    return inner
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t")
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function parseLiteral(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return unquote(trimmed);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "nil") return null;
  const numeric = Number(trimmed);
  if (trimmed !== "" && !Number.isNaN(numeric)) {
    return numeric;
  }
  return trimmed;
}

function splitTopLevelArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] as string;
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < raw.length) {
        current += raw[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      current += ch;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      current += ch;
    } else if (ch === "," ) {
      args.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim() !== "" || args.length > 0) {
    args.push(current);
  }
  return args.map((arg) => arg.trim()).filter((arg) => arg !== "");
}

/**
 * Simulates the tiny print/warn/return subset of Luau that the mock is
 * willing to "run". Anything else is surfaced explicitly instead of
 * being silently ignored.
 */
export function simulateLuau(
  code: string,
  onOutput?: (level: ConsoleLevel, message: string) => void
): MockLuauResult {
  const output: MockLuauOutput[] = [];
  const ignoredStatements: string[] = [];
  let returnValue: unknown = null;

  const withoutBlockComments = code.replace(/--\[\[[\s\S]*?\]\]/g, "");
  const lines = withoutBlockComments
    .split("\n")
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter((line) => line !== "");

  for (const line of lines) {
    const errorMatch = line.match(/^error\s*\(([\s\S]*)\)\s*;?$/);
    if (errorMatch) {
      const message = String(parseLiteral((errorMatch[1] as string).trim()));
      onOutput?.("error", message);
      throw new SpearmintError("BRIDGE_ERROR", `Mock Luau error(): ${message}`);
    }

    const printMatch = line.match(/^(print|warn)\s*\(([\s\S]*)\)\s*;?$/);
    if (printMatch) {
      const fnName = printMatch[1] as string;
      const level: ConsoleLevel = fnName === "warn" ? "warn" : "log";
      const args = splitTopLevelArgs(printMatch[2] as string).map((arg) => String(parseLiteral(arg)));
      const message = args.join(" ");
      output.push({ level, message });
      onOutput?.(level, message);
      continue;
    }

    const returnMatch = line.match(/^return\s+([\s\S]+?)\s*;?$/);
    if (returnMatch) {
      const rawValue = (returnMatch[1] as string).trim();
      // Only literal returns are simulated; expressions are reported.
      if (/^["']|true|false|nil|-?[\d.]/.test(rawValue)) {
        returnValue = parseLiteral(rawValue);
      } else {
        ignoredStatements.push(line);
      }
      continue;
    }

    ignoredStatements.push(line);
  }

  return {
    mode: "mock",
    simulated: true,
    output,
    returnValue,
    ignoredStatements,
    note: MOCK_LUAU_NOTE
  };
}

/**
 * In-memory Roblox place used when no Studio plugin is connected.
 * Implements the same BridgeCommand dispatch as the real plugin so MCP
 * tools, resources, and tests work end-to-end without Roblox Studio.
 */
export class MockBridge {
  readonly place: MockPlace;
  private readonly consoleBuffer?: ConsoleBuffer;
  private playtestState: MockPlaytestState = "stopped";

  constructor(options: { place?: MockPlace; consoleBuffer?: ConsoleBuffer } = {}) {
    this.place = options.place ?? new MockPlace();
    this.consoleBuffer = options.consoleBuffer;
  }

  getPlaytestState(): MockPlaytestState {
    return this.playtestState;
  }

  async execute(command: BridgeCommand): Promise<unknown> {
    switch (command.kind) {
      case "ping":
        return {
          ok: true,
          mode: "mock",
          timestamp: new Date().toISOString(),
          placeName: "Mock Place",
          serviceCount: this.place.listServices().length
        };

      case "execute_luau":
        return simulateLuau(command.code, (level, message) => {
          this.consoleBuffer?.push({ level, message, source: "mock:execute_luau" });
        });

      case "get_hierarchy": {
        const start = command.rootPath ? this.place.resolvePath(command.rootPath) : this.place.root;
        const maxDepth = Math.min(Math.max(command.maxDepth ?? 3, 0), 20);
        return this.place.serializeTree(start, maxDepth);
      }

      case "get_instance":
        return this.place.detail(this.place.resolvePath(command.path));

      case "list_children": {
        const target = this.place.resolvePath(command.path);
        return target.children.map((child) => this.place.summarize(child));
      }

      case "list_services":
        return this.place.listServices();

      case "search_instances": {
        const results = this.place.search(command.query, {
          className: command.className,
          rootPath: command.rootPath,
          limit: command.limit
        });
        return { query: command.query, count: results.length, results };
      }

      case "set_property": {
        validatePropertyName(command.property);
        const target = this.place.resolvePath(command.path);
        this.place.setProperty(target, command.property, command.value);
        const detail = this.place.detail(target);
        return {
          path: detail.path,
          property: command.property,
          value: command.property === "Source" ? undefined : command.value,
          instance: detail
        };
      }

      case "create_instance": {
        const created = this.place.createInstance(
          command.className,
          command.parentPath,
          command.name,
          command.properties
        );
        return this.place.detail(created);
      }

      case "delete_instance": {
        const removed = this.place.deleteInstance(command.path);
        return { deleted: true, ...removed };
      }

      case "move_instance": {
        const moved = this.place.moveInstance(command.path, command.newParentPath);
        return this.place.detail(moved);
      }

      case "read_script": {
        const target = this.place.resolvePath(command.path);
        if (!isScriptClass(target.className)) {
          throw new SpearmintError(
            "INVALID_ARGUMENT",
            `"${command.path}" is a ${target.className}, not a Script/LocalScript/ModuleScript.`
          );
        }
        return {
          path: this.place.pathOf(target),
          name: target.name,
          className: target.className,
          source: target.source ?? ""
        };
      }

      case "write_script": {
        const target = this.place.resolvePath(command.path);
        if (!isScriptClass(target.className)) {
          throw new SpearmintError(
            "INVALID_ARGUMENT",
            `"${command.path}" is a ${target.className}, not a Script/LocalScript/ModuleScript.`
          );
        }
        if (typeof command.source !== "string") {
          throw new SpearmintError("INVALID_ARGUMENT", "source must be a string.");
        }
        target.source = command.source;
        return {
          path: this.place.pathOf(target),
          name: target.name,
          className: target.className,
          bytes: command.source.length
        };
      }

      case "list_scripts": {
        const scripts = this.place.findScripts(command.rootPath);
        return { count: scripts.length, scripts };
      }

      case "playtest": {
        if (command.action === "start") {
          this.playtestState = "running";
        } else if (command.action === "stop") {
          this.playtestState = "stopped";
        }
        return {
          action: command.action,
          state: this.playtestState,
          mode: "mock",
          note: "Mock playtest state only toggles a flag; no game is actually running."
        };
      }

      default: {
        const exhaustive: never = command;
        throw new SpearmintError("BRIDGE_ERROR", `Unknown bridge command: ${JSON.stringify(exhaustive)}`);
      }
    }
  }
}
