import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { SpearmintError } from "../src/errors.js";

describe("loadConfig", () => {
  it("uses defaults when no env is set", () => {
    const config = loadConfig({});
    expect(config.mode).toBe("auto");
    expect(config.bridgeHost).toBe("127.0.0.1");
    expect(config.bridgePort).toBe(47321);
    expect(config.bridgeToken).toBeUndefined();
    expect(config.commandTimeoutMs).toBe(10_000);
  });

  it("parses overrides", () => {
    const config = loadConfig({
      SPEARMINT_MODE: "mock",
      SPEARMINT_BRIDGE_PORT: "0",
      SPEARMINT_BRIDGE_TOKEN: "secret",
      SPEARMINT_LOG_LEVEL: "debug"
    });
    expect(config.mode).toBe("mock");
    expect(config.bridgePort).toBe(0);
    expect(config.bridgeToken).toBe("secret");
    expect(config.logLevel).toBe("debug");
  });

  it("rejects an invalid mode", () => {
    expect(() => loadConfig({ SPEARMINT_MODE: "banana" })).toThrowError(SpearmintError);
  });

  it("rejects a non-integer port", () => {
    expect(() => loadConfig({ SPEARMINT_BRIDGE_PORT: "soon" })).toThrowError(/integer/);
  });

  it("rejects an out-of-range port", () => {
    expect(() => loadConfig({ SPEARMINT_BRIDGE_PORT: "70000" })).toThrowError(/65535/);
  });
});
