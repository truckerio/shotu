import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const batches = [
  { costLayerId: "transfer", costVersion: 1, sourceKind: "stock_task", locationId: "shop", locationName: "QA shop", availableQuantity: "1", reservedQuantity: "0", uomCode: "ea", unitCost: null, currency: "USD", placements: [] },
  { costLayerId: "return", costVersion: 1, sourceKind: "reuse_return", locationId: "shop", locationName: "QA shop", availableQuantity: "1", reservedQuantity: "0", uomCode: "ea", unitCost: "7", currency: "USD", placements: [] },
  { costLayerId: "receipt", costVersion: 1, sourceKind: "stock_task", receiptReference: "RCPT-42", locationId: "shop", locationName: "QA shop", availableQuantity: "1", reservedQuantity: "0", uomCode: "ea", unitCost: "8", currency: "USD", placements: [] },
  { costLayerId: "legacy", costVersion: 1, sourceKind: "reconciliation", locationId: "shop", locationName: "QA shop", availableQuantity: "1", reservedQuantity: "0", uomCode: "ea", unitCost: "9", currency: "USD", placements: [] },
  { costLayerId: "count", costVersion: 1, sourceKind: "position_count", locationId: "shop", locationName: "QA shop", availableQuantity: "1", reservedQuantity: "0", uomCode: "ea", unitCost: null, currency: null, placements: [] },
];
const { outputFiles } = buildSync({
  stdin: { contents: `
    import { createRoot } from "react-dom/client";
    import { PartCommercialDetails } from "./PartCommercialDetails.jsx";
    import { WorkorderPartCostLayers } from "../../components/workorders/WorkorderPartPriceCell.jsx";
    function App() { return <><PartCommercialDetails part={{catalogPartId:"part",partNumber:"QA-PART",uomCode:"ea",trackingMode:"quantity"}} location={{locationId:"shop",locationName:"QA shop"}} manageableLocationIds={new Set(["shop"])} /><WorkorderPartCostLayers allocations={[{costLayerId:"transfer",quantity:1,unitCost:null,currency:"USD",sourceKind:"stock_task"},{costLayerId:"return",quantity:1,unitCost:null,currency:"USD",sourceKind:"reuse_return"},{costLayerId:"receipt",quantity:1,unitCost:"8",currency:"USD",sourceKind:"stock_task",receiptReference:"RCPT-42"},{costLayerId:"legacy",quantity:1,unitCost:null,currency:"USD",sourceKind:"reconciliation"}]} /></>; }
    createRoot(document.getElementById("root")).render(<App />);`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/source-kind.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});

let server, browser, baseUrl;
before(async () => {
  server = createServer((request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(pathname.endsWith("/selling-policy")
        ? { policy: null, availableBatches: batches, capabilities: { canEdit: false, canEditBatchCost: true } }
        : { scope: { locationName: "QA shop" }, prices: { internal: {}, selling: {} }, receiptCosts: { observations: [] }, purchaseOrders: { observations: [] }, capabilities: { canEditPrices: false } }));
      return;
    }
    const asset = outputFiles.find((file) => pathname === `/${file.path.split("/").at(-1)}`);
    response.setHeader("content-type", asset ? (pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    response.end(asset?.contents || '<div id="root"></div><script type="module" src="/source-kind.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test("mounted batch and Workorder layers truthfully label transferred and returned stock", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(baseUrl);
    await page.getByRole("heading", { name: "Batches 5" }).waitFor();
    const batchList = page.getByLabel("Batches (5)");
    await assert.doesNotReject(() => batchList.getByText("Transferred stock", { exact: true }).waitFor());
    await assert.doesNotReject(() => batchList.getByText("Returned part", { exact: true }).waitFor());
    await assert.doesNotReject(() => batchList.getByText("RCPT-42", { exact: true }).waitFor());
    await assert.doesNotReject(() => batchList.getByText("Legacy stock", { exact: true }).waitFor());
    await assert.doesNotReject(() => batchList.getByText("Count adjustment", { exact: true }).waitFor());
    await batchList.locator(".inventory-batch-row").filter({ hasText: "Transferred stock" }).getByRole("button", { name: "Add cost", exact: true }).click();
    await page.getByText("Transferred stock · QA shop", { exact: true }).waitFor();
    await page.getByText("FCFS · 4 batches", { exact: false }).click();
    const layers = page.locator(".workorder-part-price-layers");
    await layers.getByText("Unknown cost", { exact: true }).first().waitFor();
    assert.equal(await layers.getByText("Transferred stock", { exact: true }).count(), 1);
    assert.equal(await layers.getByText("Returned part", { exact: true }).count(), 1);
    assert.equal(await layers.getByText("RCPT-42", { exact: true }).count(), 1);
    assert.equal(await layers.getByText("Legacy cost unavailable", { exact: true }).count(), 1);
  } finally { await page.close(); }
});
