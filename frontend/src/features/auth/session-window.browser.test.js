import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

test("a throttled session check keeps the app locked and Retry checks the session again", async (t) => {
  const js = buildSync({
    stdin: {
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      loader: "jsx",
      contents: `import React from "react";
        import { createRoot } from "react-dom/client";
        import { AuthGate } from "./AuthGate.jsx";
        createRoot(document.body).render(<AuthGate>{() => <p>Private workspace</p>}</AuthGate>);`,
    },
    jsx: "automatic", logLevel: "error", bundle: true, write: false, loader: { ".css": "empty" }, define: { "process.env.NODE_ENV": '"production"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const mobile of [false, true]) {
    const p = await browser.newPage({ isMobile: mobile, hasTouch: mobile, viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
    let checks = 0, actors = 0;
    await p.route("**/*", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: "<body></body>" });
      if (path === "/api/auth/get-session") {
        if (++checks === 1) return route.fulfill({ status: 429, json: { message: "Too many requests" } });
        return route.fulfill({ json: { session: { id: "session" }, user: { id: "user" } } });
      }
      if (path === "/api/me") actors++;
      return route.fulfill({ json: { registered: false, user: { id: "user", role: "office" } } });
    });
    await p.goto("http://localhost:4173/");
    await p.addScriptTag({ content: js });
    const retry = p.getByRole("button", { name: "Retry" });
    await retry.or(p.locator("#login-password")).first().waitFor({ timeout: 5000 });
    assert.equal(await p.locator("#login-password").count(), 0);
    assert.equal(actors, 0);
    if (mobile) await retry.tap();
    else await retry.click();
    await p.getByText("Private workspace").waitFor({ timeout: 5000 });
    assert.deepEqual([checks, actors], [2, 1]);
    await p.close();
  }
});
