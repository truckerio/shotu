import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
import { productionSecurityHeaders } from "../../../../src/server/security/headers.js";

// Two pages with different solid inks so an empty canvas cannot pass.
function sampleBill() {
  const streams = ["1 0 0", "0 0 1"].map(color => color + " rg 0 0 200 300 re f\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...[5, 6].map(id => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents ${id} 0 R >>`),
    ...streams.map(data => `<< /Length ${data.length} >>\nstream\n${data}endstream`),
  ];
  let pdf = "%PDF-1.4\n";
  let xref = "xref\n0 7\n0000000000 65535 f \n";
  objects.forEach((object, index) => {
    xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  return pdf + xref + "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF";
}

test("Purchasing renders and pages a retained PDF under production CSP even if extraction failed", async t => {
  const entry = fileURLToPath(new URL("qa-pdf-entry.jsx", import.meta.url));
  const { output } = await build({
    configFile: false, logLevel: "error",
    plugins: [react(), { name: "qa-entry", resolveId: id => id === entry ? id : null,
      load: id => id === entry ? `
        import { createRoot } from "react-dom/client";
        import { InboundInvoiceDocument } from "../inventory/InboundInvoiceDocument.jsx";
        import { InvoiceExtractionWorkspace } from "./InvoiceExtractionWorkspace.jsx";
        createRoot(document.getElementById("root")).render(location.search
          ? <InvoiceExtractionWorkspace embedded initialRunId="qa" availableLocations={[]} />
          : <InboundInvoiceDocument item={{ id:"qa", locationId:"shop", invoiceRunId:"qa" }} />);
      ` : null }],
    build: { write: false, minify: false, rollupOptions: { input: entry } },
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const headers = productionSecurityHeaders({ production: true });
  const styles = output.filter(asset => asset.fileName.endsWith(".css"))
    .map(asset => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
  const script = output.find(asset => asset.isEntry).fileName;
  let invalid = false;
  const attempts = [];
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ headers, contentType: "text/html", body: `${styles}<div id="root"></div><script type="module" src="/${script}"></script>` });
    if (path.endsWith("/qa/review")) {
      attempts.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: { message: "Review could not be saved" } } });
    }
    if (path.endsWith("/qa") && new URL(page.url()).search) return route.fulfill({ json: { run: {
      id: "qa", status: "needs_review", version: 7, sourceAvailable: true, fileName: "QA.pdf", mimeType: "application/pdf",
      draft: { invoiceNumber: { value: "PDF-01" }, lines: [], warnings: [] },
    } } });
    if (path.endsWith("/qa")) return route.fulfill({ json: { run: { status: "failed", sourceAvailable: true, fileName: "QA.pdf", mimeType: "application/pdf" } } });
    if (path.endsWith("/qa/source")) return route.fulfill({ headers, contentType: "application/pdf", body: invalid ? "bad file" : sampleBill() });
    const asset = output.find(item => "/" + item.fileName === path);
    if (!asset) return route.fulfill({ status: 404 });
    return route.fulfill({ headers, contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body: asset.code ?? asset.source });
  });
  await page.goto("http://127.0.0.1/");
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const pixels = async number => page.getByRole("img", { name: "QA.pdf, page " + number }).evaluate(canvas =>
    Array.from(canvas.getContext("2d").getImageData(10, 10, 1, 1).data));
  await click("View original");
  assert.deepEqual(await pixels(1), [255, 0, 0, 255]);
  await click("Next page");
  assert.deepEqual(await pixels(2), [0, 0, 255, 255]);
  await click("Previous page");
  assert.deepEqual(await pixels(1), [255, 0, 0, 255]);
  assert.equal(page.context().pages().length, 1);
  await click("Back to invoice");
  invalid = true;
  await click("View original");
  await page.getByRole("alert").filter({ hasText: "Could not display" }).waitFor();
  await click("Back to invoice");
  assert.equal(await page.locator("canvas").count(), 0);

  invalid = false;
  await page.goto("http://127.0.0.1/?invoiceRun=qa");
  const supplier = page.getByLabel("Supplier", { exact: true }).filter({ visible: true });
  await supplier.fill("QA corrected");
  await click("View original");
  await click("Next page");
  assert.deepEqual(await pixels(2), [0, 0, 255, 255]);
  await click("Back to invoice");
  assert.equal(await supplier.inputValue(), "QA corrected");
  for (let index = 0; index < 3; index++) {
    if (index === 2) await supplier.fill("QA updated");
    await click("Approve review");
    await page.getByRole("alert").filter({ hasText: "Review could not be saved" }).waitFor();
  }
  assert.equal(attempts[0].approveLearning, false);
  assert.equal(attempts[0].expectedVersion, 7);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.notEqual(attempts[1].idempotencyKey, attempts[2].idempotencyKey);
  assert.equal(attempts[2].reviewedDraft.vendorName.value, "QA updated");
  assert.equal(page.context().pages().length, 1);
});
