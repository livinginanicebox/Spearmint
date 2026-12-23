import { describe, expect, it } from "vitest";
import {
  buildNgrokArgs,
  parseNgrokTunnels,
  pickTunnelForPort,
  validateTunnelConfig,
  type NgrokTunnelInfo
} from "../src/remote/ngrok.js";

const SAMPLE_TUNNEL: NgrokTunnelInfo = {
  name: "command_line",
  proto: "https",
  publicUrl: "https://abc123.ngrok-free.app",
  localAddr: "localhost:47321"
};

describe("parseNgrokTunnels", () => {
  it("parses a realistic ngrok local-API payload", () => {
    const payload = {
      tunnels: [
        {
          name: "command_line",
          uri: "/api/tunnels/command_line",
          public_url: "https://abc123.ngrok-free.app",
          proto: "https",
          config: { addr: "localhost:47321", inspect: true }
        }
      ],
      uri: "/api/tunnels"
    };
    expect(parseNgrokTunnels(payload)).toEqual([SAMPLE_TUNNEL]);
  });

  it("skips malformed entries and non-payloads", () => {
    expect(parseNgrokTunnels(null)).toEqual([]);
    expect(parseNgrokTunnels({})).toEqual([]);
    expect(parseNgrokTunnels({ tunnels: "nope" })).toEqual([]);
    expect(
      parseNgrokTunnels({
        tunnels: [null, 42, { public_url: 7 }, { public_url: "https://x.example", config: null }]
      })
    ).toEqual([{ name: "", proto: "", publicUrl: "https://x.example", localAddr: "" }]);
  });
});

describe("pickTunnelForPort", () => {
  it("matches ngrok addr formats for the bridge port", () => {
    expect(pickTunnelForPort([SAMPLE_TUNNEL], 47321)?.publicUrl).toBe("https://abc123.ngrok-free.app");
    expect(pickTunnelForPort([{ ...SAMPLE_TUNNEL, localAddr: "http://localhost:47321" }], 47321)).not.toBeNull();
    expect(pickTunnelForPort([{ ...SAMPLE_TUNNEL, localAddr: "47321" }], 47321)).not.toBeNull();
    expect(pickTunnelForPort([SAMPLE_TUNNEL], 9999)).toBeNull();
    // Port 7321 must not match an addr ending in 47321.
    expect(pickTunnelForPort([SAMPLE_TUNNEL], 7321)).toBeNull();
  });

  it("prefers https tunnels over http ones for the same port", () => {
    const http = { ...SAMPLE_TUNNEL, proto: "http", publicUrl: "http://abc123.ngrok-free.app" };
    expect(pickTunnelForPort([http, SAMPLE_TUNNEL], 47321)?.proto).toBe("https");
    expect(pickTunnelForPort([http], 47321)?.proto).toBe("http");
  });
});

describe("buildNgrokArgs", () => {
  it("builds a plain http tunnel for the port", () => {
    expect(buildNgrokArgs({ port: 47321 })).toEqual(["http", "47321"]);
  });

  it("adds a reserved --domain when given", () => {
    expect(buildNgrokArgs({ port: 47321, domain: "mine.ngrok-free.app" })).toEqual([
      "http",
      "--domain",
      "mine.ngrok-free.app",
      "47321"
    ]);
  });
});

describe("validateTunnelConfig", () => {
  it("requires a bridge token — a public bridge must not run unauthenticated", () => {
    const errors = validateTunnelConfig({ port: 47321 });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/SPEARMINT_BRIDGE_TOKEN is not set/);
  });

  it("rejects invalid ports", () => {
    expect(validateTunnelConfig({ port: 0, token: "x" })).toHaveLength(1);
    expect(validateTunnelConfig({ port: 70_000, token: "x" })).toHaveLength(1);
    expect(validateTunnelConfig({ port: 1.5, token: "x" })).toHaveLength(1);
  });

  it("accepts a token + valid port", () => {
    expect(validateTunnelConfig({ port: 47321, token: "secret" })).toEqual([]);
  });
});
