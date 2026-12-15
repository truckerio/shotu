import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const html = `<meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="/report.css"><div id="root"></div><script type="module" src="/report.js"></script>`;
const harness = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { ReportChart } from "./ReportChart.jsx";
  import "./reports-workspace.css";

  const point = (key, label, value) => ({ key, label, value });
  const standard = [point("minor", "Minor Supply", "1234.5679"), point("major", "Major Supply", "3703.7037")];
  const many = [point("last", "Last Supply", "0.01"), point("next", "Next Supply", "0.02"),
    ...[5, 1, 2, 3, 4].map(index => point("supplier-" + index, "Supplier " + index, (10 - index) + ".00"))];
  const zero = [point("zero", "Zero Supply", "0.00"), point("unknown", "Unknown Supply", null)];
  const fixture = new URLSearchParams(location.search).get("fixture");
  const points = { standard, many, zero, unknown: zero.slice(1), single: standard.slice(0, 1), empty: [] }[fixture || "standard"];
  const chart = { id: "received-purchase-suppliers:USD", title: "Received purchase value by supplier · USD",
    kind: "bar", currency: "USD", points };
  const onPointAction = (series, supplier) => {
    const output = document.querySelector("output");
    output.value = series.id + ":" + supplier.key;
  };
  createRoot(document.getElementById("root")).render(<main className="reports-workspace"><ReportChart chart={chart}
    onPointAction={onPointAction} /><output /></main>);
`;

let browser;
let server;
let baseURL;

before(async () => {
  const bundle = buildSync({
    stdin: { contents: harness, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
    bundle: true, write: false, outfile: "/virtual/report.js", platform: "browser", format: "esm", jsx: "automatic",
  }).outputFiles;
  server = createServer((request, response) => {
    const asset = bundle.find(file => request.url === `/${file.path.split("/").at(-1)}`);
    response.setHeader("content-type", asset ? request.url.endsWith(".css") ? "text/css" : "text/javascript" : "text/html");
    response.end(asset?.contents ?? html);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
});

async function sliceCenter(slice) {
  return slice.evaluate(path => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return { x, y };
  });
}

test("supplier slices and the legend show exact amounts and activate the original point", async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  try {
    await page.goto(baseURL);
    const ring = page.getByRole("group", { name: "Recorded purchase share by supplier" });
    await ring.waitFor({ timeout: 2000 });
    const major = ring.getByRole("button", { name: "Preview Major Supply" });
    const { x, y } = await sliceCenter(major);
    await page.mouse.move(x, y);
    const tooltip = page.getByRole("tooltip");
    await tooltip.waitFor({ timeout: 2000 });
    assert.match(await tooltip.textContent(), /Major Supply.*USD 3,703\.7037.*75%/);
    await page.mouse.click(x, y);
    assert.equal(await page.locator("output").textContent(), "");
    await page.getByRole("button",{name:"View receipts"}).click();
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:major");

    const minor = ring.getByRole("button", { name: "Preview Minor Supply" });
    await minor.focus();
    assert.match(await tooltip.textContent(), /Minor Supply.*USD 1,234\.5679.*25%/);
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "View receipts");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:minor");
    await page.keyboard.press("Escape");
    assert.equal(await tooltip.count(), 0);

    await page.getByRole("list", { name: "Suppliers" }).getByRole("button", { name: "Major Supply" }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "View receipts");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:major");
  } finally {
    await page.close();
  }
});

test("390px touch opens remaining suppliers and keeps their aggregate within the viewport", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await page.goto(`${baseURL}/?fixture=many`);
    const ring = page.getByRole("group", { name: "Recorded purchase share by supplier" });
    await ring.waitFor({ timeout: 2000 });
    assert.equal(await ring.getByRole("button").count(), 6);
    const legend = page.getByRole("list", { name: "Suppliers", exact: true });
    assert.deepEqual(await legend.getByRole("button").allTextContents(), ["Supplier 1", "Supplier 2", "Supplier 3", "Supplier 4", "Supplier 5", "Others"]);
    assert.match(await legend.textContent(), /OthersUSD 0\.03<0\.1%/);
    const others = legend.getByRole("button", { name: "Others" });
    await others.tap();
    assert.equal(await others.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("output").textContent(), "");
    const tooltip = page.getByRole("tooltip");
    assert.match(await tooltip.textContent(), /Others.*USD 0\.03.*<0\.1%/);
    const bounds = await tooltip.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390, JSON.stringify(bounds));

    await page.getByRole("button", { name: "Last Supply" }).tap();
    await page.getByRole("button",{name:"View receipts"}).click();
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:last");

    const supplier = ring.getByRole("button", { name: "Preview Supplier 1" });
    await supplier.scrollIntoViewIfNeeded();
    const { x, y } = await sliceCenter(supplier);
    await page.touchscreen.tap(x, y);
    await page.getByRole("button",{name:"View receipts"}).click();
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:supplier-1");
  } finally {
    await page.close();
  }
});

test("one positive supplier fills the ring and zero or unknown values do not create percentages", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseURL}/?fixture=single`);
    const ring = page.getByRole("group", { name: "Recorded purchase share by supplier" });
    const minor = ring.getByRole("button", { name: "Preview Minor Supply" });
    await minor.waitFor({ timeout: 2000 });
    assert.equal(await ring.getByRole("button").count(), 1);
    await minor.focus();
    assert.match(await page.getByRole("tooltip").textContent(), /USD 1,234\.5679.*100%/);
    const path = await minor.evaluate(element => ({ actual: element.getTotalLength(), radius: element.getBBox().width / 2 }));
    assert.ok(Math.abs(path.actual - 2 * Math.PI * path.radius) < 1);

    for (const fixture of ["zero", "unknown", "empty"]) {
      await page.goto(`${baseURL}/?fixture=${fixture}`);
      await page.getByText(fixture === "empty" ? "No recorded values for this period." : "No positive recorded purchase value.").waitFor({ timeout: 2000 });
      assert.equal(await ring.count(), 0);
      assert.doesNotMatch(await page.locator("main").textContent(), /\d%/);
      if (fixture === "zero") assert.match(await page.getByRole("list", { name: "Suppliers" }).textContent(), /Zero SupplyUSD 0\.00/);
      if (fixture !== "empty") assert.match(await page.getByRole("list", { name: "Suppliers" }).textContent(), /Unknown SupplyUnknown/);
    }
  } finally {
    await page.close();
  }
});

test("reopening the same supplier during close returns keyboard focus to its action", async () => {
  const page = await browser.newPage({reducedMotion:"no-preference"});
  page.setDefaultTimeout(3000);
  try {
    await page.goto(baseURL);
    const supplier = page.getByRole("button", { name:"Major Supply", exact:true });
    await supplier.press("Enter");
    await page.getByRole("button", { name:"Close preview" }).click();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "View receipts");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("output").textContent(), "received-purchase-suppliers:USD:major");
  } finally { await page.close(); }
});
