import { describe, expect, it } from "vitest";
import { isLoopbackHost, loadConfig } from "../src/config.js";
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

  it("defaults publicUrl to undefined (local mode)", () => {
    expect(loadConfig({}).publicUrl).toBeUndefined();
  });

  it("accepts a public URL when a token is set (remote-agent mode)", () => {
    const config = loadConfig({
      SPEARMINT_PUBLIC_URL: "https://abc123.ngrok-free.app/",
      SPEARMINT_BRIDGE_TOKEN: "secret"
    });
    expect(config.publicUrl).toBe("https://abc123.ngrok-free.app");
  });

  it("refuses a public URL without a bridge token", () => {
    expect(() => loadConfig({ SPEARMINT_PUBLIC_URL: "https://abc123.ngrok-free.app" })).toThrowError(
      /SPEARMINT_BRIDGE_TOKEN is required when SPEARMINT_PUBLIC_URL is set/
    );
  });

  it("refuses a non-loopback bind without a bridge token", () => {
    expect(() => loadConfig({ SPEARMINT_BRIDGE_HOST: "0.0.0.0" })).toThrowError(/not a loopback/);
    const config = loadConfig({ SPEARMINT_BRIDGE_HOST: "0.0.0.0", SPEARMINT_BRIDGE_TOKEN: "secret" });
    expect(config.bridgeHost).toBe("0.0.0.0");
  });

  it("rejects malformed public URLs", () => {
    expect(() =>
      loadConfig({ SPEARMINT_PUBLIC_URL: "not-a-url", SPEARMINT_BRIDGE_TOKEN: "secret" })
    ).toThrowError(/valid URL/);
    expect(() =>
      loadConfig({ SPEARMINT_PUBLIC_URL: "ftp://example.com", SPEARMINT_BRIDGE_TOKEN: "secret" })
    ).toThrowError(/http or https/);
  });

  it("recognises loopback hosts", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.0.0.53")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.10")).toBe(false);
  });
});
