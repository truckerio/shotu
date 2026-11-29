import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const configurations = [
  { id: "truck", label: "2022 Freightliner Cascadia DD15" },
  { id: "trailer", label: "2023 Utility 3000R" },
];
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { PartCompatibilityChecklist } from './PartCompatibilityChecklist.jsx';
      import './inventory-workspace.css';
      function App() {
        const [selected, setSelected] = useState(['truck']);
        const [disabled, setDisabled] = useState(false);
        const [readOnly, setReadOnly] = useState(false);
        return <>
          <button onClick={() => setDisabled(x => !x)}>Toggle disabled</button>
          <button onClick={() => setReadOnly(x => !x)}>Toggle read only</button>
          <output aria-label="Selected configurations">{selected.join(',')}</output>
          <PartCompatibilityChecklist catalogPartId="part" companyId="company"
            saved={${JSON.stringify(configurations)}} selected={selected}
            onChange={setSelected} disabled={disabled} readOnly={readOnly} />
        </>;
      }
      createRoot(document.getElementById('root')).render(<App />);
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/checklist.js",
  platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});
let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    if (req.url.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url.includes("compatibility-configurations")
        ? { configurations } : { history: [], workorders: [] }));
      return;
    }
    const file = outputFiles.find(x => req.url === "/" + x.path.split("/").at(-1));
    res.setHeader("content-type", file ? (req.url.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(file?.contents || '<link rel="stylesheet" href="/checklist.css"><div id="root"></div><script type="module" src="/checklist.js"></script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});

test("compatibility uses compact shared checkboxes and preserves selection, keyboard, disabled and read-only behavior", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    await page.goto(base);
    const truck = page.getByRole("checkbox", { name: configurations[0].label });
    const trailer = page.getByRole("checkbox", { name: configurations[1].label });
    await truck.waitFor();
    assert.equal(await truck.isChecked(), true);
    const size = await truck.boundingBox();
    assert.equal(size.width, 16);
    assert.equal(size.height, 16);
    await trailer.check();
    assert.equal(await page.getByLabel("Selected configurations").textContent(), "truck,trailer");
    await truck.focus();
    await page.keyboard.press("Space");
    assert.equal(await truck.isChecked(), false);
    assert.equal(await page.getByLabel("Selected configurations").textContent(), "trailer");
    await page.getByRole("button", { name: "Toggle disabled" }).click();
    assert.equal(await truck.isDisabled(), true);
    assert.equal(await trailer.isDisabled(), true);
    assert.equal(await trailer.isChecked(), true);
    await page.getByRole("button", { name: "Toggle read only" }).click();
    assert.equal(await page.getByRole("checkbox").count(), 0);
    assert.equal(await page.getByText(configurations[0].label, { exact: true }).isVisible(), true);
    assert.equal(await page.getByLabel("Selected configurations").textContent(), "trailer");
  } finally {
    await page.close();
  }
});
