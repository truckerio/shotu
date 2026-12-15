import { test } from "node:test";
import assert from "node:assert/strict";
import { reportFocus } from "./report-focus.js";

test("broad report families offer a relevant question and choices", () => {
  for (const family of [
    "report",
    "purchases",
    "inventory",
    "workorders",
    "inspections",
    "usage",
    "repairs",
    "financial",
    "invoices",
    "payments",
    "service plans",
    "fills",
    "service history",
    "purchase prices",
    "direct receipts",
  ]) {
    const result = reportFocus(
      family === "report" ? "Show me a report" : `Show me a ${family} report`,
    );
    assert.ok(result?.question, family);
    assert.ok(
      result.options.length >= 2 &&
        (result.categories || result.options.length <= 4),
      family,
    );
  }
  assert.deepEqual(reportFocus("purchase report").options[0], [
    "Spend by date",
    "received purchase value by day",
  ]);
});

test("precise requests and lookups proceed without interruption", () => {
  for (const text of [
    "Show usage",
    "help with reports",
    "find invoice 123",
    "purchase report by supplier",
    "total invoice charges",
    "show stock on hand",
  ])
    assert.equal(reportFocus(text), null, text);
});

test("the general picker routes each option to a specific answerable question", () => {
  const categories = reportFocus("Create a report for last month");
  for (const [label, text] of categories.options) {
    const guide = reportFocus(text);
    assert.ok(guide && !guide.categories && guide.options.length >= 2, label);
  }
  for (const text of [
    "Monthly invoice report",
    "repair cost report",
    "labor report",
    "outstanding balance report",
    "Show payments",
    "Show me inspections",
    "part price report",
  ])
    assert.ok(reportFocus(text), text);
});

test("broad purchase questions get guidance without intercepting specific requests", () => {
  for (const text of [
    "What did we purchase last month?",
    "What have we bought this year?",
    "What did I buy yesterday?",
    "Show me our purchases last week",
  ]) {
    assert.deepEqual(
      reportFocus(text)?.options,
      reportFocus("purchase report").options,
      text,
    );
  }
  for (const text of [
    "What did we purchase from Acme last month?",
    "What did we spend last month?",
    "What was our total purchase value?",
    "Low stock report",
    "Overdue invoices report",
    "Purchase spend report",
    "Invoices for customer 103",
    "Purchase report for PO-123",
    "Purchase report for supplier Smith",
    "Invoice report for INV-123",
  ]) {
    assert.equal(reportFocus(text), null, text);
  }
});

test("invoice and inventory guidance offers overdue and low-stock reports", () => {
  const invoices = reportFocus("Invoice report");
  assert.match(invoices.question, /overdue/i);
  assert.ok(invoices.options.some(([label, text]) => label === "Overdue invoices" && text.includes("recorded terms")));
  assert.ok(
    invoices.options.some(([label]) => label === "Outstanding balance"),
  );
  const stock = reportFocus("inventory report");
  assert.match(stock.question, /low.stock/i);
  assert.ok(stock.options.some(([label, text]) => label === "Low stock" && text.includes("saved minimums")));
  assert.ok(stock.options.some(([label]) => label === "Available stock"));
});
