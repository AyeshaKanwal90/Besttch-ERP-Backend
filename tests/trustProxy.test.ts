import type { Express } from "express";
import { parseTrustProxy } from "../src/config/env";

describe("parseTrustProxy", () => {
  it("trusts no proxy when unset or empty", () => {
    expect(parseTrustProxy(undefined)).toBeUndefined();
    expect(parseTrustProxy("")).toBeUndefined();
    expect(parseTrustProxy("   ")).toBeUndefined();
  });

  it("turns whole numbers into hop counts", () => {
    expect(parseTrustProxy("1")).toBe(1);
    expect(parseTrustProxy(" 2 ")).toBe(2);
  });

  it("reads true and false as booleans", () => {
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("FALSE")).toBe(false);
  });

  it("passes anything else through as a string", () => {
    expect(parseTrustProxy("loopback")).toBe("loopback");
    expect(parseTrustProxy("10.0.0.0/8, 127.0.0.1")).toBe("10.0.0.0/8, 127.0.0.1");
  });
});

describe("the app's trust proxy setting", () => {
  // env.ts reads process.env at import time, so load a fresh app per case.
  function appWith(trustProxy: string | undefined): Express {
    const saved = { ...process.env };
    if (trustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = trustProxy;
    try {
      let app: Express | undefined;
      jest.isolateModules(() => {
        app = require("../src/app").createApp();
      });
      return app!;
    } finally {
      process.env = saved;
    }
  }

  it("keeps Express's default (no proxy) when TRUST_PROXY is unset", () => {
    expect(appWith(undefined).get("trust proxy")).toBe(false);
    expect(appWith("").get("trust proxy")).toBe(false);
  });

  it("passes TRUST_PROXY to Express", () => {
    expect(appWith("1").get("trust proxy")).toBe(1);
    expect(appWith("true").get("trust proxy")).toBe(true);
    expect(appWith("loopback").get("trust proxy")).toBe("loopback");
  });
});
