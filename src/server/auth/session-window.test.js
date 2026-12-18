import assert from "node:assert/strict";
import test from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createSensitiveRouteRateLimiter } from "../security/rate-limit.js";
import { RateLimitExceededError } from "../security/errors.js";

test("continuous session checks get a fresh budget every minute without losing burst protection", async (t) => {
  process.env.DATABASE_URL = "postgres://localhost/unused";
  const { auth } = await import("./auth.js");
  const origin = "http://localhost:4173";
  const app = betterAuth({
    baseURL: origin,
    secret: "local-only-session-window-regression-test-secret",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    rateLimit: { ...auth.options.rateLimit, enabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["x-real-ip"] } },
  });
  const account = await app.handler(new Request(origin + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-real-ip": "192.0.2.1" },
    body: JSON.stringify({ name: "Window", email: "window@example.test", password: "session-window-test" }),
  }));
  assert.equal(account.status, 200);
  const cookie = account.headers.get("set-cookie").split(";")[0];
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const limiter = createSensitiveRouteRateLimiter();
  const url = new URL("/api/auth/get-session", origin);
  async function read(ip = "192.0.2.1", signedIn = true) {
    const headers = { "x-real-ip": ip, cookie };
    limiter.check({ method: "GET", headers }, url, { trustedIpHeaders: ["x-real-ip"] });
    const res = await app.handler(new Request(url, { headers }));
    assert.equal(res.status, 200);
    const result = await res.json();
    if (signedIn) assert.equal(result?.user.email, "window@example.test");
    else assert.equal(result, null);
  }
  for (let i = 0; i < 120; i++) {
    await read();
    now += 1000;
  }
  for (let i = 0; i < 100; i++) await read();
  await assert.rejects(read(), RateLimitExceededError);
  await read("192.0.2.2");
  const logout = await app.handler(new Request(origin + "/api/auth/sign-out", {
    method: "POST", headers: { cookie, origin, "x-real-ip": "192.0.2.1", "content-type": "application/json" }, body: "{}",
  }));
  assert.equal(logout.status, 200);
  now += 60_000;
  await read("192.0.2.1", false);
});
