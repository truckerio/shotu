import assert from "node:assert/strict";

async function openDocuments(page) {
  await page.locator(".detail-context-bar").waitFor();
  const documents = page.getByRole("tab", { name: "Documents", exact: true });
  if (!await documents.isVisible()) {
    await page.getByRole("button", { name: "Open workorder tools", exact: true }).click();
  }
  await documents.click();
  const payments = page.getByRole("region", { name: "Invoice payments", exact: true });
  await payments.waitFor();
  return payments;
}

function cents(value) {
  const [whole, fraction = ""] = String(value).split(".");
  return BigInt(whole + fraction.padEnd(2, "0"));
}

function usd(value) {
  const digits = value.toString().padStart(3, "0");
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
    .format(`${digits.slice(0, -2)}.${digits.slice(-2)}`);
}

export async function choosePaymentMethodAndDate(page, form) {
  const method = form.getByRole("button", { name: /\bMethod\b/i });
  await method.click();
  await page.getByRole("option", { name: "Check", exact: true }).click();
  assert.match(await method.textContent(), /Check/);
  const date = form.locator('input[hidden][name="date"]');
  const initialDate = await date.inputValue();
  assert.match(initialDate, /^\d{4}-\d{2}-\d{2}$/);
  await form.getByRole("button", { name: /Open calendar for Date received/ }).click();
  const calendar = page.getByRole("dialog", { name: "Date received calendar", exact: true });
  await calendar.getByRole("button", { name: "Previous month", exact: true }).click();
  await calendar.locator(".date-picker-calendar-cell:not([data-outside-month]):not([data-disabled])").first().click();
  await calendar.waitFor({ state: "hidden" });
  const receiptDate = await date.inputValue();
  assert.ok(receiptDate < initialDate, "The shared calendar stores the date chosen by the operator");
  return receiptDate;
}

