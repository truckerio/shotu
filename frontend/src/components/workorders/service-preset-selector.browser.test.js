import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: {
    contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';
      import{ServicePresetPicker}from'./ServicePresetPicker.jsx';
      function App(){const[form,setForm]=useState({locationId:'shop',unitType:'Truck',workPerformed:'Keep these notes',parts:[{catalogPartId:'manual',partNo:'MANUAL',qty:'1',uomCode:'ea',repairOrder:'Keep this row'}]});
        return <><h1>Workorder</h1><ServicePresetPicker form={form} onFieldChange={(key,value)=>setForm(current=>({...current,[key]:value}))}/><output aria-label="Saved form" hidden>{JSON.stringify(form)}</output></>;}
      createRoot(document.getElementById('root')).render(<App/>);`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/preset.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});
const presets = [
  { versionId: "v1", label: "Full service", instructions: "Inspect first", labor: null, parts: [
    { catalogPartId: "labor-1", partNo: "PTR001", qty: 1.5, uomCode: "hr", trackingMode: "no_stock", presetLineId: "labor-a" },
    { catalogPartId: "labor-2", partNo: "PTR005", qty: 2, uomCode: "hr", trackingMode: "no_stock", presetLineId: "labor-b" },
    { catalogPartId: "filter", partNo: "FILTER", qty: 1, uomCode: "ea", trackingMode: "quantity", presetLineId: "filter-a" },
  ] },
  { versionId: "v2", label: "Inspection", instructions: "Inspect only", labor: null, parts: [
    { catalogPartId: "labor-1", partNo: "PTR001", qty: 1, uomCode: "hr", trackingMode: "no_stock", presetLineId: "inspection-a" },
  ] },
];
let server, browser, base;
let failNextList = false;
let listRequests = 0;
before(async () => {
  server = createServer((req, res) => {
    if (req.url.startsWith("/api/service-presets")) {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET") listRequests += 1;
      if (failNextList && req.method === "GET") {
        failNextList = false;
        res.statusCode = 503;
        res.end(JSON.stringify({ error: "Presets are temporarily unavailable." }));
        return;
      }
      const preset = presets.find(p => req.url.includes(`/${p.versionId}/resolve`));
      res.end(JSON.stringify(preset || { items: presets.map(p => ({ id: p.versionId, definition: { label: p.label, variant: "" } })) }));
      return;
    }
    const file = outputFiles.find(x => req.url === "/" + x.path.split("/").at(-1));
    res.setHeader("content-type", file ? (req.url.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(file?.contents || '<link rel="stylesheet" href="/preset.css"><div id="root"></div><script type="module" src="/preset.js"></script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

test("inline preset selector can retry a failed list without reloading the draft", async () => {
  failNextList = true;
  const page = await browser.newPage();
  try {
    await page.goto(base);
    await page.getByRole("alert").getByText("Presets are temporarily unavailable.").waitFor();
    await page.getByRole("button", { name: "Reload presets", exact: true }).click();
    await page.getByRole("button", { name: /Service preset/ }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(JSON.parse(await page.getByLabel("Saved form").textContent()).parts[0].partNo, "MANUAL");
  } finally { await page.close(); }
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

test("preset selector is directly available, preserves manual rows, and confirms replacement", async () => {
  listRequests = 0;
  const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
  const form = async () => JSON.parse(await page.getByLabel("Saved form").textContent());
  const select = async label => {
    await page.getByRole("button", { name: /Service preset/ }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
  };
  try {
    await page.goto(base);
    await page.getByRole("heading", { name: "Workorder" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Use service preset", exact: true }).count(), 0);
    await page.getByRole("button", { name: /Service preset/ }).waitFor();
    assert.notEqual(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Service preset");
    await select("Full service");
    await page.getByRole("button", { name: "Apply preset", exact: true }).click();
    await page.waitForFunction(() => JSON.parse(document.querySelector('output').textContent).parts.length === 4);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Service preset");
    assert.equal(listRequests, 1);
    const applied = await form();
    assert.equal(applied.workPerformed, "Keep these notes");
    assert.equal(applied.parts[0].partNo, "MANUAL");
    assert.deepEqual(applied.parts.slice(1).map(p => [p.partNo, p.qty, p.uomCode]), [["PTR001", "1.5", "hr"], ["PTR005", "2", "hr"], ["FILTER", "1", "ea"]]);
    assert.equal(await page.getByRole("button", { name: "Apply preset", exact: true }).count(), 0);
    await select("Full service · Applied");
    await page.getByText("This version is already applied.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Apply preset", exact: true }).count(), 0);
    await select("Inspection");
    const apply = page.getByRole("button", { name: "Replace preset", exact: true });
    await apply.waitFor();
    assert.equal(await apply.isDisabled(), true);
    await page.getByLabel("I reviewed these changes").check();
    await apply.click();
    await page.waitForFunction(() => JSON.parse(document.querySelector('output').textContent).parts.length === 2);
    assert.deepEqual((await form()).parts.map(p => p.partNo), ["MANUAL", "PTR001"]);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Service preset");
    assert.equal(listRequests, 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally { await page.close(); }
});
