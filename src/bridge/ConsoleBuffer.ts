export type ConsoleLevel = "log" | "info" | "warn" | "error" | "output";

export interface ConsoleEntry {
  timestamp: string;
  level: ConsoleLevel;
  message: string;
  source?: string;
}

export interface ConsoleQuery {
  limit?: number;
  level?: ConsoleLevel;
}

const VALID_LEVELS: ConsoleLevel[] = ["log", "info", "warn", "error", "output"];

export function isConsoleLevel(value: unknown): value is ConsoleLevel {
  return typeof value === "string" && (VALID_LEVELS as string[]).includes(value);
}

/**
 * Bounded ring buffer of console output. Entries arrive from the mock
 * bridge (simulated print/warn) and from the Roblox plugin, which
 * forwards its captured output to `POST /console`.
 */
export class ConsoleBuffer {
  private readonly entries: ConsoleEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  push(entry: { level: ConsoleLevel; message: string; source?: string }): ConsoleEntry {
    const stored: ConsoleEntry = {
      timestamp: new Date().toISOString(),
      level: entry.level,
      message: entry.message
    };
    if (entry.source !== undefined) {
      stored.source = entry.source;
    }
    this.entries.push(stored);
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return stored;
  }

  list(query: ConsoleQuery = {}): ConsoleEntry[] {
    const limit = query.limit ?? 100;
    const filtered = query.level
      ? this.entries.filter((entry) => entry.level === query.level)
      : this.entries;
    if (limit <= 0) {
      return [];
    }
    return filtered.slice(-limit);
  }

  clear(): number {
    const count = this.entries.length;
    this.entries.length = 0;
    return count;
  }

  get size(): number {
    return this.entries.length;
  }
}
