import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';
    import {InventoryReports} from './InventoryReports.jsx';
    createRoot(document.getElementById('root')).render(<InventoryReports locations={[
      {id:'first',name:'First shop'},{id:'second',name:'Second shop'}]}/>);`,
  resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/app.js", platform: "browser", format: "esm",
  jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"test"' },
});
let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ locationName: url.searchParams.get("locationId"),
        stock: [], reconciliation: { rows: [] }, custody: { summary: {}, items: [] } }));
      return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? (url.pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(asset?.contents || '<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test("report location survives reload and a scoped link without selecting another shop", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?reportLocation=second`);
    const location = page.locator(".inventory-workflow-toolbar .dropdown-select button").first();
    assert.match(await location.innerText(), /Second shop/, "a scoped report must not silently switch to the first shop");
    await page.reload();
    assert.match(await location.innerText(), /Second shop/, "reload must retain report location");
    await location.click();
    await page.getByRole("option", { name: "First shop", exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get("reportLocation") === "first");
    assert.equal(new URL(page.url()).searchParams.get("reportLocation"), "first");
    await page.reload();
    assert.match(await location.innerText(), /First shop/);
  } finally { await page.close(); }
});
