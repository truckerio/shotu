import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const unit = {
  id: "093c1b3a-496d-4b16-bf4f-cfd57dc6ae51",
  locationId: "4161cfa8-eddd-4c92-9f06-1fa87bc672f3",
  catalogPartId: "db8e74ca-5950-443b-8330-b9c7d3896561",
  serialNumber: "QA-PO-TIRE-0001",
  status: "in_stock",
  conditionCode: "unknown",
  receipt: { provider: "local_direct" },
};
const code = "qa-camera-inventory-code";
const availabilityPath = `/api/workorders/create-inventory/locations/${unit.locationId}/parts/${unit.catalogPartId}/units`;
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { CreatePartScanner } from "./CreatePartScanner.jsx";
      function App() {
        const [scanned, setScanned] = useState(null);
        return <><CreatePartScanner locationId={${JSON.stringify(unit.locationId)}} onScanned={setScanned} />
          <output aria-label="Draft unit">{scanned?.id || ""}</output></>;
      }
      createRoot(document.getElementById("root")).render(<App />);`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/create-scan.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});

let server, browser, baseUrl;
before(async () => {
  server = createServer((request, response) => {
    const asset = outputFiles.find((file) => request.url === `/${file.path.split("/").at(-1)}`);
    response.setHeader("content-type", asset ? (request.url.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    response.end(asset?.contents || '<div id="root"></div><script type="module" src="/create-scan.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

for (const scenario of [
  { name: "accepts the exact PO unit approved by the Create picker", available: [unit], accepted: true },
  { name: "keeps an unclassified local unit without PO proof out of the draft", available: [], message: "This serialized part is no longer available." },
  { name: "requires the echo to match the scanned identity", available: [{ ...unit, id: "another-unit" }], message: "This serialized part is no longer available." },
  { name: "rejects a held unit", status: "held", message: "This serialized part is no longer available." },
  { name: "rejects external inventory", provider: "odoo", message: "Only application-owned local inventory can be added from this scanner." },
]) {
  test(`Create QR scanner ${scenario.name}`, async () => {
    const page = await browser.newPage();
    const verified = [];
    try {
      await page.addInitScript((rawValue) => {
        let scanned = false;
        window.BarcodeDetector = class {
          async detect() {
            if (scanned) return [];
            scanned = true;
            return [{ rawValue }];
          }
        };
        navigator.mediaDevices.getUserMedia = async () => new MediaStream();
        HTMLMediaElement.prototype.play = async () => {};
      }, code);
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === "/api/inventory/resolve") {
          assert.deepEqual(request.postDataJSON(), { code });
          await route.fulfill({ json: { unit: {
            ...unit,
            status: scenario.status || unit.status,
            receipt: { provider: scenario.provider || unit.receipt.provider },
          } } });
        } else if (url.pathname === availabilityPath) {
          verified.push(url.searchParams.get("unitId"));
          await route.fulfill({ json: { units: scenario.available } });
        } else {
          await route.abort();
        }
      });
      await page.goto(baseUrl);
      await page.getByRole("button", { name: "Scan part" }).click();
      const outcome = page.getByText(scenario.message || "Approved part added to the draft.", { exact: true });
      await outcome.or(page.getByText("Approved part added to the draft.", { exact: true })).waitFor({ timeout: 3000 });
      assert.equal(await page.getByLabel("Draft unit").textContent(), scenario.accepted ? unit.id : "");
      assert.equal(await outcome.isVisible(), true);
      assert.deepEqual(verified, scenario.available ? [unit.id] : []);
    } finally { await page.close(); }
  });
}
