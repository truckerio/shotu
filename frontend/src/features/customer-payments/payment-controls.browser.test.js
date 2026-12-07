import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";
import { choosePaymentMethodAndDate } from "../../../../scripts/qa/customer-payments-browser-checks.js";

test("payment method and calendar work inside a native mobile dialog", async () => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';
        import {WorkorderInvoicePayments} from './WorkorderInvoicePayments.jsx';
        const dialog = document.querySelector('dialog');
        dialog.showModal();
        createRoot(dialog).render(<WorkorderInvoicePayments revisionId="qa-invoice" canWrite />);`,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx",
    },
    bundle: true, write: false, outfile: "/virtual/payments.js",
    platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
  });
  const server = createServer((request, response) => {
    const asset = outputFiles.find((file) => file.path.endsWith(request.url) && request.url !== "/");
    response.setHeader("content-type", asset ? request.url.endsWith(".css") ? "text/css" : "text/javascript" : "text/html");
    response.end(asset?.contents || '<link rel="stylesheet" href="/payments.css"><style>dialog{margin:0;inset:0;box-sizing:border-box;width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;overflow:hidden}</style><dialog aria-label="Work order tools"></dialog><script type="module" src="/payments.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "en-US" });
    page.setDefaultTimeout(5000);
    const history = {
      summary: { status: "unpaid", currency: "USD", invoiceTotal: "100.00", received: "0.00", balanceDue: "100.00", creditOwed: null, historyConfirmed: true },
      version: 1, revisionId: "qa-invoice", current: true, calendarDate: "2026-12-06",
      defaultPayer: "QA Customer", canRecord: true, canManage: false, entries: [],
    };
    let submitted;
    await page.route("**/api/customer-documents/revisions/qa-invoice/payments", (route) => {
      if (route.request().method() === "POST") submitted = route.request().postDataJSON();
      return route.fulfill({ json: history });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "Record payment", exact: true }).click();
    const form = page.getByRole("form", { name: "Record payment", exact: true });
    assert.equal(await form.getByRole("button", { name: "Record payment", exact: true }).isDisabled(), true);
    const chosen = await choosePaymentMethodAndDate(page, form);
    await form.getByRole("button", { name: "Record payment", exact: true }).click();
    await page.getByText("Payment recorded.", { exact: true }).waitFor();
    assert.equal(submitted.method, "check");
    assert.equal(submitted.date, chosen);
    assert.equal(submitted.amount, "100.00");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