export async function checkCustomerInvoicePayments(page, {
  total, historyConfirmed = true, post = true, reload = true, exportReceipt = true, checkStaleRead = false,
} = {}) {
  const payments = await openDocuments(page);
  const invoiceTab = page.getByRole("button", { name: "Invoice", exact: true });
  assert.equal(await invoiceTab.getAttribute("aria-pressed"), "true", "Documents defaults to its issued Invoice");
  await payments.getByText(historyConfirmed ? "Unpaid" : "Payment not recorded", { exact: true }).waitFor();
  const invoiceTotal = await payments.locator("dl dd").first().innerText();
  const totalCents = total === undefined ? cents(invoiceTotal.replace(/[^\d.]/g, "")) : cents(total);
  assert.equal(invoiceTotal, usd(totalCents));
  assert.equal(await payments.getByText("Balance due", { exact: true }).count(), Number(historyConfirmed));
  if (!post) return { invoiceTotal, historyConfirmed };

  const record = payments.getByRole("button", { name: "Record payment", exact: true });
  await record.focus();
  await page.keyboard.press("Enter");
  const form = payments.getByRole("form", { name: "Record payment", exact: true });
  const amount = form.getByLabel("Amount (USD)", { exact: true });
  await amount.waitFor();
  assert.equal(await amount.evaluate((input) => input === document.activeElement), true);
  assert.equal(await amount.inputValue(), historyConfirmed ? invoiceTotal.replace(/[^\d.]/g, "") : "");
  const chosenAmount = totalCents > 30000n ? "300.00" : totalCents > 10000n ? "100.00" : "0.01";
  await amount.fill(chosenAmount);
  const receiptDate = await choosePaymentMethodAndDate(page, form);
  await form.getByText("Payer and reference", { exact: true }).click();
  await form.getByLabel("Payer (optional)", { exact: true }).fill("QA Driver");
  await form.getByLabel("Reference (optional)", { exact: true }).fill("QA check 1234");

  const previewScroll = page.getByRole("region", { name: "Document preview", exact: true });
  const geometry = await previewScroll.evaluate((element) => ({
    innerWidth: element.clientWidth,
    contentWidth: element.scrollWidth,
    pageWidth: document.documentElement.clientWidth,
    pageContentWidth: document.documentElement.scrollWidth,
  }));
  assert.ok(geometry.contentWidth <= geometry.innerWidth + 1, JSON.stringify(geometry));
  assert.ok(geometry.pageContentWidth <= geometry.pageWidth + 1, JSON.stringify(geometry));
  let staleRead;
  if (checkStaleRead) {
    const postStarted = Promise.withResolvers();
    const letPostFinish = Promise.withResolvers();
    const oldRead = Promise.withResolvers();
    const letReadFinish = Promise.withResolvers();
    const oldReadFinished = Promise.withResolvers();
    const endpoint = "**/payments";
    const routePayment = async (route) => {
      if (route.request().method() === "POST") {
        postStarted.resolve();
        await letPostFinish.promise;
        return route.continue();
      }
      try {
        const captured = await route.fetch();
        oldRead.resolve((await captured.json()).summary.status);
        await letReadFinish.promise;
        await route.fulfill({ response: captured });
      } catch (error) {
        if (!error.message.includes("cancelled") && !error.message.includes("closed") && !error.message.includes("Invalid Interception")) oldRead.reject(error);
      } finally {
        oldReadFinished.resolve();
      }
    };
    await page.route(endpoint, routePayment);
    staleRead = {
      postStarted: postStarted.promise, oldRead: oldRead.promise, releasePost: letPostFinish.resolve,
      finish: async () => {
        letReadFinish.resolve();
        await oldReadFinished.promise;
        await page.unroute(endpoint, routePayment);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      },
    };
  }
  const postResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/payments") && response.request().method() === "POST");
  await form.getByRole("button", { name: "Record payment", exact: true }).click();
  if (staleRead) {
    const timeout = AbortSignal.timeout(10_000);
    function expectedRequest(value) {
      return new Promise((resolve, reject) => {
        timeout.addEventListener("abort", () => reject(new Error("Expected payment requests during the tab-switch race.")), { once: true });
        value.then(resolve, reject);
      });
    }
    await expectedRequest(staleRead.postStarted);
    await page.getByRole("tab", { name: "Service", exact: true }).click();
    await page.getByRole("tab", { name: "Documents", exact: true }).click();
    assert.equal(await expectedRequest(staleRead.oldRead), historyConfirmed ? "unpaid" : "not_recorded");
    staleRead.releasePost();
  }
  const response = await postResponse;
  assert.equal(response.status(), 201, await response.text());
  await payments.getByText("Payment recorded.", { exact: true }).waitFor();
  if (staleRead) await staleRead.finish();
  const balanceCents = totalCents - cents(chosenAmount);
  const expectedStatus = historyConfirmed ? "Part paid" : "Payment history unconfirmed";
  await payments.getByText(expectedStatus, { exact: true }).waitFor();
  if (historyConfirmed) await payments.getByText(usd(balanceCents), { exact: true }).waitFor();

  if (reload) {
    await page.reload();
    await openDocuments(page);
    await payments.getByText(expectedStatus, { exact: true }).waitFor();
  }
  await payments.getByText(/^Payment history/).click();
  await payments.getByText(/^Payment received/).click();
  await payments.getByText("QA Driver", { exact: true }).waitFor();
  await payments.getByText("QA check 1234", { exact: true }).waitFor();
  await payments.locator(`time[datetime="${receiptDate}"]`).waitFor();
  if (exportReceipt) {
    const downloading = page.waitForEvent("download", { timeout: 25000 });
    await payments.getByRole("button", { name: "Receipt PDF", exact: true }).click();
    const download = await downloading;
    assert.match(download.suggestedFilename(), /receipt-.+\.pdf$/);
  }
  return { invoiceTotal, historyConfirmed, receipt: usd(cents(chosenAmount)), balanceDue: historyConfirmed ? usd(balanceCents) : null, geometry };
}
